/**
 * @fileoverview The entry of each file in the result of `ncbigeo_read_file`: those read, those whose columns differ, and those that did not open.
 * @module mcp-server/tools/file-entries
 */

import type { OpenTable } from '@/services/ncbi/types.js';
import { type FileColumn, ownHeadersOf, sumsOf } from './file-columns.js';
import type { RefusedFile } from './file-reads.js';
import type { FileEntry } from './file-table-output.js';

/** Column names quoted in the reason of a file that is left out. */
const NAMED_COLUMNS = 10;

/** What an opened file says about itself. */
function describe(table: OpenTable): Omit<FileEntry, 'outcome'> {
  const { file, rowCount, headerRow, delimiter, sheet, sheets, preamble } = table;
  const { name, url, gsm, sizeBytes, date } = file;
  return {
    name,
    ...(url && { url }),
    ...(gsm && { gsm }),
    ...(sizeBytes !== undefined && { sizeBytes }),
    ...(date && { fileDate: date }),
    rows: rowCount,
    ...(headerRow !== undefined && { headerRow }),
    ...(delimiter !== undefined && { delimiter }),
    ...(sheet !== undefined && { sheet }),
    ...(sheets && { sheets }),
    preamble,
  };
}

function readEntry(table: OpenTable, shown: readonly FileColumn[], isStacked: boolean): FileEntry {
  return {
    ...describe(table),
    outcome: 'read',
    ...(isStacked && {
      ownHeaders: ownHeadersOf(table, shown),
      columnSums: sumsOf(table, shown),
    }),
  };
}

function differingEntry(table: OpenTable): FileEntry {
  const { columns } = table;
  const names = columns.slice(0, NAMED_COLUMNS).map(({ name }) => `"${name}"`);
  const more = columns.length - names.length;
  return {
    ...describe(table),
    outcome: 'columns_differ',
    reason: `Its columns are not those of the files read. It has ${columns.length}: ${names.join(', ')}${more > 0 ? `, and ${more} more` : ''}.`,
  };
}

function refusedEntry({ file: { name, url, gsm }, outcome, reason }: RefusedFile): FileEntry {
  return { name, ...(url && { url }), ...(gsm && { gsm }), outcome, reason };
}

/** One entry per file, those with rows in the result first. `shown` are the columns the result shows. */
export function fileEntries(
  stacked: readonly OpenTable[],
  differ: readonly OpenTable[],
  refused: readonly RefusedFile[],
  shown: readonly FileColumn[],
): FileEntry[] {
  return [
    ...stacked.map((table) => readEntry(table, shown, stacked.length > 1)),
    ...differ.map(differingEntry),
    ...refused.map(refusedEntry),
  ];
}
