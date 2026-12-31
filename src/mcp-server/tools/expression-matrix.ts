/**
 * @fileoverview The matrices of an `ncbigeo_get_expression` result: rows found, statistics over the selected samples, and the page of values.
 * @module mcp-server/tools/expression-matrix
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { describeValues } from '@/services/matrix/stats.js';
import { MATRIX_FILE_LIMITS } from '@/services/ncbi/limits.js';
import type { Gap, MatrixRef, Sample, SampleSheet, StageTarget } from '@/services/ncbi/types.js';
import { readLimitExceeded } from '@/services/ncbi/upstream-errors.js';
import { getServices } from '@/services/services.js';
import type { MatrixOutput } from './expression-output.js';
import {
  type FoundRow,
  type GeneLookups,
  organismName,
  planRows,
  type RowQuery,
  type Unresolved,
} from './gene-rows.js';
import {
  type MatrixReading,
  readDefinitions,
  readMatrixFile,
  tooLargeReason,
} from './matrix-file.js';
import type { AttributeValue, SampleGroup } from './sample-groups.js';
import type { StemLoopMatch } from './stem-loops.js';

/** Matrices read side by side, so that one call does not fill the line for large files. */
const MATRICES_AT_ONCE = 2;

/** What a call asks of every matrix. */
export interface MatrixRequest {
  groups: readonly SampleGroup[] | undefined;
  includeValues: boolean;
  limit: number;
  lookups: GeneLookups;
  offset: number;
  query: RowQuery;
  /** NCBI's raw counts, for the column totals. */
  rawCounts: MatrixRef | undefined;
  sampleLimit: number;
  sampleOffset: number;
  /** Its `attributes` are those to return, which can be fewer than the samples have. */
  sheet: SampleSheet;
  /** The canvas to load the matrices into. */
  target: StageTarget | undefined;
}

export interface MatrixAnswer {
  /** Why the matrix was not read. */
  failure?: unknown;
  /** The first rows of a matrix whose rows can be asked for by ID. */
  firstRowIds?: readonly string[];
  matrix: MatrixOutput;
  /** Genes with more than one row, by symbol, and how many. */
  repeated: ReadonlyMap<string, number>;
  /** Every row found, those of other pages included. */
  rows: FoundRow[];
  stemLoops: StemLoopMatch[];
  unresolved: Unresolved[];
}

/** Whether any row was asked for. Without one, a load for SQL takes the whole matrix. */
const asksForRows = ({ genes, features }: RowQuery) => genes.length + features.length > 0;

/**
 * Reads every matrix for the samples assigned to it. One that fails says so and leaves the others as they are.
 * When all fail, the first failure is thrown.
 */
export async function readMatrices(
  assigned: ReadonlyMap<MatrixRef, Sample[]>,
  request: MatrixRequest,
  gaps: Gap[],
  ctx: Context,
): Promise<MatrixAnswer[]> {
  const answers: MatrixAnswer[] = [];
  const queue = [...assigned].entries();
  await Promise.all(
    Array.from({ length: MATRICES_AT_ONCE }, async () => {
      for (const [place, [ref, samples]] of queue) {
        answers[place] = await readMatrix(ref, samples, request, gaps, ctx);
      }
    }),
  );
  const [first] = answers;
  if (first?.failure && answers.every(({ failure }) => failure)) throw first.failure;
  return answers;
}

/** Row IDs that no matrix has, once for each matrix that was read. */
export function unknownFeatures(
  features: readonly string[],
  answers: readonly MatrixAnswer[],
): Unresolved[] {
  const known = new Set(answers.flatMap(({ rows }) => rows.map(({ featureId }) => featureId)));
  const unknown = features.filter((input) => !known.has(input) && !known.has(input.trim()));
  return answers
    .filter(({ matrix }) => matrix.status === 'read')
    .flatMap(({ matrix: { platform } }) =>
      unknown.map((input) => ({
        input,
        ...(platform && { platform }),
        reason: 'unknown_feature' as const,
      })),
    );
}

/** What `unresolved` says when only a row ID can find the row. */
const NEEDS_ROW_ID: ReadonlySet<string> = new Set<Unresolved['reason']>([
  'unknown_feature',
  'platform_not_annotated',
]);

/** The matrix with some of its row IDs, when an input it has no row for has to be given as one. */
export function withRowIds(
  { matrix, firstRowIds = [] }: MatrixAnswer,
  unresolved: readonly Unresolved[],
): MatrixOutput {
  const isNeeded = unresolved.some(
    ({ platform, reason }) => platform === matrix.platform && NEEDS_ROW_ID.has(reason),
  );
  return isNeeded && firstRowIds.length > 0
    ? { ...matrix, featureIdExamples: [...firstRowIds] }
    : matrix;
}

/** What is known of a matrix and its selected samples before it is read: its `status` is `not_read`. */
export function describeMatrix(
  ref: MatrixRef,
  samples: readonly Sample[],
  sheet: SampleSheet,
): MatrixOutput {
  const inFile = new Set(ref.sampleIds);
  return {
    source: ref.source,
    ...(ref.platform && { platform: ref.platform }),
    organisms: ref.organisms.map(organismName),
    valueType: ref.valueType,
    scale: ref.source === 'ncbi_counts' ? 'linear' : 'unknown',
    status: 'not_read',
    twoChannel: sheet.samples.some(({ gsm, channels }) => inFile.has(gsm) && channels.length > 1),
    url: ref.url,
    ...(ref.fileDate && { fileDate: ref.fileDate }),
    ...(ref.compressedBytes !== undefined && { sizeBytes: ref.compressedBytes }),
    annotation: [],
    commonAttributes: commonAttributes(sheet, samples),
    samplesSelected: samples.length,
    samplesWithoutValues: samples.map(({ gsm }) => gsm).filter((gsm) => !inFile.has(gsm)),
    features: [],
  };
}

function commonAttributes(
  { attributes }: SampleSheet,
  samples: readonly Sample[],
): AttributeValue[] {
  return attributes.flatMap(({ key }) => {
    const value = samples[0]?.attributes[key];
    const isCommon =
      value !== undefined && samples.every((sample) => sample.attributes[key] === value);
    return isCommon ? [{ key, value }] : [];
  });
}

async function readMatrix(
  ref: MatrixRef,
  samples: Sample[],
  request: MatrixRequest,
  gaps: Gap[],
  ctx: Context,
): Promise<MatrixAnswer> {
  const { query, lookups, sheet, includeValues, rawCounts, target } = request;
  const described = describeMatrix(ref, samples, sheet);
  const unread = (
    { failure, ...status }: Extract<MatrixReading, { status: unknown }>,
    unresolved: Unresolved[],
  ): MatrixAnswer => ({
    matrix: { ...described, ...status },
    rows: [],
    repeated: new Map(),
    stemLoops: [],
    unresolved,
    failure,
  });

  const { compressedBytes = 0 } = ref;
  const { storedBytes } = MATRIX_FILE_LIMITS;
  if (compressedBytes > storedBytes) {
    const statusReason = tooLargeReason(readLimitExceeded(storedBytes, compressedBytes));
    return unread({ status: 'too_large', statusReason }, []);
  }

  const file = {
    isWhole: !asksForRows(query),
    needsTotals: includeValues || target !== undefined,
    rawCounts,
    target,
  };
  const [columnDefinitions, { plan, reading }] = await Promise.all([
    ref.source === 'series_matrix' ? readDefinitions(samples, gaps, ctx) : undefined,
    planRows(ref, query, lookups, gaps, ctx).then(async (plan) => ({
      plan,
      reading: await readMatrixFile(ref, samples, plan, file, gaps, ctx),
    })),
  ]);
  if ('status' in reading) return unread(reading, plan.unresolvedNames);

  const { found, ...settled } = plan.settle(reading.read?.rows ?? new Map());
  const matrix: MatrixOutput = {
    ...described,
    ...(file.isWhole || reading.read
      ? { status: 'read' }
      : { statusReason: 'No row was found to look for, so its values were not read.' }),
    ...(columnDefinitions && { columnDefinitions }),
    ...(ref.source === 'series_matrix' && {
      dataProcessing: getServices().sheets.processing(samples),
    }),
    ...(reading.read?.range && { range: reading.read.range }),
    annotation: plan.sources,
    ...describeRows(ref, samples, found, reading, request),
  };
  // A count file has a row for each gene of NCBI's table, in the order of the table.
  const firstRowIds = ref.firstRowIds ?? [...plan.annotation.keys()].slice(0, 3);
  return { matrix, firstRowIds, rows: found, ...settled };
}

/** The found rows with their statistics, and the samples and groups these are about. */
function describeRows(
  ref: MatrixRef,
  samples: readonly Sample[],
  found: readonly FoundRow[],
  { read, columnTotals }: Exclude<MatrixReading, { status: unknown }>,
  request: MatrixRequest,
) {
  const { query, sheet, includeValues, offset, limit, sampleOffset, sampleLimit } = request;
  const places = new Map(ref.sampleIds.map((gsm, place) => [gsm, place]));
  const valuesOf = (featureId: string, of: readonly Sample[]) => {
    const row = read?.rows.get(featureId) ?? [];
    return of.map(({ gsm }) => row[places.get(gsm) ?? -1] ?? null);
  };
  const hasValues = ({ gsm }: Sample) => {
    const place = places.get(gsm);
    // The total of an empty column is not a number.
    return place !== undefined && !Number.isNaN(read?.totals[place]);
  };

  const groups = request.groups
    ?.map((group) => ({ ...group, members: samples.filter(({ gsm }) => group.gsms.has(gsm)) }))
    .filter(({ members }) => members.length > 0);
  const groupOf = new Map(groups?.flatMap(({ id, gsms }) => [...gsms].map((gsm) => [gsm, id])));
  const page = found.slice(offset, offset + limit);
  const valueless = samples.filter((sample) => !hasValues(sample));
  // The file decides which come first, not the rows asked for, so pages of samples never overlap.
  const shown =
    includeValues && page.length > 0
      ? [...samples.filter(hasValues), ...valueless].slice(sampleOffset, sampleOffset + sampleLimit)
      : undefined;
  const common = new Set(commonAttributes(sheet, samples).map(({ key }) => key));

  return {
    samplesWithoutValues: valueless.map(({ gsm }) => gsm),
    ...(shown && {
      samples: shown.map(({ gsm, title, attributes }) => {
        const group = groupOf.get(gsm);
        const columnTotal = columnTotals?.get(gsm);
        return {
          gsm,
          title,
          attributes: sheet.attributes.flatMap(({ key }) => {
            const value = attributes[key];
            return value === undefined || common.has(key) ? [] : [{ key, value }];
          }),
          ...(group && { group }),
          ...(columnTotal !== undefined && { columnTotal }),
        };
      }),
    }),
    ...(groups && {
      groups: groups.map(({ id, name, by, members }) => ({
        id,
        name,
        ...(by && { by }),
        sampleCount: members.length,
      })),
      ungrouped: samples.map(({ gsm }) => gsm).filter((gsm) => !groupOf.has(gsm)),
    }),
    features: page.map(({ allRegions: _, ...row }) => ({
      ...row,
      ...(shown && { values: valuesOf(row.featureId, shown) }),
      summary: describeValues(valuesOf(row.featureId, samples)),
      ...(groups && {
        groups: groups.map(({ id, members }) => ({
          id,
          ...describeValues(valuesOf(row.featureId, members)),
        })),
      }),
    })),
    ...(asksForRows(query) && { totalFeatures: found.length }),
  } satisfies Partial<MatrixOutput>;
}
