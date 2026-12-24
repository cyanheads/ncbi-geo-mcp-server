/**
 * @fileoverview Where a table starts and ends: the lines before it, the line that names its columns, the first row, and the mark after the last.
 * @module services/files/table-shape
 */

import { type Cell, isBlank, readNumber } from './cells.js';
import { isIdentifierName } from './column-profile.js';

/** A row of a file, with the 1-based line or sheet row it starts at. Blank rows are left out. */
export interface SourceRow {
  cells: Cell[];
  line: number;
}

/** Rows read to find a table's delimiter and header. */
export const LEADING_ROWS = 200;

export interface TableStart {
  /** The first line of the rows. */
  firstLine: number;
  header?: SourceRow;
}

/** `0,14` or `1,204`. A comma can mark decimals or thousands, so the cell stays text, but it names no column. */
const NUMBER_WITH_COMMA = /^[+-]?\d[\d.]*(?:,\d+)+(?:\.\d+)?(?:e[+-]?\d+)?$/i;

const isNumber = (cell: Cell | undefined) =>
  typeof readNumber(cell) === 'number' || NUMBER_WITH_COMMA.test(String(cell).trim());

/** What Excel shows for a formula that failed. */
const EXCEL_ERROR = /^#(?:N\/A|DIV\/0!|VALUE!|REF!|NUM!|NAME\?|NULL!)$/;

/** A cell that can name a column: filled, and not a number, a missing-value token, or an Excel error. */
const isName = (cell: Cell | undefined) =>
  readNumber(cell) === undefined && !isNumber(cell) && !EXCEL_ERROR.test(String(cell).trim());

/**
 * Rows that HTSeq and STAR write beside the genes, for the reads they gave to none. HTSeq's start with `__`, which
 * its older versions left out and submitters take off.
 */
const UNASSIGNED: ReadonlySet<string> = new Set(
  'no_feature ambiguous too_low_aQual not_aligned alignment_not_unique N_unmapped N_multimapping N_noFeature N_ambiguous'.split(
    ' ',
  ),
);

/** The name of a row that counts reads given to no gene, in its first cell or after a row number; `undefined` for others. */
export function unassignedRow([first, second]: readonly Cell[]): string | undefined {
  const name = String((readNumber(first) === undefined ? first : second) ?? '').trim();
  return UNASSIGNED.has(name.replace(/^__/, '')) ? name : undefined;
}

/** The last line of a table in SOFT, GEO's own format, which submitters copy along with it. */
const TABLE_END = /^!\w+_table_end$/i;

/** Whether a row only marks the end of a table, in one cell or in each of them. */
export const isTableEnd = ({ cells }: SourceRow) =>
  cells.every((cell) => isBlank(cell) || TABLE_END.test(String(cell).trim()));

const isTitle = ({ cells }: SourceRow) => cells.slice(1).every(isBlank);

/** The places after the first that hold numbers. In a table of one column, the first counts. */
function numberPlaces({ cells }: SourceRow, width: number): number[] {
  return cells.flatMap((cell, place) =>
    (place > 0 || width === 1) && isNumber(cell) ? place : [],
  );
}

/** The most frequent number of cells in a row. */
export function usualWidth(rows: readonly SourceRow[]): number {
  const counts = new Map<number, number>();
  for (const { cells } of rows) counts.set(cells.length, (counts.get(cells.length) ?? 0) + 1);
  let usual = 0;
  for (const [width, count] of counts) if (count > (counts.get(usual) ?? 0)) usual = width;
  return usual;
}

/** A line over the rows, read for the names it gives the columns that hold numbers. */
interface NameLine {
  /** How many different names it gives them; 0 when at least as many of its cells there are numbers. */
  distinct: number;
  /** Whether it names each of them, a name for each or not. */
  isComplete: boolean;
  /** Whether no two of them share a name. */
  isDistinct: boolean;
  /**
   * Whether it is a line of labels and not of values wherever it stands: complete, over three columns or more, and
   * with two different labels, where a row without values repeats one word.
   */
  isLabels: boolean;
  row: SourceRow;
}

function readNames(row: SourceRow, places: readonly number[], width: number): NameLine {
  // R writes no cell for the column of row names, so its header is one short.
  const shift = row.cells.length === width - 1 ? 1 : 0;
  const cells = places.map((place) => row.cells[place - shift]);
  const names = cells.filter(isName);
  const distinct = names.length > cells.filter(isNumber).length ? new Set(names).size : 0;
  const isComplete = names.length === places.length && names.length > 0;
  return {
    row,
    distinct,
    isComplete,
    isDistinct: isComplete && distinct === places.length,
    isLabels: isComplete && places.length > 2 && distinct > 1,
  };
}

/** Two lines that name the columns between them, such as samples over their measures, as one. */
function joinLines(upper: SourceRow, lower: SourceRow): SourceRow {
  const width = Math.max(upper.cells.length, lower.cells.length);
  const cellAt = ({ cells }: SourceRow, place: number) => cells[place - (width - cells.length)];
  const cells = Array.from({ length: width }, (_, place) =>
    [cellAt(upper, place), cellAt(lower, place)]
      .filter((cell) => !isBlank(cell))
      .map((cell) => String(cell).trim())
      .join(' '),
  );
  return { line: lower.line, cells };
}

/**
 * The header with the label of its group before each name that repeats: a line above it with one label over several
 * columns, as merged cells are saved. `undefined` when that does not tell all of its columns apart.
 */
function labelGroups(header: SourceRow, above: SourceRow | undefined): SourceRow | undefined {
  const names = header.cells.map((cell) => (isBlank(cell) ? '' : String(cell).trim()));
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  let label = '';
  const cells = names.map((name, place) => {
    const own = above?.cells[place];
    if (!isBlank(own)) label = String(own).trim();
    return name !== '' && label !== '' && (counts.get(name) ?? 0) > 1 ? `${label} ${name}` : name;
  });
  const filled = cells.filter((name) => name !== '');
  return new Set(filled).size === filled.length ? { line: header.line, cells } : undefined;
}

const SAMPLE = /^GSM\d+$/i;

/** Whether a line holds nothing but sample accessions, as GEO's template for submitters has over the header. */
function isSampleLine({ cells }: SourceRow): boolean {
  const filled = cells.filter((cell) => !isBlank(cell));
  return filled.length > 0 && filled.every((cell) => SAMPLE.test(String(cell).trim()));
}

/** The header with the accession above each name in front of it. One accession can stand over several columns. */
function labelSamples(header: SourceRow, { cells: above }: SourceRow): SourceRow {
  const starts = above.flatMap((cell, place) => (isBlank(cell) ? [] : place));
  const cells = header.cells.map((name, place) => {
    const at = starts.findLastIndex((start) => start <= place);
    const start = starts[at];
    if (start === undefined || isBlank(name)) return name;
    // The last sample has as many columns as the one before it. More can follow that are no sample's.
    const end = starts[at + 1] ?? start + (at > 0 ? start - (starts[at - 1] ?? 0) : 1);
    return place < end ? `${String(above[start]).trim()} ${String(name).trim()}` : name;
  });
  return { line: header.line, cells };
}

/** Whether a first row names columns that are numbers themselves, such as samples 614, 624, and 633. */
function namesNumbers([first, ...others]: readonly SourceRow[]): boolean {
  const corner = first?.cells[0];
  if (!isBlank(corner)) return isIdentifierName(String(corner));
  return others.length > 0 && others.every(({ cells }) => !isBlank(cells[0]));
}

/**
 * Finds the header among a file's first rows: a line of names over columns that hold numbers.
 *
 * - Of several such lines, the one with the most different names is the header, and of two that name every column
 *   the lower. Group labels above the names are a line of this kind.
 * - When its names repeat and the line above or below it is one of labels, the two make one header. So do the line
 *   above it and its own names when that one has a label for each group of columns, or names samples by accession.
 * - Without such a line, the first row is the header when its first cell can only be a column's name, and otherwise
 *   `comment`, the last comment line before the rows, when it has a cell for every column (`#chrom  start  end`).
 *
 * The rows start right after the header, whatever the first of them holds, or after a line of labels under it.
 */
export function findTableStart(rows: readonly SourceRow[], comment?: SourceRow): TableStart {
  const isTable = rows.some((row) => !isTitle(row));
  let start = isTable ? rows.findIndex((row) => !isTitle(row)) : 0;
  const width = usualWidth(rows.slice(start));
  // A sample alone over its values: one cell over two, as R writes a table of one column.
  const alone = rows[start - 1];
  if (width === 2 && alone?.cells.length === 1 && isNumber(rows[start]?.cells[1])) start--;

  const table = rows.slice(start);
  const whole = table.filter(({ cells }) => cells.length >= width - 1);
  const numbered = whole.filter((row) => numberPlaces(row, width).length > 0);
  // The first row of numbers ends the search, and is in it as a header can have a number among its names.
  const [firstNumbered] = numbered;
  const searched = firstNumbered ? whole.indexOf(firstNumbered) + 1 : 0;
  const lines = whole.slice(0, searched).map((row) => {
    const data = numbered.find(({ line }) => line > row.line);
    return readNames(row, data ? numberPlaces(data, width) : [], width);
  });
  let best = lines.reduce<NameLine | undefined>((found, line) => {
    const isLower = line.isDistinct && line.isLabels && line.distinct === found?.distinct;
    return line.distinct > (found?.distinct ?? 0) || isLower ? line : found;
  }, undefined);

  if (!best) {
    const firstLine = table[0]?.line ?? 1;
    if (table[0] && namesNumbers(table)) {
      return { header: table[0], firstLine: table[1]?.line ?? firstLine + 1 };
    }
    const isHeader = comment && width > 1 && comment.cells.length === width;
    return { firstLine, ...(isHeader && { header: comment }) };
  }

  // Labels over groups of columns can be more than the names under them, which repeat for each group.
  const under = lines[lines.indexOf(best) + 1];
  const isGrouped = under?.isComplete && !under.isDistinct && best.row.cells.slice(1).some(isBlank);
  if (isGrouped && labelGroups(under.row, best.row)) best = under;
  const isUnderSamples = under?.isComplete && isSampleLine(best.row);
  if (isUnderSamples && isIdentifierName(String(under.row.cells[0]))) best = under;

  const at = lines.indexOf(best);
  const [upper, lower] = [lines[at - 1], lines[at + 1]].map((line) =>
    line?.isLabels ? line.row : undefined,
  );
  const { line: headerLine } = best.row;
  const above = rows.filter(({ line }) => line < headerLine);
  const samples = above.findLast(isSampleLine);
  let header = best.row;
  if (samples) header = labelSamples(best.row, samples);
  else if (best.isComplete && !best.isDistinct) {
    if (lower) header = joinLines(best.row, lower);
    else if (upper) header = joinLines(upper, best.row);
    else header = labelGroups(best.row, above.at(-1)) ?? best.row;
  }
  const { line: last } = lower ?? best.row;
  return { header, firstLine: rows.find(({ line }) => line > last)?.line ?? last + 1 };
}

/** Column names of a BED file without a header, as UCSC defines them. */
const BED_COLUMNS = [
  'chrom',
  'chromStart',
  'chromEnd',
  'name',
  'score',
  'strand',
  'thickStart',
  'thickEnd',
  'itemRgb',
  'blockCount',
  'blockSizes',
  'blockStarts',
];

/** Files with other widths have the first six columns of BED and more of their own. */
const BED_WIDTHS: ReadonlySet<number> = new Set([3, 4, 5, 6, 8, 9, 12]);

export interface ColumnNames {
  /** A name for each column, and no name twice. */
  names: string[];
  /** Those of {@link ColumnNames.names} that tell no column from another: made up here, or on several columns. */
  unclear: ReadonlySet<string>;
  /** What the header says of each column, trimmed. Empty where it says nothing. */
  written: string[];
}

/** One name for each of `width` columns. `isShifted` puts `row_id` before a header that is one cell short. */
export function columnNames(
  header: SourceRow | undefined,
  width: number,
  { isShifted, isBed }: { isShifted: boolean; isBed: boolean },
): ColumnNames {
  const cells = header ? [...(isShifted ? [null] : []), ...header.cells] : [];
  const written = Array.from({ length: width }, (_, place) => String(cells[place] ?? '').trim());
  const known = BED_WIDTHS.has(width) ? BED_COLUMNS : BED_COLUMNS.slice(0, 6);
  const unnamed = (place: number) => {
    if (!header) return (isBed ? known[place] : undefined) ?? `column_${place + 1}`;
    return place === 0 ? 'row_id' : `column_${place + 1}`;
  };

  const taken = new Set(written);
  const used = new Set<string>();
  const unclear = new Set<string>();
  const names = written.map((name, place) => {
    if (name !== '' && !used.has(name)) {
      used.add(name);
      return name;
    }
    if (name !== '') unclear.add(name);
    const base = name || unnamed(place);
    let unique = base;
    for (let n = 2; taken.has(unique) || used.has(unique); n++) unique = `${base}_${n}`;
    used.add(unique);
    unclear.add(unique);
    return unique;
  });
  return { names, unclear, written };
}
