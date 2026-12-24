/**
 * @fileoverview Writes one stage to a canvas: a table, and the small table or view that goes with it, under names no other source holds, with their records.
 * @module services/canvas/stage-writer
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { CanvasInstance, ColumnSchema } from '@cyanheads/mcp-ts-core/canvas';
import { reasonOf } from '@/services/ncbi/call-budget.js';
import type { StagedTable, StageTarget } from '@/services/ncbi/types.js';
import { writeToCanvas } from './canvas-accessor.js';
import { type Selection, selectionDigest } from './sql-names.js';
import {
  saveTableRecords,
  type TableRecord,
  type TableSource,
  tableRecords,
} from './table-metadata.js';

/** A row on its way into DuckDB, from {@link emptyRow}. */
export type Row = Record<string, string | number | null>;

/** Without a prototype, since a submitter's column can be named `constructor`. */
export const emptyRow = (): Row => Object.create(null);

export function schemaOf(type: 'VARCHAR' | 'DOUBLE', names: readonly string[]): ColumnSchema[] {
  return names.map((name) => ({ name, type }));
}

export interface TablePart {
  description: string;
  name: string;
  rows: Iterable<Row> | AsyncIterable<Row>;
  schema: ColumnSchema[];
  source: TableSource;
}

/** A view over the table of the same stage. */
export interface ViewPart {
  description: string;
  name: string;
  rowsPerTableRow: number;
  select: string;
  source: TableSource;
}

/** Tables that are replaced and dropped together. */
export interface Stage {
  /** Where the rows come from, without what was selected of them. */
  origin: string;
  /** The tables, under the names a selection gives them. Only the first may take long to load. */
  parts: (selection: Selection) => [TablePart, (TablePart | ViewPart)?];
  selection: Selection;
}

/** The tool a call came from, which the framework keeps on the context. */
export function sourceTool({ extra }: Context): Pick<TableSource, 'sourceTool'> {
  return typeof extra?.toolName === 'string' ? { sourceTool: extra.toolName } : {};
}

/** Which of `names` a table or view on the canvas has. */
async function takenNames(
  canvas: CanvasInstance,
  names: readonly string[],
  signal: AbortSignal,
): Promise<string[]> {
  const taken: string[] = [];
  for (const name of names) {
    try {
      await canvas.query(`SELECT 1 FROM ${name} LIMIT 0`, { signal });
      taken.push(name);
    } catch (error) {
      if (reasonOf(error) !== 'missing_table') throw error;
    }
  }
  return taken;
}

/**
 * The parts under names that are free or already this stage's own. A name held by anything else gives way to
 * one with a hash of the source, so no stage overwrites another's data.
 */
async function claimNames(
  { origin, selection, parts }: Stage,
  identity: string,
  canvas: CanvasInstance,
  ctx: Context,
  signal: AbortSignal,
): Promise<{ claimed: (TablePart | ViewPart)[]; replaced: string[] }> {
  for (let attempt = 0; ; attempt++) {
    const claimed = parts(attempt === 0 ? selection : { ...selection, origin, attempt }).filter(
      (part) => part !== undefined,
    );
    const names = claimed.map(({ name }) => name);
    const taken = await takenNames(canvas, names, signal);
    const records = await tableRecords(canvas.canvasId, taken, ctx);
    if (taken.every((name) => records.get(name)?.identity === identity)) {
      return { claimed, replaced: taken };
    }
  }
}

function recordsOf(
  parts: readonly (TablePart | ViewPart)[],
  identity: string,
): Map<string, TableRecord> {
  const hasView = parts.some((part) => 'select' in part);
  return new Map(
    parts.map((part) => {
      const partner = hasView && parts.find(({ name }) => name !== part.name)?.name;
      const kind = 'select' in part ? 'view' : 'table';
      return [part.name, { ...part.source, identity, kind, ...(partner && { partner }) }];
    }),
  );
}

/**
 * Loads a stage and adds its tables to `target`. A table is replaced in one transaction, so readers see the old
 * one until the new one is whole, and a load that fails leaves the old one in place. When a later step fails,
 * the tables this stage added are dropped again.
 */
export async function writeStage(stage: Stage, target: StageTarget, ctx: Context): Promise<void> {
  const identity = `${stage.origin} ${selectionDigest(stage.selection) ?? 'whole'}`;
  await writeToCanvas(target.canvasId, ctx, async (canvas, signal) => {
    const { claimed, replaced } = await claimNames(stage, identity, canvas, ctx, signal);
    const staged: StagedTable[] = [];
    try {
      for (const part of claimed) {
        const { name, description } = part;
        const [table] = staged;
        if ('schema' in part) {
          // What follows the first table finishes even when the budget ends, so a replaced pair is never half new.
          const { rowCount } = await canvas.registerTable(name, part.rows, {
            schema: part.schema,
            ...(!table && { signal }),
          });
          staged.push({ name, kind: 'table', rows: rowCount, description });
        } else {
          // A view reads its table by name and binds on every query, so the one already there fits the new table.
          if (!replaced.includes(name)) await canvas.registerView(name, part.select);
          const rows = (table?.rows ?? 0) * part.rowsPerTableRow;
          staged.push({ name, kind: 'view', rows, description });
        }
      }
      await saveTableRecords(target.canvasId, recordsOf(claimed, identity), ctx);
    } catch (error) {
      const added = claimed.filter(({ name }) => !replaced.includes(name));
      await Promise.allSettled(added.map(({ name }) => canvas.drop(name)));
      throw error;
    }
    target.tables.push(...staged);
    target.replaced.push(...replaced);
  });
}
