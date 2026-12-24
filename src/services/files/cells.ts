/**
 * @fileoverview What a cell of a table holds: a number, no value, or text. Every table and matrix reads its cells by these rules.
 * @module services/files/cells
 */

export type Cell = string | number | null;

/** Cells that hold no value, in lower case. */
const MISSING: ReadonlySet<string> = new Set(['', 'na', 'nan', 'n/a', 'null', '-', '--', '.']);

const INFINITE = /^[+-]?inf(?:inity)?$/i;

/** Decimal notation alone, since `Number()` also reads `0x1F` and `0b1`. */
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** `0,14` or `1,204.5`. The comma can mark decimals or thousands, so such a cell stays text. */
const NUMBER_WITH_COMMA = /^[+-]?(?:\d*,\d+(?:e[+-]?\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/i;

const LONG_INTEGER = /^[+-]?\d{16,}$/;

/** Whether a cell is empty or not there. `NA` and its like are filled. */
export function isBlank(cell: Cell | undefined): boolean {
  return cell === null || cell === undefined || (typeof cell === 'string' && cell.trim() === '');
}

/**
 * The number a text holds, the nearest double when it has more digits than one keeps; `null` when it is a
 * missing-value token, an infinite value, or empty; `undefined` when it is something else.
 */
export function parseNumber(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (DECIMAL.test(trimmed)) {
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : null;
  }
  return MISSING.has(trimmed.toLowerCase()) || INFINITE.test(trimmed) ? null : undefined;
}

/**
 * {@link parseNumber} for a cell of a submitter's table. There an integer too long for a double is text, since it
 * can be an identifier and the nearest double is another one.
 */
export function readNumber(cell: Cell | undefined): number | null | undefined {
  if (cell === null || cell === undefined) return null;
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null;
  const value = parseNumber(cell);
  const text = cell.trim();
  const isRounded =
    typeof value === 'number' &&
    LONG_INTEGER.test(text) &&
    BigInt(text.replace('+', '')) !== BigInt(value);
  return isRounded ? undefined : value;
}

/** Whether a text is a number written with a comma. */
export function isNumberWithComma(text: string): boolean {
  return NUMBER_WITH_COMMA.test(text.trim());
}

/** Whether a cell holds a value past the range of numbers: `Inf`, `-Inf`, or one too large for a double. */
export function isInfinite(cell: Cell | undefined): boolean {
  if (typeof cell === 'number') return Math.abs(cell) === Infinity;
  if (typeof cell !== 'string') return false;
  const text = cell.trim();
  return INFINITE.test(text) || (DECIMAL.test(text) && Math.abs(Number(text)) === Infinity);
}
