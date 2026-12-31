/**
 * @fileoverview An expression matrix as a wide DuckDB table with a long view over it, and the samples' count totals as a table beside it.
 * @module services/canvas/matrix-stage
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { type McpError, validationError } from '@cyanheads/mcp-ts-core/errors';
import { checkBudget } from '@/services/ncbi/call-budget.js';
import { MAX_STAGED_SAMPLES, MAX_STAGED_VALUES } from '@/services/ncbi/limits.js';
import type { FeatureAnnotation, MatrixRef, MatrixSelection } from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';
import { matrixTables, selectionHash, totalsTable } from './sql-names.js';
import { sqlValue } from './sql-value.js';
import { emptyRow, type Row, type Stage, schemaOf, sourceTool } from './stage-writer.js';
import type { TableSource } from './table-metadata.js';

/** Joins the genes or microRNAs of a feature that has several, as NCBI writes genes. */
const GENE_SEPARATOR = ' /// ';

const GENE_COLUMNS = ['feature_id', 'gene_id', 'symbol'];
const SITE_COLUMNS = ['chromosome', 'position', 'genome_build', 'gene_regions', 'island'];

/** Include the microRNA and site columns only when present in the annotation. */
function featureColumns(annotation: ReadonlyMap<string, FeatureAnnotation>): string[] {
  const hasMicroRnas = annotation.values().some(({ microRNAs }) => microRNAs);
  const hasSites = annotation.values().some(({ site }) => site);
  return [
    ...GENE_COLUMNS,
    ...(hasMicroRnas ? ['microrna'] : []),
    ...(hasSites ? SITE_COLUMNS : []),
  ];
}

const VALUE_NAMES = {
  tpm: 'TPM computed by NCBI',
  fpkm: 'FPKM computed by NCBI',
  raw_count: 'raw counts computed by NCBI',
  submitter: 'values as the submitter deposited them',
} as const satisfies Record<MatrixRef['valueType'], string>;

/** One row per value of the wide table, nulls kept. */
function longView(wide: string, features: readonly string[]): string {
  const keys = features.join(', ');
  return `SELECT ${keys}, gsm, value FROM ${wide} UNPIVOT INCLUDE NULLS (value FOR gsm IN (COLUMNS(* EXCLUDE (${keys}))))`;
}

/** The declared `stage_too_large`. `values` is absent when the count passed the limit before the file ended. */
function stageTooLarge(ref: MatrixRef, samples: number, values?: number): McpError {
  const count = (n: number) => n.toLocaleString('en-US');
  const size = values === undefined ? `more than ${count(MAX_STAGED_VALUES)}` : count(values);
  return validationError(
    `This load is ${size} values for ${count(samples)} samples. One load holds at most ${count(MAX_STAGED_VALUES)} values and ${count(MAX_STAGED_SAMPLES)} samples. The whole file is at ${ref.url}`,
    { reason: 'stage_too_large', samples, ...(values !== undefined && { values }) },
  );
}

interface SampleColumn {
  gsm: string;
  /** Its place in the matrix's rows. */
  position: number;
}

/** The selected samples this matrix has, in the matrix's order. */
function sampleColumns(ref: MatrixRef, { samples }: MatrixSelection): SampleColumn[] {
  const selected = new Set(samples.map(({ gsm }) => gsm));
  return ref.sampleIds.flatMap((gsm, position) => (selected.has(gsm) ? [{ gsm, position }] : []));
}

/** Selected features come through `extract`, which keeps the rows it has read for the call's other parts. */
async function* matrixRows(
  ref: MatrixRef,
  featureIds: ReadonlySet<string> | undefined,
  ctx: Context,
): AsyncGenerator<{ featureId: string; values: (number | null)[] }> {
  const { matrices } = getServices();
  if (!featureIds) return yield* matrices.rows(ref, ctx);
  const { rows } = await matrices.extract(ref, featureIds, ctx);
  for (const [featureId, values] of rows) yield { featureId, values };
}

async function* wideRows(
  ref: MatrixRef,
  columns: readonly SampleColumn[],
  featureIds: ReadonlySet<string> | undefined,
  {
    annotation,
    hasMicroRnas,
    hasSites,
  }: {
    annotation: ReadonlyMap<string, FeatureAnnotation>;
    hasMicroRnas: boolean;
    hasSites: boolean;
  },
  ctx: Context,
): AsyncGenerator<Row> {
  let valueCount = 0;
  for await (const { featureId, values } of matrixRows(ref, featureIds, ctx)) {
    checkBudget(ctx);
    // Where the header states no row count, this is the first place the size shows.
    valueCount += columns.length;
    if (valueCount > MAX_STAGED_VALUES) throw stageTooLarge(ref, columns.length);
    const row = emptyRow();
    const genes = annotation.get(featureId);
    row.feature_id = featureId;
    row.gene_id = genes?.geneIds.join(GENE_SEPARATOR) || null;
    row.symbol = genes?.symbols.join(GENE_SEPARATOR) || null;
    if (hasMicroRnas) row.microrna = genes?.microRNAs?.join(GENE_SEPARATOR) || null;
    if (hasSites) {
      const site = genes?.site;
      row.chromosome = site?.chromosome ?? null;
      row.position = site?.position ?? null;
      row.genome_build = site?.genomeBuild ?? null;
      row.gene_regions = site?.geneRegions?.join(GENE_SEPARATOR) ?? null;
      row.island = site?.island ?? null;
    }
    for (const { gsm, position } of columns) row[gsm] = sqlValue(values[position], 'number');
    yield row;
  }
}

/**
 * The matrix of the selected samples and features. `undefined` when none of the samples is in this matrix, as
 * when they all belong to the study's other platforms. Fails `stage_too_large` before a row is read, from the
 * row count in the matrix's header, or while reading when the header has none.
 */
export function matrixStage(
  ref: MatrixRef,
  selection: MatrixSelection,
  annotation: ReadonlyMap<string, FeatureAnnotation>,
  ctx: Context,
): Stage | undefined {
  const { featureIds } = selection;
  const columns = sampleColumns(ref, selection);
  if (columns.length === 0) return;

  const rowCount = Math.min(ref.rowCount ?? Infinity, featureIds?.size ?? Infinity);
  const values = rowCount === Infinity ? undefined : rowCount * columns.length;
  if (columns.length > MAX_STAGED_SAMPLES || (values ?? 0) > MAX_STAGED_VALUES) {
    throw stageTooLarge(ref, columns.length, values);
  }

  const gsms = columns.map(({ gsm }) => gsm);
  const hasAllSamples = gsms.length === ref.sampleIds.length;
  const narrowedBy = [
    ...(hasAllSamples ? [] : [`${gsms.length} of ${ref.sampleIds.length} samples`]),
    ...(featureIds ? ['selected features'] : []),
  ].join(', ');
  const source: TableSource = {
    ...sourceTool(ctx),
    study: ref.study,
    ...(ref.platform && { platform: ref.platform }),
    sourceFile: decodeURIComponent(new URL(ref.url).pathname.split('/').at(-1) ?? ''),
    sourceUrl: ref.url,
    ...(ref.fileDate && { sourceDate: ref.fileDate }),
    valueType: ref.valueType,
    scale: ref.source === 'ncbi_counts' ? 'linear' : 'unknown',
    ...(narrowedBy && { narrowedBy }),
  };
  const features = featureColumns(annotation);
  const hasMicroRnas = features.includes('microrna');
  const hasSites = features.includes('chromosome');
  const severalGenes = `A feature with several genes${hasMicroRnas ? ' or microRNAs' : ''} has them joined with "${GENE_SEPARATOR}".${hasSites ? ' The gene_regions column lists all regions of the probe with the same separator.' : ''}`;

  return {
    origin: `matrix ${ref.url}`,
    selection: {
      samples: hasAllSamples ? undefined : gsms,
      features: featureIds,
      systematicIds: featureIds?.systematicIds,
    },
    parts: (named) => {
      const { wide, view } = matrixTables(ref, selectionHash(named));
      return [
        {
          name: wide,
          description: `One row per feature, one column per sample: ${VALUE_NAMES[ref.valueType]}. ${severalGenes}`,
          schema: [
            ...features.map((name) => ({
              name,
              type: name === 'position' ? ('DOUBLE' as const) : ('VARCHAR' as const),
            })),
            ...schemaOf('DOUBLE', gsms),
          ],
          rows: wideRows(ref, columns, featureIds, { annotation, hasMicroRnas, hasSites }, ctx),
          source,
        },
        {
          name: view,
          description: `One row per feature and sample, over ${wide}: ${VALUE_NAMES[ref.valueType]}. ${severalGenes}`,
          select: longView(wide, features),
          columnCount: features.length + 2,
          rowsPerTableRow: columns.length,
          source,
        },
      ];
    },
  };
}

/**
 * Each selected sample's raw count over every gene. A table of its own, so staging the samples again cannot
 * remove it. `undefined` when the selection carries no totals, which follow its `samples`.
 */
export function totalsStage(
  ref: MatrixRef,
  selection: MatrixSelection,
  ctx: Context,
): Stage | undefined {
  const { samples, totals } = selection;
  if (!totals) return;
  if (totals.length !== samples.length) {
    throw new Error('The totals of a matrix selection must follow its samples, one for each.');
  }
  const totalOf = new Map(samples.map(({ gsm }, index) => [gsm, totals[index]]));
  const gsms = sampleColumns(ref, selection).map(({ gsm }) => gsm);
  const hasAllSamples = gsms.length === ref.sampleIds.length;
  return {
    origin: `totals ${ref.study}`,
    selection: { samples: hasAllSamples ? undefined : gsms },
    parts: (named) => [
      {
        name: totalsTable(ref.study, selectionHash(named)),
        description: 'One row per sample: column_total is its raw count summed over every gene.',
        schema: [...schemaOf('VARCHAR', ['gsm']), ...schemaOf('DOUBLE', ['column_total'])],
        rows: gsms.map((gsm) => {
          const row = emptyRow();
          row.gsm = gsm;
          row.column_total = sqlValue(totalOf.get(gsm), 'number');
          return row;
        }),
        source: {
          ...sourceTool(ctx),
          study: ref.study,
          valueType: 'raw_count',
          scale: 'linear',
          ...(!hasAllSamples && {
            narrowedBy: `${gsms.length} of ${ref.sampleIds.length} samples`,
          }),
        },
      },
    ],
  };
}
