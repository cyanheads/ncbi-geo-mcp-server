/**
 * @fileoverview Submitter files as a DuckDB table, with a second table that says what each column is.
 * @module services/canvas/file-stage
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { ColumnSchema } from '@cyanheads/mcp-ts-core/canvas';
import { rowFilter } from '@/services/files/row-filter.js';
import { type SharedColumn, sharedColumns } from '@/services/files/stack.js';
import { checkBudget } from '@/services/ncbi/call-budget.js';
import type {
  OpenTable,
  RemoteFile,
  SampleMatch,
  StageTarget,
  TableSelection,
} from '@/services/ncbi/types.js';
import { commonValue } from './common-value.js';
import { fileColumns, fileTables } from './sql-names.js';
import { sqlValue } from './sql-value.js';
import { emptyRow, type Row, type Stage, schemaOf, sourceTool } from './stage-writer.js';
import { type TableSource, tableRecords } from './table-metadata.js';

/** Lead a table of stacked files, whatever columns are selected. */
const STACKED_COLUMNS = ['file', 'gsm'];

/** A column and its name in SQL. */
type StagedColumn = SharedColumn & { column: string };

/** The study in a study-level file's address or name. */
function studyOfFile({ url, name }: RemoteFile): string | undefined {
  const folder = /\/series\/[^/]+\/(GSE\d+)\//.exec(url ?? '')?.[1];
  return folder ?? /^GSE\d+/i.exec(name)?.[0].toUpperCase();
}

/**
 * The study all the files belong to. Files of single samples do not name one, so theirs is that of the samples
 * table this call has already staged. `undefined` when they come from several.
 */
export async function studyOfFiles(
  files: readonly RemoteFile[],
  target: StageTarget,
  ctx: Context,
): Promise<string | undefined> {
  const studies = files.map(studyOfFile);
  if (studies.some((study) => study !== undefined)) return commonValue(studies);
  const staged = target.tables.map(({ name }) => name);
  const records = await tableRecords(target.canvasId, staged, ctx);
  return commonValue(Array.from(records.values(), ({ study }) => study));
}

/** The columns a selection keeps. A column has the same SQL name however few are kept. */
function stagedColumns(tables: readonly OpenTable[], selected?: readonly string[]): StagedColumn[] {
  const shared = sharedColumns(tables);
  const names = fileColumns(
    shared.map(({ name }) => name),
    tables.length > 1 ? STACKED_COLUMNS : [],
  );
  const kept = selected && new Set(selected);
  return shared
    .map((column, index) => ({ ...column, column: names[index] ?? column.name }))
    .filter(({ name }) => !kept || kept.has(name));
}

async function* fileRows(
  tables: readonly OpenTable[],
  columns: readonly StagedColumn[],
  selection: TableSelection,
  ctx: Context,
): AsyncGenerator<Row> {
  for (const table of tables) {
    const isSelected = rowFilter(table.columns, selection);
    for await (const cells of table.rows()) {
      checkBudget(ctx);
      if (!isSelected(cells)) continue;
      const row = emptyRow();
      if (tables.length > 1) {
        row.file = table.file.name;
        row.gsm = table.file.gsm ?? null;
      }
      for (const { column, position, type } of columns)
        row[column] = sqlValue(cells[position], type);
      yield row;
    }
  }
}

/** One row per column, so that a wide table can be unpivoted, joined to samples, and scaled by library size. */
function columnRows(
  columns: readonly StagedColumn[],
  tables: readonly OpenTable[],
  match: SampleMatch | undefined,
): Row[] {
  const samples = new Map(match?.matched.map((matched) => [matched.column, matched]));
  // The columns of a file of one sample are not matched. All but its identifiers are that sample's.
  const onlySample = tables.length === 1 ? tables[0]?.file.gsm : undefined;
  return columns.map(({ column, name, header, role, sum }) => {
    const sample = samples.get(name);
    const row = emptyRow();
    row.column_name = column;
    row.header = header ?? null;
    row.role = role;
    row.gsm = sample?.gsm ?? (role === 'identifier' ? null : (onlySample ?? null));
    row.measure = sample?.measure ?? null;
    row.sum = sqlValue(sum, 'number');
    return row;
  });
}

function describeSelection(
  { tokens, contains, columns, sheet, headerRow }: TableSelection,
  columnCount: number,
): string {
  return [
    ...(sheet === undefined ? [] : [`sheet "${sheet}"`]),
    ...(headerRow === undefined ? [] : [`header row ${headerRow}`]),
    ...(tokens ? [`rows naming one of ${tokens.size} gene identifiers`] : []),
    ...(contains === undefined ? [] : [`rows containing "${contains}"`]),
    ...(columns ? [`${new Set(columns).size} of ${columnCount} columns`] : []),
  ].join(', ');
}

/** Several files are stacked, and must have as many columns as each other. */
export function fileStage(
  tables: readonly OpenTable[],
  match: SampleMatch | undefined,
  selection: TableSelection,
  study: string | undefined,
  ctx: Context,
): Stage {
  const files = tables.map(({ file }) => file);
  const fileNames = files.map(({ name }) => name);
  const isStacked = tables.length > 1;
  const columns = stagedColumns(tables, selection.columns);

  const sourceFile = commonValue(fileNames);
  const sourceUrl = commonValue(files.map(({ url }) => url));
  const sourceDate = commonValue(files.map(({ date }) => date));
  const narrowedBy = describeSelection(selection, tables[0]?.columns.length ?? 0);
  const source: TableSource = {
    ...sourceTool(ctx),
    ...(study && { study }),
    ...(sourceFile && { sourceFile }),
    ...(sourceUrl && { sourceUrl }),
    ...(sourceDate && { sourceDate }),
    ...(narrowedBy && { narrowedBy }),
  };
  const addresses = files.map(({ url, inArchive, name }) => url ?? `${inArchive}/${name}`);

  return {
    origin: `files ${addresses.sort().join(' ')}`,
    selection: { ...selection },
    parts: (named) => {
      const names = fileTables(fileNames, study, named);
      return [
        {
          name: names.table,
          description: isStacked
            ? `The rows of ${files.length} files, each with its file and gsm.`
            : `The rows of ${fileNames[0]}.`,
          schema: [
            ...schemaOf('VARCHAR', isStacked ? STACKED_COLUMNS : []),
            ...columns.map(
              ({ column, type }): ColumnSchema => ({
                name: column,
                type: type === 'number' ? 'DOUBLE' : 'VARCHAR',
              }),
            ),
          ],
          rows: fileRows(tables, columns, selection, ctx),
          source: {
            ...source,
            labels: columns.flatMap(({ column, header }) =>
              header === undefined ? [] : [[column, header]],
            ),
          },
        },
        {
          name: names.columns,
          description: `One row per column of ${names.table}: its header, role, sample, and sum over the whole file.`,
          schema: [
            ...schemaOf('VARCHAR', ['column_name', 'header', 'role', 'gsm', 'measure']),
            ...schemaOf('DOUBLE', ['sum']),
          ],
          rows: columnRows(columns, tables, match),
          source,
        },
      ];
    },
  };
}
