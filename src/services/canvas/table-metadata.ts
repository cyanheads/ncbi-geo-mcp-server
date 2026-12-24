/**
 * @fileoverview Where each staged table came from, kept under the caller's tenant for as long as a canvas can live. Reading a record takes the canvas ID and the table's name: nothing here lists canvases.
 * @module services/canvas/table-metadata
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { MatrixRef } from '@/services/ncbi/types.js';
import type { TableSize } from './sql-size.js';

/** What {@link TableRecord} says about a table's source. Absent fields are unknown or do not apply. */
export interface TableSource {
  /** The submitter's own name of each column that was renamed for SQL. Pairs, since the names are untrusted keys. */
  labels?: [column: string, label: string][];
  /** What part of the source was loaded: `12 of 246 samples`. Absent for all of it. */
  narrowedBy?: string;
  platform?: string;
  scale?: 'linear' | 'unknown';
  /** ISO date of the source file. */
  sourceDate?: string;
  /** Absent for stacked files, whose table names the file on every row. */
  sourceFile?: string;
  /** The tool whose call staged the table. */
  sourceTool?: string;
  sourceUrl?: string;
  study?: string;
  valueType?: MatrixRef['valueType'];
}

export interface TableRecord extends TableSource {
  /** Source and selection. A stage replaces a table only when both are its own. */
  identity: string;
  kind: 'table' | 'view';
  /** The view over a wide table, or the wide table under a view. One is dropped with the other. */
  partner?: string;
  size: TableSize;
}

/** No canvas outlives seven days under the framework's default cap. */
const RECORD_TTL_SECONDS = 7 * 24 * 60 * 60;

const keyOf = (canvasId: string, table: string) => `canvas/${canvasId}/${table}`;

/** Keeps the records of tables that are already committed, by table name. */
export async function saveTableRecords(
  canvasId: string,
  records: ReadonlyMap<string, TableRecord>,
  ctx: Context,
): Promise<void> {
  const entries = new Map(
    Array.from(records, ([table, record]) => [keyOf(canvasId, table), record]),
  );
  await ctx.state.setMany(entries, { ttl: RECORD_TTL_SECONDS });
}

/** Records of the named tables. A table without one is left out. */
export async function tableRecords(
  canvasId: string,
  tables: readonly string[],
  ctx: Context,
): Promise<Map<string, TableRecord>> {
  const found = await ctx.state.getMany<TableRecord>(tables.map((table) => keyOf(canvasId, table)));
  return new Map(
    tables.flatMap((table) => {
      const record = found.get(keyOf(canvasId, table));
      return record ? [[table, record]] : [];
    }),
  );
}

/** Forgets tables that were dropped. */
export async function deleteTableRecords(
  canvasId: string,
  tables: readonly string[],
  ctx: Context,
): Promise<void> {
  await ctx.state.deleteMany(tables.map((table) => keyOf(canvasId, table)));
}
