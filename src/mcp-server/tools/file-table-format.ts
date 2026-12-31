/**
 * @fileoverview The `content[]` text of `ncbigeo_read_file`: the files, the columns, the rows, and which sample and gene each belongs to.
 * @module mcp-server/tools/file-table-format
 */

import type { FileEntry, FileTableOutput } from './file-table-output.js';
import {
  blocks,
  type Cell,
  codeCell,
  copyable,
  indented,
  link,
  renderCell,
  renderDataProcessing,
  renderGaps,
  renderPage,
  renderStaged,
  table,
} from './shared-output.js';
import { cell, inline } from './submitter-text.js';

type SampleMatch = NonNullable<FileTableOutput['sampleMatch']>;
type GeneMatch = FileTableOutput['geneMatches'][number];

const copyableList = (values: readonly string[]) => values.map(copyable).join(', ') || 'none';

export function renderFileTable(output: FileTableOutput): string {
  const { files, columns, totalColumns, truncated, shownColumns, rows } = output;
  const { totalRows, matchedRows, offset, nextOffset, geneMatches, deferred } = output;
  const { sampleMatch, dataProcessing, identifierWarnings, staged, gaps, dataNotice } = output;
  return blocks(
    dataNotice,
    '**Files**',
    renderOutcomes(files),
    ...files.map(renderDetails),
    deferred.length > 0 ? `Not read in this call: ${copyableList(deferred)}` : '',
    `**Columns**: ${columns.length} of ${totalColumns} shown. Left out by column_limit: ${truncated}.`,
    table(
      ['Column', 'Type', 'Role', 'Identifiers', 'Sum over the file', 'Missing', 'Text cells'],
      columns.map(({ name, type, role, idType, examples, sum, missing, textCells }) => [
        codeCell(name),
        type,
        role,
        { markdown: identifierCell(idType, examples) },
        sum,
        missing,
        textCells && `${textCells.count}, such as ${textCells.examples.join(', ')}`,
      ]),
    ),
    `**Rows**: ${totalRows} in the files, ${matchedRows} selected. ${renderPage('selected rows', { total: matchedRows, shown: rows.length, offset, nextOffset })}`,
    rows.length > 0
      ? table(
          shownColumns,
          rows.map((row) => row.map((value): Cell => value ?? { markdown: '_null_' })),
        )
      : `Shown columns: ${copyableList(shownColumns)}`,
    renderGenes(geneMatches),
    sampleMatch ? renderMatch(sampleMatch) : '',
    identifierWarnings
      ? `Identifiers that look like dates: ${identifierWarnings.count}, such as ${copyableList(identifierWarnings.examples)}`
      : '',
    dataProcessing.length > 0 ? '' : 'Data processing: no notes were found.',
    renderDataProcessing(dataProcessing),
    renderStaged(staged),
    renderGaps(gaps),
  );
}

/** The kind of identifier in a column, and some as the file writes them. */
function identifierCell(idType = '', examples: readonly string[] = []): string {
  if (examples.length === 0) return idType;
  const listed = examples.map((example) => renderCell(codeCell(example))).join(', ');
  return `${idType && `${idType}, `}such as ${listed}`;
}

/** Tabs and spaces would not show. */
const DELIMITERS: ReadonlyMap<string, string> = new Map([
  ['\t', 'tab'],
  [' ', 'space'],
]);

function renderOutcomes(files: readonly FileEntry[]): string {
  return table(
    ['File', 'Outcome', 'Sample', 'Bytes', 'Date', 'Rows', 'Header line', 'Delimiter', 'Reason'],
    files.map(({ name, url, outcome, gsm, sizeBytes, fileDate, ...file }) => [
      url ? link(name, url) : name,
      outcome,
      gsm,
      sizeBytes,
      fileDate,
      file.rows,
      file.headerRow,
      file.delimiter === undefined ? undefined : (DELIMITERS.get(file.delimiter) ?? file.delimiter),
      file.reason,
    ]),
  );
}

/** What a file has beside its line in the table of files. */
function renderDetails({
  name,
  sheet,
  sheets,
  preamble = [],
  preambleTotal,
  ownHeaders = [],
  columnSums = [],
}: FileEntry): string {
  const facts = [
    sheet !== undefined && `Sheet read: ${copyable(sheet)}`,
    sheets && `Sheets: ${copyableList(sheets)}`,
    ownHeaders.length > 0 &&
      `Its own headers: ${ownHeaders.map(({ column, header }) => `${copyable(column)} is ${copyable(header)}`).join(', ')}`,
    columnSums.length > 0 &&
      `Sums over the file: ${columnSums.map(({ column, sum }) => `${copyable(column)} ${sum}`).join(', ')}`,
    preamble.length > 0 &&
      `Before the header, ${preamble.length} of ${preambleTotal} lines:\n${preamble.map((line) => `- ${inline(line)}`).join('\n')}`,
  ].filter((fact) => fact !== false && fact !== undefined);
  if (facts.length === 0) return '';
  return `${inline(name)}\n\n${facts.map((fact) => `- ${indented(fact)}`).join('\n')}`;
}

function renderGenes(matches: readonly GeneMatch[]): string {
  if (matches.length === 0) return '';
  const hasNearNames = matches.some(({ nearNames }) => nearNames);
  const hasGenes = matches.some(({ genes }) => genes);
  const header = ['Input', 'Status', 'Rows', 'Column', 'Identifiers found', 'Candidates'];
  return blocks(
    '**Genes asked for**',
    table(
      [...header, ...(hasNearNames ? ['Near names'] : []), ...(hasGenes ? ['Resolved genes'] : [])],
      matches.map(
        ({ input, status, rows, column, identifiers, candidates = [], nearNames, genes }) => [
          codeCell(input),
          status,
          rows,
          column === undefined ? undefined : codeCell(column),
          identifiers?.join(', '),
          candidates
            .map(({ geneId, symbol, description, taxId }) =>
              [`${symbol ?? 'no symbol'} (${geneId})`, `taxonomy ID ${taxId}`, description]
                .filter(Boolean)
                .join(', '),
            )
            .join('; '),
          ...(hasNearNames ? [nearNames?.join(', ')] : []),
          ...(hasGenes
            ? [
                genes
                  ?.map(({ geneId, symbol }) => (symbol ? `${symbol} (${geneId})` : geneId))
                  .join(', '),
              ]
            : []),
        ],
      ),
    ),
  );
}

function renderMatch(match: SampleMatch): string {
  const { rule, matched, matchedTotal, skippedAccessions } = match;
  const { unmatchedColumns, unmatchedColumnsTotal, unmatchedSamples, unmatchedSamplesTotal } =
    match;
  return blocks(
    `**Columns and their samples**: ${matchedTotal} matched${rule ? ` by ${cell(rule)}` : ''}, ${matched.length} listed`,
    table(
      ['Column', 'Sample', 'Title', 'Measure'],
      matched.map(({ column, gsm, title, measure }) => [codeCell(column), gsm, title, measure]),
    ),
    unmatchedColumnsTotal > 0
      ? `Number columns without a sample, ${unmatchedColumns.length} of ${unmatchedColumnsTotal}: ${copyableList(unmatchedColumns)}`
      : 'Number columns without a sample: none',
    unmatchedSamplesTotal > 0
      ? `Samples without a column: ${unmatchedSamplesTotal}, ${unmatchedSamples.length} listed`
      : 'Samples without a column: none',
    table(
      ['Sample', 'Title'],
      unmatchedSamples.map(({ gsm, title }) => [gsm, title]),
    ),
    skippedAccessions
      ? `Accessions the study skips: ${skippedAccessions.join(', ') || 'none'}`
      : '',
  );
}
