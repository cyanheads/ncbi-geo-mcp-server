/**
 * @fileoverview The parts that the size of a caller's SQL is made of, and how they add up: values inside expressions, values side by side, and rows from several places.
 * @module services/canvas/sql-part
 */

/** A number, date, or truth value as text, and what one item adds to a list. */
export const SCALAR_CHARS = 20;

/** What one value can be. */
export interface Cell {
  isNested: boolean;
  /** It is a whole row, under the name of its table. */
  isRow: boolean;
  /** One item, of a list whose items are known. */
  item: Cell | null;
  /** Characters of a whole column that `list` or `string_agg` put in it, at most. 0 for a value without one, or with a short one. */
  whole: number;
  /** Its characters. A whole column counts as moderately long, since a filter the parse does not show the effect of can make it short. */
  width: number;
}

/** A part of a statement: a value, or the rows a query hands to the one that reads it. */
export interface Part {
  /** The value. Of rows, the largest under a name that is not in `cells`. */
  cell: Cell;
  /** Rows only: by name in lower case. */
  cells: ReadonlyMap<string, Cell>;
  columnCount: number;
  /** It has `COLUMNS(...)` or `*` in it, and is written once for each column. */
  isPerColumn: boolean;
  /** Rows only. */
  rowCount: number;
  /** Characters in the texts and lists built for it: from one row of the query around a value, and from all it reads at once for rows. */
  text: number;
  /** Rows that `unnest` in it makes of one, at most. 0 without one. */
  unnested: number;
}

export const NO_CELL: Cell = { isNested: false, isRow: false, item: null, whole: 0, width: 0 };
export const NOTHING: Part = {
  cell: NO_CELL,
  cells: new Map(),
  columnCount: 0,
  isPerColumn: false,
  rowCount: 1,
  text: 0,
  unnested: 0,
};
export const cellOf = (width: number): Cell => ({ ...NO_CELL, width });

/** `part`, with more text built for it. */
export const withText = (part: Part, text: number): Part => ({ ...part, text: part.text + text });

/** One value that can be either of two. */
export const larger = (a: Cell, b: Cell): Cell => ({
  isNested: a.isNested || b.isNested,
  isRow: a.isRow && b.isRow,
  item: largerItem(a, b),
  whole: Math.max(a.whole, b.whole),
  width: Math.max(a.width, b.width),
});

/** One item of either. Of two lists, one whose items are unknown leaves them unknown. */
function largerItem(a: Cell, b: Cell): Cell | null {
  if (!a.isNested) return b.item;
  if (!b.isNested) return a.item;
  return a.item && b.item && larger(a.item, b.item);
}

/** One item of a list. It can be as long as the list where nothing else is known. */
export const itemOf = (list: Cell = NO_CELL): Cell => list.item ?? list;

export const largestOf = (parts: readonly Part[]): Cell =>
  parts.map(({ cell }) => cell).reduce(larger, NO_CELL);

export function keepLarger(cells: Map<string, Cell>, name: string, cell: Cell): void {
  cells.set(name, larger(cells.get(name) ?? cell, cell));
}

/** Several parts, side by side. */
export function together(parts: readonly Part[]): Part {
  const cells = new Map<string, Cell>();
  let cell = NO_CELL;
  for (const part of parts) {
    for (const [name, each] of part.cells) keepLarger(cells, name, each);
    cell = {
      ...larger(cell, part.cell),
      whole: cell.whole + part.cell.whole,
      width: cell.width + part.cell.width,
    };
  }
  return {
    cell,
    cells,
    columnCount: parts.reduce((sum, { columnCount }) => sum + columnCount, 0),
    isPerColumn: parts.some(({ isPerColumn }) => isPerColumn),
    rowCount: parts.reduce((most, { rowCount }) => Math.max(most, rowCount), 1),
    text: parts.reduce((sum, { text }) => sum + text, 0),
    unnested: parts.reduce((most, { unnested }) => Math.max(most, unnested), 0),
  };
}

/** Rows from one of several places. */
export const beside = (sides: readonly Part[]): Part => ({
  ...together(sides),
  cell: largestOf(sides),
});

/** The expression around `inside`, whose value is `value`. */
export const enclosing = (inside: Part, value: Cell): Part => ({
  ...inside,
  cell: value,
  cells: new Map(),
});

/** {@link enclosing} for a value that is newly written for each row. */
export const builds = (inside: Part, value: Cell): Part =>
  withText(enclosing(inside, value), value.width);

/** Rows of which no column has a name. */
export const unnamed = (rows: Part): Part => ({ ...rows, cell: widest(rows), cells: new Map() });

/** A value that is there again on many rows. A whole column in it then counts in full each time. */
export const spread = (cell: Cell): Cell =>
  cell.whole > 0 ? { ...cell, whole: 0, width: Math.max(cell.whole, cell.width) } : cell;

/** Rows of which one can stand beside many. */
export const repeated = (rows: Part): Part => ({
  ...rows,
  cell: spread(rows.cell),
  cells: new Map(Array.from(rows.cells, ([name, cell]) => [name, spread(cell)])),
});

const columnsOf = ({ cells }: Part): Cell[] => [...cells.values()].filter(({ isRow }) => !isRow);
export const widest = (rows: Part): Cell => columnsOf(rows).reduce(larger, rows.cell);

/** The struct that the name of a table stands for: the name and value of every column. */
export function wholeRow(rows: Part): Cell {
  const long = columnsOf(rows).reduce((sum, { width }) => sum + width, rows.cell.width);
  const width = rows.columnCount * 2 * SCALAR_CHARS + long;
  return { ...widest(rows), isNested: true, isRow: true, width };
}

/** The first `count` items of a list, or characters of a text. A list whose items are unknown stays whole. */
export function shortened(cell: Cell, count: number): Cell {
  if (!(count >= 0) || (cell.isNested && !cell.item)) return cell;
  const each = Math.max(cell.item?.width ?? 1, cell.item ? SCALAR_CHARS : 1);
  const width = Math.max(count * each, SCALAR_CHARS);
  return width < Math.max(cell.whole, cell.width)
    ? { ...cell, whole: cell.item?.whole ?? 0, width: Math.min(width, cell.width) }
    : cell;
}
