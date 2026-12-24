/**
 * @fileoverview The downloads behind one matrix of `ncbigeo_get_expression`: its rows, the column totals, and the submitter's column definitions, and the load of what was read into SQL.
 * @module mcp-server/tools/matrix-file
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { optionalPart, reasonOf } from '@/services/ncbi/call-budget.js';
import type {
  ColumnDefinitions,
  Gap,
  MatrixRef,
  MatrixRows,
  Sample,
  StageTarget,
} from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';
import type { MatrixOutput } from './expression-output.js';
import { annotationOf, type RowPlan } from './gene-rows.js';

/** What to take from a matrix file. */
export interface FileRequest {
  /** Every row, for a load without genes or features. Such a load returns no rows. */
  isWhole: boolean;
  /** Whether the samples need their column totals, which only NCBI's counts have. */
  needsTotals: boolean;
  /** NCBI's raw counts, which the column totals come from. */
  rawCounts?: MatrixRef | undefined;
  /** The canvas to load the rows into. */
  target?: StageTarget | undefined;
}

export type MatrixReading =
  | {
      /** Raw count of each sample over every gene. */
      columnTotals?: ReadonlyMap<string, number>;
      /** Absent when no row was looked for, or the file only went into SQL. */
      read?: MatrixRows;
    }
  | (Pick<MatrixOutput, 'status' | 'statusReason'> & { failure?: unknown });

/** Failures that are facts about a file, and stay as they are however often it is read. */
const UNREADABLE: ReadonlyMap<string, MatrixOutput['status']> = new Map([
  ['read_limit_exceeded', 'too_large'],
  ['matrix_not_numeric', 'not_numeric'],
]);

/** Why a file over a read limit has no values here, and how to get them. */
export const tooLargeReason = ({ message }: Error) => `${message} Its url downloads it.`;

/** The definitions of the first sample stand for its platform. A gap when its record cannot be read. */
export async function readDefinitions(
  [first]: readonly Sample[],
  gaps: Gap[],
  ctx: Context,
): Promise<ColumnDefinitions | undefined> {
  if (!first) return;
  const part = `column definitions of ${first.gsm}`;
  return await optionalPart(part, gaps, ctx, async (partCtx) => {
    try {
      return await getServices().records.columnDefinitions(first.gsm, partCtx);
    } catch (error) {
      // GEO can withhold or remove a sample that its study still lists.
      if (!(error instanceof Error && reasonOf(error)?.startsWith('accession_'))) throw error;
      gaps.push({ part, reason: error.message });
      return;
    }
  });
}

/**
 * Reads the planned rows and loads them for SQL, or loads the whole file. A file over a read limit is `too_large`,
 * one of text `not_numeric`, and one that NCBI does not deliver `failed`, with a gap.
 *
 * One download serves rows, statistics, totals, and SQL: the matrix service keeps the rows it has read. A whole load
 * streams instead, so NCBI's raw counts loaded whole are read twice, their totals first.
 */
export async function readMatrixFile(
  ref: MatrixRef,
  samples: Sample[],
  plan: RowPlan,
  request: FileRequest,
  gaps: Gap[],
  ctx: Context,
): Promise<MatrixReading> {
  const { isWhole } = request;
  if (!isWhole && plan.rowIds.size === 0) return {};

  let failure: unknown;
  const part = ref.platform ? `matrix of ${ref.platform}` : `NCBI counts: ${ref.valueType}`;
  const reading = await optionalPart(part, gaps, ctx, async (partCtx): Promise<MatrixReading> => {
    try {
      const needsTotals = request.needsTotals && ref.source === 'ncbi_counts';
      const hasOwnTotals = ref.valueType === 'raw_count' && !isWhole;
      const [read, rawTotals] = await Promise.all([
        isWhole ? undefined : getServices().matrices.extract(ref, plan.rowIds, partCtx),
        needsTotals && !hasOwnTotals ? readTotals(request.rawCounts, gaps, partCtx) : undefined,
      ]);
      const columnTotals = needsTotals && read && hasOwnTotals ? totalsOf(ref, read) : rawTotals;
      if (request.target) {
        await stageMatrix(ref, samples, plan, { read, columnTotals }, request.target, partCtx);
      }
      return { ...(read && { read }), ...(columnTotals && { columnTotals }) };
    } catch (error) {
      const status = UNREADABLE.get(reasonOf(error) ?? '');
      if (status && error instanceof Error) {
        const statusReason = status === 'too_large' ? tooLargeReason(error) : error.message;
        return { status, statusReason };
      }
      failure = error;
      throw error;
    }
  });
  if (reading) return reading;
  const statusReason =
    failure instanceof Error ? failure.message : 'NCBI did not deliver the file.';
  return { status: 'failed', statusReason, failure };
}

/** Loads the rows that were read, or the whole file when none were. Nothing is loaded when no row was found. */
async function stageMatrix(
  ref: MatrixRef,
  samples: Sample[],
  plan: RowPlan,
  {
    read,
    columnTotals,
  }: { read: MatrixRows | undefined; columnTotals: ReadonlyMap<string, number> | undefined },
  target: StageTarget,
  ctx: Context,
): Promise<void> {
  if (read?.rows.size === 0) return;
  const { annotation, rowIds } = plan;
  // A count file does not say how many rows it has: one for each gene of the table that names them.
  const rowCount = ref.rowCount ?? (annotation.size > 0 ? annotation.size : undefined);
  await getServices().staging.matrix(
    { ...ref, ...(rowCount !== undefined && { rowCount }) },
    {
      samples,
      // The same IDs as were read, for the same rows to come from memory.
      ...(read && { featureIds: rowIds }),
      ...(columnTotals && {
        totals: samples.map(({ gsm }) => columnTotals.get(gsm) ?? Number.NaN),
      }),
    },
    read ? annotationOf(plan.settle(read.rows).found) : annotation,
    target,
    ctx,
  );
}

/** Each sample's sum over every row. A sample without one value has none. */
function totalsOf({ sampleIds }: MatrixRef, { totals }: MatrixRows): Map<string, number> {
  const bySample = sampleIds.map((gsm, place) => [gsm, totals[place] ?? Number.NaN] as const);
  return new Map(bySample.filter(([, total]) => !Number.isNaN(total)));
}

async function readTotals(
  rawCounts: MatrixRef | undefined,
  gaps: Gap[],
  ctx: Context,
): Promise<Map<string, number> | undefined> {
  const part = 'column totals';
  if (!rawCounts) {
    gaps.push({ part, reason: "NCBI's raw count file was not found or could not be read." });
    return;
  }
  const read = await optionalPart(part, gaps, ctx, (partCtx) =>
    getServices().matrices.extract(rawCounts, new Set(), partCtx),
  );
  return read && totalsOf(rawCounts, read);
}
