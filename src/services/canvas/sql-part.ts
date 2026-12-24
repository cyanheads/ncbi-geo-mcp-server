/**
 * @fileoverview The parts that the size of a caller's SQL is made of, and how they add up: values inside expressions, values side by side, and rows from several places.
 * @module services/canvas/sql-part
 */

/** A number, date, or truth value as text, and what one item adds to a list. */
export const SCALAR_CHARS = 20;

/** What one value can be. */
export interface Cell {
  depth: number;
  expressions: number;
  /** Of a struct, the columns that `unnest` makes of it. */
  fields: number;
  /** It holds a whole column that is not known to be short, or what was made of one. */
  isCollected: boolean;
  isNested: boolean;
  /** It is a whole row, under the name of its table. */
  isRow: boolean;
  /** One item, of a list whose items are known. */
  item: Cell | null;
  /** Counted repetitions that constants bring into it, multiplied. */
  repeats: number;
  width: number;
  work: number;
}

/** What a part adds to the statement around it. */
export interface Cost {
  /** Columns in all SELECT lists together. */
  columns: number;
  expressions: number;
  /** Characters in all column names together. */
  names: number;
  /** SELECTs and tables. */
  sources: number;
  /** Characters in all the texts and lists built from one row. */
  text: number;
  /** The size of each expression times its depth. */
  work: number;
}

/** A part of a statement: a value, or the rows a query hands to the one that reads it. */
export interface Part {
  /** The value. Of rows, the largest under a name that is not in `cells`. */
  cell: Cell;
  /** Rows only: by name in lower case. */
  cells: ReadonlyMap<string, Cell>;
  columnCount: number;
  cost: Cost;
  /** It has `COLUMNS(...)` or `*` in it, and is written once for each column. */
  isPerColumn: boolean;
  /** Rows only: characters in the names of all columns. */
  names: number;
  /** Rows only. */
  rowCount: number;
  /** Rows that `unnest` in it makes of one, at most. 0 without one. */
  unnested: number;
}

export const NO_COST: Cost = { columns: 0, expressions: 0, names: 0, sources: 0, text: 0, work: 0 };
export const NO_CELL: Cell = {
  depth: 0,
  expressions: 0,
  fields: 0,
  isCollected: false,
  isNested: false,
  isRow: false,
  item: null,
  repeats: 1,
  width: 0,
  work: 0,
};
export const NOTHING: Part = {
  cell: NO_CELL,
  cells: new Map(),
  columnCount: 0,
  cost: NO_COST,
  names: 0,
  isPerColumn: false,
  rowCount: 1,
  unnested: 0,
};
export const cellOf = (width: number): Cell => ({
  ...NO_CELL,
  depth: 1,
  expressions: 1,
  width,
  work: 1,
});

export const added = (a: Cost, b: Cost): Cost => ({
  columns: a.columns + b.columns,
  expressions: a.expressions + b.expressions,
  names: a.names + b.names,
  sources: a.sources + b.sources,
  text: a.text + b.text,
  work: a.work + b.work,
});
export const times = (cost: Cost, by: number): Cost => ({
  columns: cost.columns * by,
  expressions: cost.expressions * by,
  names: cost.names * by,
  sources: cost.sources * by,
  text: cost.text * by,
  work: cost.work * by,
});
export const withCost = (part: Part, cost: Cost): Part => ({
  ...part,
  cost: added(part.cost, cost),
});

/** What a value adds to the query it stands in: itself, and what is inside it. */
export const valueCost = ({ cell: { expressions, work }, cost }: Part): Cost =>
  added(cost, { ...NO_COST, expressions, work });

/** One value that can be either of two. */
export const larger = (a: Cell, b: Cell): Cell => ({
  depth: Math.max(a.depth, b.depth),
  expressions: Math.max(a.expressions, b.expressions),
  fields: Math.max(a.fields, b.fields),
  isCollected: a.isCollected || b.isCollected,
  isNested: a.isNested || b.isNested,
  isRow: a.isRow && b.isRow,
  item: largerItem(a, b),
  repeats: Math.max(a.repeats, b.repeats),
  width: Math.max(a.width, b.width),
  work: Math.max(a.work, b.work),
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
      expressions: cell.expressions + part.cell.expressions,
      fields: cell.fields + part.cell.fields,
      repeats: cell.repeats * part.cell.repeats,
      width: cell.width + part.cell.width,
      work: cell.work + part.cell.work,
    };
  }
  return {
    cell,
    cells,
    columnCount: parts.reduce((sum, { columnCount }) => sum + columnCount, 0),
    cost: parts.map(({ cost }) => cost).reduce(added, NO_COST),
    isPerColumn: parts.some(({ isPerColumn }) => isPerColumn),
    unnested: parts.reduce((most, { unnested }) => Math.max(most, unnested), 0),
    names: parts.reduce((sum, { names }) => sum + names, 0),
    rowCount: parts.reduce((most, { rowCount }) => Math.max(most, rowCount), 1),
  };
}

/** Rows from one of several places. */
export const beside = (sides: readonly Part[]): Part => ({
  ...together(sides),
  cell: largestOf(sides),
});

/** The expression around `inside`, whose value is `value`. */
export function enclosing(inside: Part, value: Cell): Part {
  const depth = inside.cell.depth + 1;
  const expressions = inside.cell.expressions + 1;
  const work = inside.cell.work + expressions * depth;
  return { ...inside, cell: { ...value, depth, expressions, work }, cells: new Map() };
}

/** {@link enclosing} for a value that is newly written for each row. */
export const builds = (inside: Part, value: Cell): Part =>
  withCost(enclosing(inside, value), { ...NO_COST, text: value.width });

/** An expression that DuckDB writes out several times. */
export const copied = (part: Part, copies: number): Part =>
  copies === 1
    ? part
    : {
        ...part,
        cell: {
          ...part.cell,
          expressions: part.cell.expressions * copies,
          work: part.cell.work * copies,
        },
        cost: times(part.cost, copies),
      };

/** Rows of which no column has a name. */
export const unnamed = (rows: Part): Part => ({ ...rows, cell: widest(rows), cells: new Map() });

export const endless = (cell: Cell): Cell => ({ ...cell, width: Number.POSITIVE_INFINITY });

/** Rows of which one can stand beside many: a collected value in it is then read once for each. */
export function repeated(rows: Part): Part {
  const spread = (cell: Cell) => (cell.isCollected ? endless(cell) : cell);
  return {
    ...rows,
    cell: spread(rows.cell),
    cells: new Map(Array.from(rows.cells, ([name, cell]) => [name, spread(cell)])),
  };
}

const columnsOf = ({ cells }: Part): Cell[] => [...cells.values()].filter(({ isRow }) => !isRow);
export const widest = (rows: Part): Cell => columnsOf(rows).reduce(larger, rows.cell);

/** The struct that the name of a table stands for: every column, written out. */
export function wholeRow(rows: Part): Cell {
  const { columnCount, names } = rows;
  const long = columnsOf(rows).reduce((sum, { width }) => sum + width, rows.cell.width);
  return {
    ...widest(rows),
    expressions: Math.max(widest(rows).expressions, 1) * Math.max(columnCount, 1),
    fields: columnCount,
    isNested: true,
    isRow: true,
    width: columnCount * SCALAR_CHARS + names + long,
  };
}

/** The first `count` items of a list, or characters of a text. A list whose items are unknown stays whole. */
export function shortened(cell: Cell, count: number): Cell {
  if (!(count >= 0) || (cell.isNested && !cell.item)) return cell;
  const each = Math.max(cell.item?.width ?? 1, cell.item ? SCALAR_CHARS : 1);
  const width = Math.max(count * each, SCALAR_CHARS);
  return width < cell.width
    ? { ...cell, isCollected: cell.item?.isCollected ?? false, width }
    : cell;
}
