/**
 * @fileoverview Tests for loading an expression matrix into DuckDB, from the file on NCBI's server to rows of SQL.
 * @module tests/services/canvas/matrix-stage.test
 */

import { describe, expect, it } from 'vitest';
import { tableRecords } from '@/services/canvas/table-metadata.js';
import type {
  FeatureAnnotation,
  MatrixRef,
  MatrixSelection,
  Sample,
} from '@/services/ncbi/types.js';
import { useCanvas } from '../../helpers/canvas.js';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText, gz } from '../../helpers/fixtures.js';
import { useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';
import { MATRIX_PATH, matrixRefOf, matrixText, sampleOf } from '../../helpers/staged-data.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();
const canvas = useCanvas();

const GSMS = ['GSM1', 'GSM2', 'GSM3'];
const [one, two, three] = GSMS.map((gsm) => sampleOf(gsm)) as [Sample, Sample, Sample];
const all = [one, two, three];

const annotated = (featureId: string, geneIds: string[], symbols: string[]) =>
  [featureId, { featureId, geneIds, symbols, ensemblIds: [] as string[] }] as const;
const genes = new Map<string, FeatureAnnotation>([
  annotated('p1', ['7157', '55135'], ['TP53', 'WRAP53']),
  annotated('p2', ['672'], []),
]);

const file = () =>
  ncbi.file(
    MATRIX_PATH,
    gz(matrixText(GSMS, ['p1', 1, 2.5, 3], ['p2', null, 'NA', 0], ['p3', 'Inf', -1, 7])),
  );

/** Stages on a new canvas, or on the one `canvasId` names. */
async function stage(
  ref: MatrixRef,
  selection: MatrixSelection,
  {
    ctx = testContext({ toolName: 'ncbigeo_get_expression' }),
    canvasId = undefined as string | undefined,
  } = {},
) {
  const target = await services.staging.open(canvasId, ctx);
  await clock.settle(services.staging.matrix(ref, selection, genes, target, ctx));
  return { ...target, ctx, names: target.tables.map(({ name }) => name) };
}

describe('a whole matrix', () => {
  it('is a wide table with a column per sample, and a view with a row per value', async () => {
    file();
    const staged = await stage(matrixRefOf(GSMS, { rowCount: 3 }), { samples: all });
    expect(staged.tables).toEqual([
      { name: 'gse1_gpl570_wide', kind: 'table', rows: 3, description: expect.any(String) },
      { name: 'gse1_gpl570', kind: 'view', rows: 9, description: expect.any(String) },
    ]);
    expect(staged.replaced).toEqual([]);
    const p1 = { feature_id: 'p1', gene_id: '7157 /// 55135', symbol: 'TP53 /// WRAP53' };
    const p2 = { feature_id: 'p2', gene_id: '672', symbol: null };
    const p3 = { feature_id: 'p3', gene_id: null, symbol: null };
    expect(await canvas.rows(staged, 'SELECT * FROM gse1_gpl570_wide ORDER BY feature_id')).toEqual(
      [
        { ...p1, GSM1: 1, GSM2: 2.5, GSM3: 3 },
        // Neither a missing value nor an infinite one is zero.
        { ...p2, GSM1: null, GSM2: null, GSM3: 0 },
        { ...p3, GSM1: null, GSM2: -1, GSM3: 7 },
      ],
    );
    expect(await canvas.rows(staged, 'SELECT * FROM gse1_gpl570 ORDER BY feature_id, gsm')).toEqual(
      [
        { ...p1, gsm: 'GSM1', value: 1 },
        { ...p1, gsm: 'GSM2', value: 2.5 },
        { ...p1, gsm: 'GSM3', value: 3 },
        { ...p2, gsm: 'GSM1', value: null },
        { ...p2, gsm: 'GSM2', value: null },
        { ...p2, gsm: 'GSM3', value: 0 },
        { ...p3, gsm: 'GSM1', value: null },
        { ...p3, gsm: 'GSM2', value: -1 },
        { ...p3, gsm: 'GSM3', value: 7 },
      ],
    );
  });

  it('puts each value on its sample when the file has another column order than its header', async () => {
    ncbi.file(MATRIX_PATH, gz(matrixText(['GSM3', 'GSM1', 'GSM2'], ['p9', 30, 10, 20])));
    const staged = await stage(matrixRefOf(GSMS), { samples: [three, one, two] });
    expect(await canvas.rows(staged, 'SELECT gsm, value FROM gse1_gpl570 ORDER BY gsm')).toEqual([
      { gsm: 'GSM1', value: 10 },
      { gsm: 'GSM2', value: 20 },
      { gsm: 'GSM3', value: 30 },
    ]);
  });

  it('keeps a record of its source for the view and the table', async () => {
    file();
    const staged = await stage(matrixRefOf(GSMS), { samples: all });
    const records = await tableRecords(staged.canvasId, staged.names, staged.ctx);
    const source = {
      sourceTool: 'ncbigeo_get_expression',
      study: 'GSE1',
      platform: 'GPL570',
      sourceFile: 'GSE1_series_matrix.txt.gz',
      sourceUrl: `https://ftp.ncbi.nlm.nih.gov/geo/${MATRIX_PATH}`,
      sourceDate: '2024-01-02',
      valueType: 'submitter',
      scale: 'unknown',
      identity: expect.any(String),
    };
    const size = { otherChars: 0, texts: expect.arrayContaining([['feature_id', 2]]) };
    expect(records.get('gse1_gpl570_wide')).toEqual({
      ...source,
      kind: 'table',
      partner: 'gse1_gpl570',
      size: { ...size, columnCount: 6, rowCount: 3 },
    });
    expect(records.get('gse1_gpl570')).toEqual({
      ...source,
      kind: 'view',
      partner: 'gse1_gpl570_wide',
      size: { ...size, columnCount: 5, rowCount: 9 },
    });
  });
});

describe("NCBI's counts", () => {
  const PATH = 'rnaseq_counts/GSE164nnn/GSE164073_norm_counts_TPM_GRCh38.p13_NCBI.tsv.gz';
  const ids = ['GSM4996084', 'GSM4996085', 'GSM4996086'];
  const ref: MatrixRef = {
    source: 'ncbi_counts',
    study: 'GSE164073',
    organisms: ['Homo sapiens'],
    valueType: 'tpm',
    url: `https://ftp.ncbi.nlm.nih.gov/geo/${PATH}`,
    sampleIds: ids,
  };

  it('come with a table of totals, whose values follow the order of the samples given', async () => {
    ncbi.file(PATH, gz(fixtureText('matrix/GSE164073_norm_counts_TPM.tsv')));
    const [a, b, c] = ids.map((gsm) => sampleOf(gsm)) as [Sample, Sample, Sample];
    const staged = await stage(ref, { samples: [c, a, b], totals: [300, 100, Number.NaN] });
    expect(staged.tables.map(({ name, kind, rows }) => [name, kind, rows])).toEqual([
      ['gse164073_tpm_wide', 'table', 5],
      ['gse164073_tpm', 'view', 15],
      ['gse164073_totals', 'table', 3],
    ]);
    expect(await canvas.rows(staged, 'SELECT * FROM gse164073_totals ORDER BY gsm')).toEqual([
      { gsm: 'GSM4996084', column_total: 100 },
      { gsm: 'GSM4996085', column_total: null },
      { gsm: 'GSM4996086', column_total: 300 },
    ]);
    const tp53 = "SELECT gsm, value FROM gse164073_tpm WHERE feature_id = '7157' ORDER BY gsm";
    expect(await canvas.rows(staged, tp53)).toEqual([
      { gsm: 'GSM4996084', value: 27.96 },
      { gsm: 'GSM4996085', value: 27.34 },
      { gsm: 'GSM4996086', value: 25.43 },
    ]);
    const records = await tableRecords(staged.canvasId, staged.names, staged.ctx);
    expect(records.get('gse164073_tpm')).toMatchObject({ valueType: 'tpm', scale: 'linear' });
    expect(records.get('gse164073_totals')).toMatchObject({
      study: 'GSE164073',
      valueType: 'raw_count',
      scale: 'linear',
    });
  });

  it('refuses totals that cannot be told apart, one for each sample', async () => {
    const samples = ids.map((gsm) => sampleOf(gsm));
    expect(await outcome(stage(ref, { samples, totals: [1] }))).toMatchObject({
      message: expect.stringContaining('one for each'),
    });
    expect(ncbi.requests()).toEqual([]);
  });
});

describe('a part of a matrix', () => {
  it('holds the selected samples under a name of its own, the same however they are listed', async () => {
    file();
    const ref = matrixRefOf(GSMS);
    const whole = await stage(ref, { samples: all, totals: [1, 2, 3] });
    const on = { ctx: laterCall(whole.ctx), canvasId: whole.canvasId };
    const part = await stage(ref, { samples: [three, one], totals: [3, 1] }, on);
    const same = await stage(ref, { samples: [one, three], totals: [1, 3] }, on);
    const other = await stage(ref, { samples: [one, two], totals: [1, 2] }, on);

    expect(part.names).toEqual([
      expect.stringMatching(/^gse1_gpl570_[0-9a-f]{6}_wide$/),
      expect.stringMatching(/^gse1_gpl570_[0-9a-f]{6}$/),
      expect.stringMatching(/^gse1_totals_[0-9a-f]{6}$/),
    ]);
    expect(same.names).toEqual(part.names);
    expect(same.replaced).toEqual(part.names);
    expect(new Set([...whole.names, ...part.names, ...other.names]).size).toBe(9);
    expect(await canvas.rows(whole, `SELECT * FROM ${part.names[2]} ORDER BY gsm`)).toEqual([
      { gsm: 'GSM1', column_total: 1 },
      { gsm: 'GSM3', column_total: 3 },
    ]);
    const values = await canvas.rows(
      whole,
      `SELECT * EXCLUDE (gene_id, symbol) FROM ${part.names[0]}`,
    );
    expect(values).toContainEqual({ feature_id: 'p1', GSM1: 1, GSM3: 3 });
    expect(await canvas.rows(whole, 'SELECT count(*)::INT AS n FROM gse1_gpl570')).toEqual([
      { n: 9 },
    ]);
    const records = await tableRecords(whole.canvasId, part.names, whole.ctx);
    expect(records.get(part.names[0] ?? '')).toMatchObject({ narrowedBy: '2 of 3 samples' });
  });

  it('holds the selected rows that the file has', async () => {
    file();
    const selection = { samples: all, featureIds: new Set(['p3', 'p1', 'absent']) };
    const staged = await stage(matrixRefOf(GSMS), selection);
    expect(staged.tables.map(({ rows }) => rows)).toEqual([2, 6]);
    const [, view = ''] = staged.names;
    expect(view).toMatch(/^gse1_gpl570_[0-9a-f]{6}$/);
    expect(await canvas.rows(staged, `SELECT DISTINCT feature_id FROM ${view} ORDER BY 1`)).toEqual(
      [{ feature_id: 'p1' }, { feature_id: 'p3' }],
    );
    const records = await tableRecords(staged.canvasId, staged.names, staged.ctx);
    expect(records.get(view)).toMatchObject({ narrowedBy: 'selected features' });
  });

  it('is nothing when all the samples were measured on another platform', async () => {
    const staged = await stage(matrixRefOf(['GSM500']), { samples: all, totals: [1, 2, 3] });
    expect(staged.tables).toEqual([]);
    expect(ncbi.requests()).toEqual([]);
  });

  it('leaves out samples of other platforms and keeps the name of the whole matrix', async () => {
    file();
    const staged = await stage(matrixRefOf(GSMS), { samples: [...all, sampleOf('GSM500')] });
    expect(staged.names).toEqual(['gse1_gpl570_wide', 'gse1_gpl570']);
  });
});

describe('the limits of one load', () => {
  const many = (count: number) => Array.from({ length: count }, (_, index) => `GSM${index + 1}`);
  const samplesOf = (gsms: string[]) => gsms.map((gsm) => sampleOf(gsm));

  it.each([
    ['8,000 samples', 8000, 8001, 2, 16_002],
    ['40 million values', 2000, 2000, 20_001, 40_002_000],
  ])('are %s, checked before anything is read', async (_what, most, tooMany, rowCount, values) => {
    const load = (count: number, rows: number) => {
      const gsms = many(count);
      return outcome(stage(matrixRefOf(gsms, { rowCount: rows }), { samples: samplesOf(gsms) }));
    };
    expect(await load(tooMany, rowCount)).toMatchObject({
      data: { reason: 'stage_too_large', samples: tooMany, values },
      message: expect.stringContaining(MATRIX_PATH),
    });
    expect(ncbi.requests()).toEqual([]);
    // At the limit the file is asked for, and is not there.
    ncbi.missing(MATRIX_PATH);
    expect(await load(most, tooMany === most ? rowCount - 1 : rowCount)).toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('counts only the selected samples and rows', async () => {
    file();
    const huge = matrixRefOf(GSMS, { rowCount: 50_000_000 });
    expect(await outcome(stage(huge, { samples: [one] }))).toMatchObject({
      data: { reason: 'stage_too_large', samples: 1, values: 50_000_000 },
    });
    const few = await stage(huge, { samples: all, featureIds: new Set(['p1']) });
    expect(few.tables[0]?.rows).toBe(1);
  });
});
