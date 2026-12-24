/**
 * @fileoverview The value tables of a Series Matrix and of an NCBI count file, read line by line.
 * @module services/matrix/matrix-reader
 */

import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { parseNumber } from '@/services/files/cells.js';
import { STATIC_HOST } from '@/services/ncbi/hosts.js';
import type { MatrixRef } from '@/services/ncbi/types.js';
import {
  incompleteAnswer,
  matrixNotNumeric,
  upstreamUnavailable,
} from '@/services/ncbi/upstream-errors.js';

/** The lines around the table of a Series Matrix. */
export const TABLE_BEGIN = '!series_matrix_table_begin';
export const TABLE_END = '!series_matrix_table_end';

/** Whether a line of the table has neither an ID nor a value. */
export const isBlankRow = (line: string) => /^[\t"]*$/.test(line);

/** The ID of a row of the table, which its line starts with. */
export const rowIdOf = (line: string) => unquoted(line.slice(0, cellEnd(line, 0)));

const QUOTE = 34;
const PLUS = 43;
const MINUS = 45;
const POINT = 46;
const ZERO = 48;

/** Digits a plain decimal can have and still be exact as an integer in a double. */
const MAX_EXACT_DIGITS = 15;
const POWERS_OF_TEN = Array.from({ length: MAX_EXACT_DIGITS + 1 }, (_, power) =>
  Number(`1e${power}`),
);

export interface MatrixRow {
  featureId: string;
  /** In the order of `sampleIds`; `null` where the file has no number. */
  values: (number | null)[];
}

/** The sample accessions in the first line of an NCBI count file. `undefined` when it is not such a line. */
export function countFileSamples(headerLine: string): string[] | undefined {
  const [first, ...samples] = headerLine.split('\t').map(unquoted);
  const isHeader = first === 'GeneID' && samples.length > 0 && samples.every(isSampleId);
  return isHeader ? samples : undefined;
}

function isSampleId(text: string): boolean {
  return /^GSM\d+$/.test(text);
}

/**
 * Every row of a matrix file's table, in file order, without the blank ones, which can run to millions. Fails with
 * `upstream_unavailable` when the table's samples are not `sampleIds`, when a row has another number of cells, and
 * when a Series Matrix ends before its end marker. A cell that is neither a number nor a missing value is damage in
 * a count file, and in a Series Matrix what the submitter deposited: that fails with `matrix_not_numeric`. Lines
 * after the marker are read, so the gzip check still runs.
 */
export async function* matrixRows(
  lines: AsyncIterable<string>,
  { source, sampleIds }: Pick<MatrixRef, 'source' | 'sampleIds'>,
): AsyncGenerator<MatrixRow> {
  let part: 'preamble' | 'header' | 'rows' | 'after' =
    source === 'series_matrix' ? 'preamble' : 'header';
  let positions: number[] = [];
  let rowNumber = 0;

  for await (const line of lines) {
    if (part === 'rows') {
      if (source === 'series_matrix' && line === TABLE_END) part = 'after';
      else {
        rowNumber++;
        if (!isBlankRow(line)) yield readRow(line, positions, { source, sampleIds }, rowNumber);
      }
    } else if (part === 'header') {
      positions = samplePositions(line, sampleIds);
      part = 'rows';
    } else if (part === 'preamble' && line === TABLE_BEGIN) {
      part = 'header';
    }
  }
  if (part !== (source === 'series_matrix' ? 'after' : 'rows')) throw incompleteAnswer(STATIC_HOST);
}

/** For each column of the table, its sample's place in `sampleIds`. */
function samplePositions(headerLine: string, sampleIds: string[]): number[] {
  const places = new Map(sampleIds.map((gsm, place) => [gsm, place]));
  const columns = headerLine.split('\t').slice(1).map(unquoted);
  const positions = columns.map((gsm) => places.get(gsm));
  const known = positions.filter((place) => place !== undefined);
  const isComplete = known.length === columns.length && new Set(known).size === sampleIds.length;
  if (!isComplete || columns.length !== sampleIds.length) {
    throw unreadable('whose table does not hold the samples of its header');
  }
  return known;
}

function readRow(
  line: string,
  positions: number[],
  { source, sampleIds }: Pick<MatrixRef, 'source' | 'sampleIds'>,
  rowNumber: number,
): MatrixRow {
  const featureId = rowIdOf(line);
  const values = new Array<number | null>(sampleIds.length).fill(null);
  let start = cellEnd(line, 0) + 1;
  let column = 0;
  for (; start <= line.length && column < positions.length; column++) {
    const end = cellEnd(line, start);
    const value = readCell(line, start, end);
    const place = positions[column] ?? 0;
    if (value === undefined) {
      const gsm = sampleIds[place] ?? '';
      throw source === 'series_matrix'
        ? matrixNotNumeric(gsm, rowNumber)
        : unreadable(
            `in which the value of ${gsm} in table row ${rowNumber} is neither a number nor missing`,
          );
    }
    values[place] = value;
    start = end + 1;
  }
  if (column !== positions.length || start <= line.length) {
    throw unreadable(
      `in which table row ${rowNumber} does not have one value for each of its ${sampleIds.length} samples`,
    );
  }
  return { featureId, values };
}

function cellEnd(line: string, start: number): number {
  const tab = line.indexOf('\t', start);
  return tab === -1 ? line.length : tab;
}

/**
 * The number in `line` from `start` to `end`, `null` when it is missing, `undefined` when it is something else.
 * Plain decimals of up to {@link MAX_EXACT_DIGITS} digits are computed here: the digits and the power of ten are both
 * exact, so the one division gives the same number as `Number()`. A file holds tens of millions of such cells.
 */
function readCell(line: string, start: number, end: number): number | null | undefined {
  const sign = line.charCodeAt(start);
  let at = sign === MINUS || sign === PLUS ? start + 1 : start;
  let digits = 0;
  let digitCount = 0;
  let decimals = -1;
  for (; at < end; at++) {
    const code = line.charCodeAt(at);
    if (code === POINT && decimals < 0) {
      decimals = 0;
      continue;
    }
    const digit = code - ZERO;
    if (digit < 0 || digit > 9 || digitCount === MAX_EXACT_DIGITS) break;
    digits = digits * 10 + digit;
    digitCount++;
    if (decimals >= 0) decimals++;
  }
  if (at < end || digitCount === 0) return parseNumber(unquoted(line.slice(start, end)));
  const size = digits / (POWERS_OF_TEN[decimals] ?? 1);
  return sign === MINUS ? -size : size;
}

/** A cell without the quotes around it, and with doubled quotes inside it made single. */
function unquoted(cell: string): string {
  const isQuoted =
    cell.length > 1 && cell.charCodeAt(0) === QUOTE && cell.charCodeAt(cell.length - 1) === QUOTE;
  return isQuoted ? cell.slice(1, -1).replaceAll('""', '"') : cell;
}

function unreadable(problem: string): McpError {
  return upstreamUnavailable(STATIC_HOST, `sent a matrix ${problem}`);
}
