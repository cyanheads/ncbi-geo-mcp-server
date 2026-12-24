/**
 * @fileoverview What `ncbigeo_read_file` says beside its result: files left out, columns without a sample, sheets, genes without a row, and cells that are not what they seem.
 * @module mcp-server/tools/file-notices
 */

import { isNumberWithComma } from '@/services/files/cells.js';
import { joinNoted } from '@/services/files/column-profile.js';
import type { NotedCells, OpenTable, SampleMatch } from '@/services/ncbi/types.js';
import type { FileColumn } from './file-columns.js';
import type { GeneSearch } from './file-genes.js';
import type { FileReads } from './file-reads.js';
import { addGreekNameNotice } from './greek-names.js';
import type { Notices } from './notices.js';
import { addStemLoopNotices } from './stem-loops.js';

/** Files that are not in the result, and a sheet name that some of those that are had no use for. */
export function addFileNotices(
  { refused, deferred }: Pick<FileReads, 'refused' | 'deferred'>,
  { stacked, differ, limit }: { stacked: readonly OpenTable[]; differ: number; limit: number },
  sheet: string | undefined,
  notices: Notices,
): void {
  if (refused.length > 0) {
    notices.add(`Files not read: ${refused.length}. The entry of each in files says why.`);
    if (refused.some(({ outcome }) => outcome === 'too_large')) {
      notices.add('A file that is too_large beside others can fit in a call of its own.');
    }
  }
  if (differ > 0) {
    notices.add(
      `Files whose columns differ from the others: ${differ}. Their rows are left out; read them in another call.`,
    );
  }
  if (deferred.length > 0) {
    notices.add(
      `Files left for another call: ${deferred.length}, in deferred. One call reads at most ${limit}, and fewer when they are slow to arrive.`,
    );
  }

  const several = stacked.length > 1;
  for (const { file, sheet: read, sheets = [] } of stacked) {
    if (read === undefined || sheets.length < 2) continue;
    const which = several ? `The workbook ${file.name}` : 'This workbook';
    notices.add(`${which} has ${sheets.length} sheets; this is ${read}.`);
  }
  if (sheet !== undefined && stacked.some((table) => table.sheet === undefined)) {
    notices.add('sheet was not used where a file is text and not a workbook.');
  }
}

/** Columns of numbers that match no sample, and the deleted samples they may have been. */
export function addMatchNotices(match: SampleMatch | undefined, notices: Notices): void {
  if (!match || match.unmatchedColumns.length === 0) return;
  const { unmatchedColumns, unmatchedSamples, skippedAccessions } = match;
  const count = unmatchedColumns.length;
  notices.add(
    `${count} ${count === 1 ? 'column of numbers matches' : 'columns of numbers match'} no sample by name.`,
  );
  if (unmatchedSamples.length > 0) {
    notices.add('Compare them with the titles in unmatchedSamples.');
  }
  if (skippedAccessions) {
    notices.add(
      `${skippedAccessions.join(', ')} fall between this study's samples and are not listed in it. Pass them to ncbigeo_get_samples to see whether GEO deleted them.`,
    );
  }
}

/** Genes without a row, by the reason, and those found under another name. */
export function addGeneNotices(
  { matches, byAlias, stemLoops }: Pick<GeneSearch, 'matches' | 'byAlias' | 'stemLoops'>,
  notices: Notices,
): void {
  const inputsWith = (status: (typeof matches)[number]['status']) =>
    matches
      .filter((match) => match.status === status)
      .map(({ input }) => input)
      .join(', ');
  const absent = inputsWith('no_row');
  if (absent) notices.add(`No row names ${absent}, which is not zero expression.`);
  const unsearched = inputsWith('not_searchable');
  if (unsearched) {
    notices.add(`Whether the file has ${unsearched} is not known.`);
  }
  addGreekNameNotice(
    matches.filter(({ status }) => status === 'unknown_gene').map(({ input }) => input),
    notices,
  );
  if (byAlias.length > 0) {
    notices.add(
      `Found by an alias alone: ${byAlias.join(', ')}. Another gene can have that name, so check identifiers in geneMatches.`,
    );
  }
  addStemLoopNotices(stemLoops, notices);
}

/**
 * What leaves no row when it is `contains`, and what the files call their rows. Said when no row is selected, and when
 * a gene could not be looked for: either way an identifier as written is what to call again with.
 */
export function addIdentifierNotice(
  search: Pick<GeneSearch, 'matches' | 'rows'> | undefined,
  contains: string | undefined,
  { matchedRows, totalRows }: { matchedRows: number; totalRows: number },
  columns: readonly FileColumn[],
  notices: Notices,
): void {
  const isUnsearched = search?.matches.some(({ status }) => status === 'not_searchable');
  if (totalRows === 0 || (matchedRows > 0 && !isUnsearched)) return;
  if (matchedRows === 0 && contains !== undefined && (!search || search.rows.length > 0)) {
    notices.add(`No row${search ? ' of these genes' : ''} has "${contains}" in any cell.`);
  }
  const named = columns.flatMap(({ name, examples = [] }) => {
    const [shortest] = examples.toSorted((a, b) => a.length - b.length);
    return shortest === undefined ? [] : [{ name, shortest }];
  });
  if (named.length === 0) {
    notices.add(
      'The file shows no identifier to go by. Call again without genes and contains to see its rows.',
    );
    return;
  }
  const names = named.map(({ name }) => name).join(', ');
  const examples = named.map(({ shortest }) => shortest).join(', ');
  notices.add(
    `${named.length === 1 ? `Column ${names} holds` : `Columns ${names} hold`} identifiers such as ${examples}. Use contains with one of them.`,
  );
}

/** Cells whose value is not what the submitter had, and rows that are no part of a sum. */
export function addCellNotices(
  tables: readonly OpenTable[],
  columns: readonly FileColumn[],
  warnings: NotedCells | undefined,
  notices: Notices,
): void {
  const unassigned = new Set(tables.flatMap(({ unassignedRows }) => unassignedRows));
  if (unassigned.size > 0) {
    notices.add(
      `Rows that count reads given to no gene: ${[...unassigned].join(', ')}. The sums leave them out. In SQL, filter them out before adding up a column.`,
    );
  }
  const mixed = columns.flatMap(({ textCells }) => textCells ?? []);
  const text = joinNoted(mixed);
  if (text) {
    const examples = text.examples.map((cell) => `"${cell}"`).join(', ');
    notices.add(
      `Columns of numbers with some text in them: ${mixed.length}. They have no sum, and in SQL they need TRY_CAST(column AS DOUBLE). Their ${text.count} text cells include ${examples}.`,
    );
    if (mixed.some((cells) => cells.examples.some(isNumberWithComma))) {
      notices.add(
        "A number with a comma needs replace(column, ',', '.') inside the TRY_CAST when the comma marks decimals, and replace(column, ',', '') when it marks thousands.",
      );
    }
  }
  if (warnings) {
    notices.add(
      `${warnings.count} identifiers look like dates or Excel date numbers, which usually means a gene name was converted.`,
    );
  }
  const infinite = tables.reduce((sum, { infiniteCells }) => sum + infiniteCells, 0);
  if (infinite > 0) {
    notices.add(
      `${infinite} cells hold Inf or -Inf. They count as missing in sums and are empty in SQL.`,
    );
  }
}
