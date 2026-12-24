/**
 * @fileoverview The first lines of a text file or rows of a sheet, up to the start of its table, which has to come within fixed limits.
 * @module services/files/leading-rows
 */

import { MAX_BYTES_BEFORE_TABLE, MAX_LINES_BEFORE_TABLE } from '@/services/ncbi/limits.js';
import { fileFailure } from './file-errors.js';

/** Rows read to find a table's delimiter and header. */
export const LEADING_ROWS = 200;

async function* each<T>(batches: AsyncIterable<readonly T[]>): AsyncGenerator<T> {
  for await (const batch of batches) yield* batch;
}

/**
 * Reads the lines at the top of a file for which `isBefore` holds, given each with its place from 0, and up to
 * {@link LEADING_ROWS} after them. `before` counts the first. Fails with `failed` when they are more than a table is
 * looked for under.
 */
export async function readLeading<T>(
  batches: AsyncIterable<readonly T[]>,
  isBefore: (line: T, place: number) => boolean,
  textOf: (line: T) => string,
): Promise<{ head: T[]; before: number }> {
  const head: T[] = [];
  let before = 0;
  let bytes = 0;
  for await (const line of each(batches)) {
    if (before === head.length && isBefore(line, before)) {
      before++;
      bytes += Buffer.byteLength(textOf(line));
      if (before > MAX_LINES_BEFORE_TABLE || bytes > MAX_BYTES_BEFORE_TABLE) {
        throw fileFailure(
          'failed',
          `No table starts within the first ${MAX_LINES_BEFORE_TABLE.toLocaleString('en-US')} lines and ${MAX_BYTES_BEFORE_TABLE / 2 ** 20} MB of the file. One further down cannot be read, with header_row or without.`,
        );
      }
    }
    head.push(line);
    if (head.length >= before + LEADING_ROWS) break;
  }
  return { head, before };
}
