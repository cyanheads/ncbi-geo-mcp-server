/**
 * @fileoverview Tests for `ncbigeo_get_expression`: rows and statistics by hand, why a gene has no row, groups, several matrices, NCBI's counts, SQL tables, and matrices that cannot be read.
 * @module tests/tools/definitions/get-expression.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getExpressionTool } from '@/mcp-server/tools/definitions/get-expression.tool.js';
import { useCanvas } from '../../helpers/canvas.js';
import { testContext } from '../../helpers/context.js';
import {
  type ArrayStudySpec,
  annotationPath,
  ERBB2,
  type GeneSpec,
  genePath,
  HUMAN_TABLE_PATH,
  matrixPath,
  matrixWithValues,
  serveAnnotation,
  serveArrays,
  serveCounts,
  serveGeneIds,
  serveGeneNames,
  serveNoAnnotation,
  serveSubmitterTable,
  TP53,
  type ValueRow,
} from '../../helpers/expression-data.js';
import { START, useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText, gz } from '../../helpers/fixtures.js';
import {
  countPath,
  found,
  serveStudy,
  summaries,
  summary,
  supplFolder,
} from '../../helpers/geo-answers.js';
import { matrixFolder, type SampleSpec } from '../../helpers/geo-records.js';
import { toHtml } from '../../helpers/markdown.js';
import { stalled, status, unreadable, useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';
import { callTool, expectFailure, type ToolCallOptions } from '../../helpers/tool-calls.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();

type Input = Parameters<typeof callTool<typeof getExpressionTool>>[1];
const getExpression = (input: Input, options?: ToolCallOptions) =>
  clock.settle(callTool(getExpressionTool, input, options));

const RETRY = 'Repeat the same call in a minute.';

const four: SampleSpec[] = [
  { gsm: 'GSM901', title: 'Liver, drug', characteristics: ['treatment: drug', 'sex: F'] },
  { gsm: 'GSM902', title: 'Liver, vehicle', characteristics: ['treatment: vehicle', 'sex: F'] },
  { gsm: 'GSM903', title: 'Liver, drug', characteristics: ['treatment: drug', 'sex: M'] },
  { gsm: 'GSM904', title: 'Liver, untreated', characteristics: ['treatment: none'] },
];

/** Two probes of TP53, the first without a value in GSM904, one of ERBB2, and one that measures no gene. */
const rows: ValueRow[] = [
  ['p1', 1, 2, 3, null],
  ['p2', 10, 20, 60, 5],
  ['p3', -1.5, 0, 0.25, 7],
  ['p4', 9, 9, 9, 9],
];

/** GSE900, made up: four samples on GPL1, annotated by NCBI. */
function serveFour(study: Partial<ArrayStudySpec> = {}): void {
  serveArrays(ncbi, { gse: 'GSE900', samples: four, values: { GPL1: rows }, ...study });
  serveAnnotation(ncbi, 'GPL1', [
    ['p1', '7157', 'TP53'],
    ['p2', '7157', 'TP53'],
    ['p3', '2064', 'ERBB2'],
    ['p4', '', ''],
  ]);
  serveGeneNames(ncbi, ['TP53'], [TP53]);
}

/** GSE1297, cut to three samples and seven probes, with the values and annotation GEO has. */
function serveAlzheimer(): void {
  ncbi.directory(matrixFolder('GSE1297'), [{ name: 'GSE1297_series_matrix.txt.gz' }]);
  ncbi.file(matrixPath('GSE1297'), gz(fixtureText('matrix/GSE1297_series_matrix.txt')));
  ncbi.missing(countPath('GSE1297'));
  ncbi.eutils('esummary', {}, summaries([summary('GSE1297', { geo2r: 'yes' }), summary('GPL96')]));
  ncbi.file(annotationPath('GPL96'), gz(fixtureText('platforms/GPL96.annot.txt')));
  ncbi.viewer({ acc: 'GSM21203', view: 'quick' }, fixtureText('viewer/GSM21203.quick.txt'));
}

const sequenced: SampleSpec[] = [
  { gsm: 'GSM951', platform: 'GPL9', characteristics: ['infection: mock'] },
  { gsm: 'GSM952', platform: 'GPL9', characteristics: ['infection: virus'] },
];
const SEQUENCED = ['GSM951', 'GSM952'];
const COUNTS = {
  norm_counts_TPM: [
    ['2064', 3, 4],
    ['7157', 12.5, 0],
  ],
  norm_counts_FPKM: [['7157', 9, 1]],
  raw_counts: [
    ['2064', 30, 45],
    ['3576', 5, 5],
    ['7157', 100, 0],
  ],
} satisfies Parameters<typeof serveCounts>[3];

/** GSE905, made up: two sequenced samples with NCBI's counts and an empty Series Matrix. */
function serveSequenced(
  kinds: Parameters<typeof serveCounts>[3] = COUNTS,
  study: Partial<ArrayStudySpec> = {},
): void {
  serveArrays(ncbi, { gse: 'GSE905', samples: sequenced, values: {}, ...study });
  serveCounts(ncbi, 'GSE905', SEQUENCED, kinds);
  ncbi.file(HUMAN_TABLE_PATH, gz(fixtureText('genes/human-gene-table.tsv')));
  serveGeneNames(ncbi, ['TP53'], [TP53]);
}

const mouse: GeneSpec = {
  id: '22059',
  symbol: 'Trp53',
  synonyms: ['p53', 'Tp53'],
  taxId: 10090,
  taxname: 'Mus musculus',
};

/** GSE900 on two platforms: GSM901 and GSM902 on GPL1, human, GSM903 and GSM904 on GPL2, mouse. */
function serveTwoPlatforms(): void {
  serveArrays(ncbi, {
    gse: 'GSE900',
    samples: four.map((sample, n) => ({ ...sample, platform: n < 2 ? 'GPL1' : 'GPL2' })),
    values: { GPL1: [['h1', 1, 3]], GPL2: [['m1', 40, 60]] },
    taxa: { GPL2: 'Mus musculus' },
  });
  serveAnnotation(ncbi, 'GPL1', [['h1', '7157', 'TP53']]);
  serveAnnotation(ncbi, 'GPL2', [['m1', '22059', 'Trp53']]);
  serveGeneNames(ncbi, ['TP53'], [TP53]);
  serveGeneNames(ncbi, ['TP53'], [mouse], 'Mus musculus');
}

/** The viewer's page about an accession it cannot show. */
function servePage(name: 'private' | 'deleted' | 'not-found', accession: string): void {
  const page = fixtureText(`viewer/${name}.html`).replace(/G(?:SE|SM)\d+(?=")/g, accession);
  ncbi.viewer({ acc: accession, targ: 'self' }, page);
}

/** A reply that never comes, and a wait until it was asked for and nothing else is left to do. */
function stall() {
  const asked = Promise.withResolvers<void>();
  const reply: typeof stalled = (request) => {
    asked.resolve();
    return stalled(request);
  };
  const untilAsked = async () => {
    await clock.settle(asked.promise);
    await clock.settle(clock.tick(200), 1_000);
  };
  return { reply, untilAsked };
}

type Data = Awaited<ReturnType<typeof getExpression>>['data'];
const featuresOf = ({ matrices }: Data) =>
  matrices.flatMap(({ features }) => features.map(({ featureId }) => featureId));
const valuesOf = ({ matrices }: Data) =>
  matrices.flatMap(({ features }) => features.map(({ values }) => values));
const samplesOf = ({ matrices }: Data) => matrices[0]?.samples?.map(({ gsm }) => gsm);
const reasonsOf = ({ unresolved }: Data) => unresolved.map(({ input, reason }) => [input, reason]);

describe('genes on an array', () => {
  it('have every probe with its values and statistics, as the file has them', async () => {
    serveAlzheimer();
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    const { data } = await getExpression({ study: 'GSE1297', genes: ['TP53'] });
    expect(data).toMatchObject({
      study: 'GSE1297',
      available: true,
      valuesAvailable: ['submitter'],
      unresolved: [],
      gaps: [],
      geo2rUrl: 'https://www.ncbi.nlm.nih.gov/geo/geo2r/?acc=GSE1297',
      notice: 'TP53 has 2 rows.',
    });
    expect(data).not.toHaveProperty('nextOffset');
    expect(data).not.toHaveProperty('nextSampleOffset');
    expect(data).not.toHaveProperty('staged');
    const [matrix] = data.matrices;
    expect(matrix?.samples?.map(({ gsm, title }) => [gsm, title])).toEqual([
      ['GSM21203', 'Severe 701'],
      ['GSM21204', 'Incipient 715'],
      ['GSM21205', 'Incipient 720'],
    ]);
    expect(matrix?.features).toMatchObject([
      {
        featureId: '201746_at',
        genes: [{ geneId: '7157', symbol: 'TP53' }],
        matched: [{ input: 'TP53', as: 'symbol', via: 'gene_id' }],
        values: [343.9, 231.5, 317.4],
        summary: { n: 3, missing: 0, median: 317.4, min: 231.5, max: 343.9 },
      },
      { featureId: '211300_s_at', values: [22.7, 15, 181.1] },
    ]);
    const { mean, sd } = matrix?.features[0]?.summary ?? {};
    expect(mean).toBeCloseTo(297.6, 9);
    expect(sd).toBeCloseTo(58.7577, 4);
  });

  it('come with what a reader needs to judge the numbers', async () => {
    serveAlzheimer();
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    const { data, text } = await getExpression({ study: 'GSE1297', genes: ['TP53'] });
    const [matrix] = data.matrices;
    const url =
      'https://ftp.ncbi.nlm.nih.gov/geo/series/GSE1nnn/GSE1297/matrix/GSE1297_series_matrix.txt.gz';
    expect(matrix).toMatchObject({
      source: 'series_matrix',
      platform: 'GPL96',
      organisms: ['Homo sapiens'],
      valueType: 'submitter',
      scale: 'unknown',
      status: 'read',
      twoChannel: false,
      // Of all seven probes in the file, not only the two asked for.
      range: { min: 4.9, max: 6608, missing: 0 },
      url,
      fileDate: '2026-10-03',
      annotation: [
        {
          source: 'ncbi',
          date: '2016-08-09',
          url: 'https://ftp.ncbi.nlm.nih.gov/geo/platforms/GPLnnn/GPL96/annot/GPL96.annot.gz',
        },
      ],
      dataProcessing: [],
      commonAttributes: [],
      samplesSelected: 3,
      samplesWithoutValues: [],
      totalFeatures: 2,
    });
    expect(matrix?.columnDefinitions?.gsm).toBe('GSM21203');
    expect(matrix?.columnDefinitions?.columns[1]).toEqual({
      name: 'VALUE',
      definition: "'signal' a measure of the abundance of a transcript",
    });
    expect(text.startsWith(data.dataNotice)).toBe(true);
    for (const line of [
      '### GPL96, submitter values',
      '- Source: series_matrix. Value type: submitter. Scale: unknown. Two channels: false.',
      `[GSE1297_series_matrix.txt.gz](<${url}>), dated 2026-10-03`,
      '- Every value in the file: 4.9 to 6608, with 0 cells missing',
      '- Samples selected: 3. Without values: none. Shown: 3.',
      '- Rows found: 2. Shown: 2.',
      '- Same in every selected sample: none of the attributes returned',
      'Data processing: the submitter gave no notes.',
      '**Column definitions**, from the record of GSM21203',
      '| `201746_at` | TP53 (7157) | TP53, read as symbol, via gene_id |',
      '| `201746_at` | all selected | 3 | 0 |',
      '`mmse` | `Sex` | `pmi` | 201746_at (TP53) | 211300_s_at (TP53) |',
    ]) {
      expect(text).toContain(line);
    }
    expect(text).toMatch(/\| GSM21204 \| Incipient 715 \|.*\| 231\.5 \| 15 \|/);
  });

  it('are found by alias, Gene ID, and Ensembl ID, each once, in the order asked', async () => {
    serveFour();
    serveGeneNames(ncbi, ['her2'], [ERBB2]);
    serveGeneIds(ncbi, ['7157'], [TP53]);
    ncbi.file(HUMAN_TABLE_PATH, gz(fixtureText('genes/human-gene-table.tsv')));
    const { data } = await getExpression({
      study: 'GSE900',
      genes: ['her2', ' 7157 ', '7157', 'ENSG00000141510.18'],
      features: ['p4', 'p3'],
    });
    expect(
      data.matrices[0]?.features.map(({ featureId, matched }) => [featureId, matched]),
    ).toEqual([
      [
        'p3',
        [
          { input: 'her2', as: 'alias', via: 'gene_id' },
          { input: 'p3', as: 'feature_id', via: 'feature_id' },
        ],
      ],
      ['p1', bothWays],
      ['p2', bothWays],
      ['p4', [{ input: 'p4', as: 'feature_id', via: 'feature_id' }]],
    ]);
    expect(data.unresolved).toEqual([]);
  });

  const bothWays = [
    { input: '7157', as: 'gene_id', via: 'gene_id' },
    { input: 'ENSG00000141510.18', as: 'ensembl_id', via: 'gene_id' },
  ];

  it('never have a missing value counted as zero', async () => {
    serveFour();
    const { data, rows: rowsOf } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    const [p1, p2] = data.matrices[0]?.features ?? [];
    expect(p1?.values).toEqual([1, 2, 3, null]);
    expect(p1?.summary).toEqual({ n: 3, missing: 1, mean: 2, median: 2, sd: 1, min: 1, max: 3 });
    expect(p2?.summary).toMatchObject({
      n: 4,
      missing: 0,
      mean: 23.75,
      median: 15,
      min: 5,
      max: 60,
    });
    expect(p2?.summary.sd).toBeCloseTo(24.9583, 4);
    expect(rowsOf('GSM904')[0]).toMatch(/\| _null_ \| 5 \|$/);
  });

  it('leave statistics out for a row without a value, and an SD for a single one', async () => {
    serveFour({
      values: {
        GPL1: [
          ['p1', null, 'NA', null, null],
          ['p2', null, 0, null, null],
        ],
      },
    });
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    const [none, one] = data.matrices[0]?.features ?? [];
    expect(none?.summary).toEqual({ n: 0, missing: 4 });
    expect(one?.summary).toEqual({ n: 1, missing: 3, mean: 0, median: 0, min: 0, max: 0 });
    expect(data.matrices[0]?.range).toEqual({ min: 0, max: 0, missing: 7 });
    expect(data.matrices[0]?.samplesWithoutValues).toEqual(['GSM901', 'GSM903', 'GSM904']);
  });

  it('name attributes once when every selected sample shares them', async () => {
    serveFour();
    const { data, text } = await getExpression({
      study: 'GSE900',
      genes: ['TP53'],
      samples: ['GSM901', 'GSM902'],
    });
    const [matrix] = data.matrices;
    expect(matrix?.commonAttributes).toEqual([{ key: 'sex', value: 'F' }]);
    expect(matrix?.samples?.map(({ attributes }) => attributes)).toEqual([
      [{ key: 'treatment', value: 'drug' }],
      [{ key: 'treatment', value: 'vehicle' }],
    ]);
    expect(text).toContain('  - `sex`: F');
  });

  it("carry the submitter's processing notes, counted over the selected samples", async () => {
    const notes = [['MAS 5.0.', 'Log2.'], ['By hand.'], ['MAS 5.0.', 'Log2.'], []];
    serveFour({ samples: four.map((sample, n) => ({ ...sample, processing: notes[n] ?? [] })) });
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expect(data.matrices[0]?.dataProcessing).toEqual([
      { lines: ['MAS 5.0.', 'Log2.'], sampleCount: 2 },
      { lines: ['By hand.'], sampleCount: 1 },
    ]);
  });
});

describe('an input without a row', () => {
  it('says which of six things is wrong', async () => {
    serveFour();
    serveSubmitterTable(ncbi, 'GPL1', ['GENE_SYMBOL'], [['p1', 'TP53']]);
    const alb: GeneSpec = { id: '213', symbol: 'ALB', ensembl: ['ENSG00000163631'] };
    const nap = (id: string, symbol: string): GeneSpec => ({ id, symbol, synonyms: ['NAP1'] });
    const genes = [TP53, alb, nap('4673', 'NAP1L1'), nap('9476', 'NAPSA')];
    serveGeneNames(ncbi, ['TP53', 'ALB', 'NAP1', 'FOO9'], genes);
    const { data, rows: rowsOf } = await getExpression({
      study: 'GSE900',
      genes: ['TP53', 'ALB', 'NAP1', 'FOO9'],
      features: ['p4', '201746_AT'],
    });
    expect(featuresOf(data)).toEqual(['p1', 'p2', 'p4']);
    expect(data.unresolved).toEqual([
      { input: 'ALB', platform: 'GPL1', reason: 'not_measured' },
      {
        input: 'NAP1',
        platform: 'GPL1',
        reason: 'ambiguous',
        candidates: [
          { geneId: '4673', symbol: 'NAP1L1', taxId: 9606 },
          { geneId: '9476', symbol: 'NAPSA', taxId: 9606 },
        ],
      },
      { input: 'FOO9', platform: 'GPL1', reason: 'unknown_gene' },
      { input: '201746_AT', platform: 'GPL1', reason: 'unknown_feature' },
    ]);
    expect(data.notice).toContain(
      'The matrix of GPL1 has no row for ALB, which is not zero expression.',
    );
    expect(rowsOf('`NAP1`')[0]).toContain('NAP1L1 (4673), taxonomy ID 9606; NAPSA (9476)');
  });

  it('is not said to be unmeasured while a gene table is down', async () => {
    serveFour();
    ncbi.missing('platforms/GPLnnn/GPL1/soft/GPL1_family.soft.gz');
    ncbi.viewer({ acc: 'GPL1', view: 'data' }, status(503));
    serveGeneNames(ncbi, ['TP53', 'ALB'], [TP53, { id: '213', symbol: 'ALB' }]);
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53', 'ALB'] });
    expect(featuresOf(data)).toEqual(['p1', 'p2']);
    expect(reasonsOf(data)).toEqual([['ALB', 'not_checked']]);
    expect(data.gaps.map(({ part }) => part)).toEqual(["the submitter's gene table of GPL1"]);
    expect(data.notice).not.toContain('not zero expression');
  });

  it('on a platform that names no genes says so, and the file is not downloaded for it', async () => {
    serveFour();
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(ncbi, 'GPL1', ['SEQUENCE'], [['p1', 'ACGT']]);
    const byNumber = async () => {
      serveGeneIds(ncbi, ['99'], []);
      return await getExpression({ study: 'GSE900', genes: ['99'] });
    };
    const { data } = await byNumber();
    expect(data).toMatchObject({
      available: true,
      matrices: [
        {
          status: 'not_read',
          statusReason: 'No row was found to look for, so its values were not read.',
          totalFeatures: 0,
          features: [],
        },
      ],
      unresolved: [{ input: '99', platform: 'GPL1', reason: 'unknown_gene' }],
    });
    const named = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expect(reasonsOf(named.data)).toEqual([['TP53', 'platform_not_annotated']]);
    const files = ncbi.requests('static').filter(({ path }) => path === matrixPath('GSE900'));
    // Once for the header, and once more for the gene whose symbol could be a row.
    expect(files).toHaveLength(2);
  });

  it("on an array of designed sequences is looked up in its samples' organism", async () => {
    serveFour({ taxa: { GPL1: 'synthetic construct' } });
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(ncbi, 'GPL1', ['SEQUENCE'], [['p1', 'ACGT']]);
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expect(data.matrices).toMatchObject([{ organisms: ['Homo sapiens'], features: [] }]);
    expect(reasonsOf(data)).toEqual([['TP53', 'platform_not_annotated']]);
  });

  describe('that is a row ID, or a gene to pass as one', () => {
    it('comes with the first row IDs of the matrix, as it writes them', async () => {
      serveAlzheimer();
      const { data, text } = await getExpression({ study: 'GSE1297', features: ['201746'] });
      expect(reasonsOf(data)).toEqual([['201746', 'unknown_feature']]);
      const [matrix] = data.matrices;
      expect(matrix).toMatchObject({ status: 'read', totalFeatures: 0 });
      expect(matrix?.featureIdExamples).toEqual(['1007_s_at', '1053_at', '117_at']);
      expect(text).toContain('- Row IDs are written like: `1007_s_at`, `1053_at`, `117_at`');
    });

    it('comes with them where the platform names no genes', async () => {
      serveFour();
      serveNoAnnotation(ncbi, 'GPL1');
      serveSubmitterTable(ncbi, 'GPL1', ['SEQUENCE'], [['p1', 'ACGT']]);
      const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
      expect(reasonsOf(data)).toEqual([['TP53', 'platform_not_annotated']]);
      expect(data.matrices[0]?.featureIdExamples).toEqual(['p1', 'p2', 'p3']);
    });

    it('comes with none for a gene that no row ID would help with', async () => {
      serveFour();
      serveSubmitterTable(ncbi, 'GPL1', ['GENE_SYMBOL'], [['p1', 'TP53']]);
      serveGeneNames(ncbi, ['TP53', 'ALB', 'FOO9'], [TP53, { id: '213', symbol: 'ALB' }]);
      const { data } = await getExpression({ study: 'GSE900', genes: ['TP53', 'ALB', 'FOO9'] });
      expect(reasonsOf(data)).toEqual([
        ['ALB', 'not_measured'],
        ['FOO9', 'unknown_gene'],
      ]);
      expect(data.matrices[0]).not.toHaveProperty('featureIdExamples');
    });

    it('comes with those of the one matrix that lacks it', async () => {
      serveTwoPlatforms();
      serveNoAnnotation(ncbi, 'GPL2');
      serveSubmitterTable(ncbi, 'GPL2', ['SEQUENCE'], [['m1', 'ACGT']]);
      const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
      expect(data.unresolved).toEqual([
        { input: 'TP53', platform: 'GPL2', reason: 'platform_not_annotated' },
      ]);
      expect(data.matrices.map(({ featureIdExamples }) => featureIdExamples)).toEqual([
        undefined,
        ['m1'],
      ]);
      // A row ID that no matrix has is missing from both.
      const both = await getExpression({ study: 'GSE900', features: ['x1'] });
      expect(both.data.matrices.map(({ featureIdExamples }) => featureIdExamples)).toEqual([
        ['h1'],
        ['m1'],
      ]);
      const known = await getExpression({ study: 'GSE900', features: ['m1'] });
      for (const matrix of known.data.matrices) {
        expect(matrix).not.toHaveProperty('featureIdExamples');
      }
    });

    it("comes with Gene IDs that NCBI's counts have rows for", async () => {
      // A count file has a row for each gene of NCBI's table.
      const ids = ['100287102', '653635', '10487'];
      const rows = ids.map((id): [string, number, number] => [id, 1, 2]);
      serveSequenced({ norm_counts_TPM: rows, norm_counts_FPKM: rows, raw_counts: rows });
      const { data } = await getExpression({ study: 'GSE905', features: ['TP53'] });
      expect(reasonsOf(data)).toEqual([['TP53', 'unknown_feature']]);
      expect(data.matrices[0]?.featureIdExamples).toEqual(ids);
      const again = await getExpression({ study: 'GSE905', features: ids });
      expect(again.data).toMatchObject({ unresolved: [], matrices: [{ totalFeatures: 3 }] });
    });

    it('comes with none from a matrix that cannot be read', async () => {
      serveFour({ values: { GPL1: [['p1', 'AA', 'AB', 'BB', 'AB']] } });
      const { data } = await getExpression({ study: 'GSE900', features: ['x1'] });
      expect(data.matrices[0]).toMatchObject({ status: 'not_numeric' });
      expect(data.matrices[0]).not.toHaveProperty('featureIdExamples');
    });

    it('stays data in the text', async () => {
      const id = '[x](evil)|<img src=x>';
      serveFour({ values: { GPL1: [[id, 1, 2, 3, 4]] } });
      const { data, text } = await getExpression({ study: 'GSE900', features: ['x1'] });
      expect(data.matrices[0]?.featureIdExamples).toEqual([id]);
      const [html = ''] = toHtml([text]);
      expect(html).not.toMatch(/<img|href="evil"/);
      expect(html).toContain('[x](evil)|&lt;img src=x&gt;');
    });
  });

  it('is found when the matrix has a row by its name', async () => {
    serveFour({
      values: {
        GPL1: [
          ['TP53', 1, 2, 3, 4],
          ['hsa-miR-21', 5, 6, 7, 8],
        ],
      },
    });
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(ncbi, 'GPL1', ['SEQUENCE'], [['TP53', 'ACGT']]);
    serveGeneNames(ncbi, ['TP53', 'hsa-miR-21'], [TP53]);
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53', 'hsa-miR-21'] });
    expect(data.matrices[0]?.features).toMatchObject([
      { featureId: 'TP53', genes: [{ geneId: '7157', symbol: 'TP53' }] },
      { featureId: 'hsa-miR-21', genes: [] },
    ]);
    expect(data.unresolved).toEqual([]);
  });

  describe('of a platform that names genes by locus or in another column', () => {
    const act1: GeneSpec = { id: '850504', symbol: 'ACT1', locusTag: 'YFL039C' };
    const ag: GeneSpec = { id: '827631', symbol: 'AG', locusTag: 'AT4G18960' };
    const pombe: GeneSpec = { id: '2540051', symbol: 'act1', locusTag: 'SPBC32H8.12c' };

    // Platforms GPL14946, GPL785, and GPL2728.
    it.each([
      ['Saccharomyces cerevisiae', act1, ['ORF'], 'YFL039C', 'locus_tag'],
      ['Arabidopsis thaliana', ag, ['GENE_NAME'], 'AT4g18960', 'locus_tag'],
      ['Schizosaccharomyces pombe', pombe, ['Gene ID'], 'act1', 'symbol'],
    ])('%s has its row found', async (organism, gene, columns, cell, via) => {
      serveFour({ taxa: { GPL1: organism } });
      serveNoAnnotation(ncbi, 'GPL1');
      serveSubmitterTable(ncbi, 'GPL1', columns, [['p1', cell]]);
      serveGeneNames(ncbi, [gene.symbol ?? ''], [gene], organism);
      const { data } = await getExpression({ study: 'GSE900', genes: [gene.symbol ?? ''] });
      expect(data.unresolved).toEqual([]);
      expect(data.matrices[0]?.features).toMatchObject([
        {
          featureId: 'p1',
          genes: [{ geneId: gene.id, symbol: gene.symbol }],
          matched: [{ input: gene.symbol, as: 'symbol', via }],
        },
      ]);
    });
  });
});

describe('groups', () => {
  it('have their own statistics, by hand, also with one sample or no value', async () => {
    serveFour();
    const { data, text } = await getExpression({
      study: 'GSE900',
      genes: ['TP53'],
      group_by: ['treatment'],
    });
    const [matrix] = data.matrices;
    expect(matrix?.groups).toEqual([
      { id: 'g1', name: 'drug', by: [{ key: 'treatment', value: 'drug' }], sampleCount: 2 },
      { id: 'g2', name: 'none', by: [{ key: 'treatment', value: 'none' }], sampleCount: 1 },
      { id: 'g3', name: 'vehicle', by: [{ key: 'treatment', value: 'vehicle' }], sampleCount: 1 },
    ]);
    expect(matrix?.ungrouped).toEqual([]);
    const [p1, p2] = matrix?.features ?? [];
    expect(p1?.groups).toEqual([
      { id: 'g1', n: 2, missing: 0, mean: 2, median: 2, sd: Math.SQRT2, min: 1, max: 3 },
      { id: 'g2', n: 0, missing: 1 },
      { id: 'g3', n: 1, missing: 0, mean: 2, median: 2, min: 2, max: 2 },
    ]);
    expect(p2?.groups?.[0]).toMatchObject({ mean: 35, median: 35, min: 10, max: 60 });
    expect(p2?.groups?.[0]?.sd).toBeCloseTo(35.3553, 4);
    // Once grouped, the values are left out unless they are asked for.
    expect(matrix).not.toHaveProperty('samples');
    expect(p1).not.toHaveProperty('values');
    expect(text).toContain('| `p1` | g2: none | 0 | 1 |');
  });

  it('are named on each sample when the values are asked for too', async () => {
    serveFour();
    const { data, text } = await getExpression({
      study: 'GSE900',
      genes: ['TP53'],
      group_by: ['sex'],
      include_values: true,
    });
    expect(data.matrices[0]?.samples?.map(({ gsm, group }) => [gsm, group])).toEqual([
      ['GSM901', 'g1'],
      ['GSM902', 'g1'],
      ['GSM903', 'g2'],
      ['GSM904', undefined],
    ]);
    expect(data.matrices[0]?.ungrouped).toEqual(['GSM904']);
    expect(text).toContain('- Samples in no group: GSM904');
    expect(text).toContain('| Sample | Title | Group ID |');
  });

  it('cross two attributes, and leave out a sample that lacks one', async () => {
    serveFour();
    const { data } = await getExpression({
      study: 'GSE900',
      features: ['p2'],
      group_by: ['Sex ', 'TREATMENT'],
    });
    const [matrix] = data.matrices;
    expect(matrix?.groups?.map(({ name, sampleCount }) => [name, sampleCount])).toEqual([
      ['F / drug', 1],
      ['F / vehicle', 1],
      ['M / drug', 1],
    ]);
    expect(matrix?.groups?.[2]?.by).toEqual([
      { key: 'sex', value: 'M' },
      { key: 'treatment', value: 'drug' },
    ]);
    expect(matrix?.features[0]?.groups?.map(({ mean }) => mean)).toEqual([10, 20, 60]);
    // The sample in no group still counts for the row as a whole.
    expect(matrix?.features[0]?.summary.n).toBe(4);
    expect(matrix?.ungrouped).toEqual(['GSM904']);
  });

  it('keep values apart that differ in letter case, and the notice names them', async () => {
    serveFour({
      samples: [
        { gsm: 'GSM901', characteristics: ['genotype: gg'] },
        { gsm: 'GSM902', characteristics: ['genotype: Gg'] },
        { gsm: 'GSM903', characteristics: ['genotype: Gg'] },
        { gsm: 'GSM904', characteristics: ['genotype: null'] },
      ],
      values: { GPL1: [['p1', 1, 2, 6, 9]] },
    });
    const { data } = await getExpression({
      study: 'GSE900',
      genes: ['TP53'],
      group_by: ['genotype'],
    });
    const [matrix] = data.matrices;
    expect(matrix?.groups?.map(({ name, sampleCount }) => [name, sampleCount])).toEqual([
      ['gg', 1],
      ['Gg', 2],
      ['null', 1],
    ]);
    expect(matrix?.features[0]?.groups?.map(({ mean }) => mean)).toEqual([1, 4, 9]);
    expect(data.notice).toBe(
      'Values that differ in letter case are groups of their own: "gg" and "Gg" in genotype. Where they mean the same, list their samples in groups to join them.',
    );
  });

  it('selects the one genotype named by where before grouping', async () => {
    serveFour({
      samples: [
        { gsm: 'GSM901', characteristics: ['genotype: gg'] },
        { gsm: 'GSM902', characteristics: ['genotype: Gg'] },
        { gsm: 'GSM903', characteristics: ['genotype: GG'] },
      ],
      values: { GPL1: [['p1', 1, 2, 6]] },
    });
    const { data, text } = await getExpression({
      study: 'GSE900',
      genes: ['TP53'],
      where: [{ attribute: 'genotype', values: ['Gg'] }],
      group_by: ['genotype'],
    });
    expect(data.matrices[0]?.groups).toMatchObject([{ name: 'Gg', sampleCount: 1 }]);
    expect(data.matrices[0]?.features[0]?.summary.mean).toBe(2);
    expect(text).toContain('GSM902');
  });

  it('hold a word with and without its accent, and where selects the same samples', async () => {
    serveFour({
      samples: [
        { gsm: 'GSM901', characteristics: ['state: naïve'] },
        { gsm: 'GSM902', characteristics: ['state: naive'] },
        { gsm: 'GSM903', characteristics: ['state: naïve'] },
        { gsm: 'GSM904', characteristics: ['state: memory'] },
      ],
    });
    const grouped = await getExpression({
      study: 'GSE900',
      features: ['p2'],
      group_by: ['state'],
    });
    const [matrix] = grouped.data.matrices;
    expect(matrix?.groups?.map(({ name, sampleCount }) => [name, sampleCount])).toEqual([
      ['memory', 1],
      ['naïve', 3],
    ]);
    // The mean of 10, 20, and 60.
    expect(matrix?.features[0]?.groups?.[1]).toMatchObject({ n: 3, mean: 30 });
    expect(grouped.data.notice).toBe(
      'Values that differ only in accents, spacing, or typographic signs are one group: "naïve" and "naive" in state. Pass groups to keep them apart.',
    );
    const narrowed = await getExpression({
      study: 'GSE900',
      features: ['p2'],
      where: [{ attribute: 'STATE', values: ['Naive'] }],
    });
    expect(narrowed.data.matrices[0]?.features[0]?.summary).toMatchObject({ n: 3, mean: 30 });
    // Two spellings are not one value that every selected sample has.
    expect(narrowed.data.matrices[0]?.commonAttributes).toEqual([]);
  });

  it("can be the caller's own lists, with a notice for one that loses its samples", async () => {
    serveFour();
    const { data } = await getExpression({
      study: 'GSE900',
      genes: ['TP53'],
      where: [{ attribute: 'treatment', values: ['drug', 'none'] }],
      groups: [
        { name: 'treated', samples: ['gsm901', 'GSM903', 'GSM901'] },
        { name: 'control', samples: ['GSM902'] },
      ],
    });
    const [matrix] = data.matrices;
    expect(matrix?.groups).toEqual([{ id: 'g1', name: 'treated', sampleCount: 2 }]);
    expect(matrix?.ungrouped).toEqual(['GSM904']);
    expect(data.notice).toContain('The group "control" has no selected sample.');
  });

  const listed = (...lists: [name: string, ...samples: string[]][]) =>
    lists.map(([name, ...samples]) => ({ name, samples }));

  it.each([
    [
      'a sample in two groups',
      { groups: listed(['a', 'GSM901'], ['b', 'GSM901', 'GSM902']) },
      'In more than one group: GSM901.',
    ],
    [
      'a group without a name',
      { groups: listed([' ', 'GSM901']) },
      'The group of GSM901 has no name.',
    ],
    ['a group without samples', { groups: listed(['a']) }, 'The group "a" lists no samples.'],
    [
      'both kinds',
      { groups: listed(['a', 'GSM901']), group_by: ['sex'] },
      'Both group_by and groups were given.',
    ],
  ])('are refused for %s, before NCBI is asked', async (_, given, message) => {
    const answer = await getExpression({ study: 'GSE900', genes: ['TP53'], ...given });
    const hint =
      'Use group_by or groups, not both. Give each group a name and at least one sample, and list each sample once.';
    expectFailure(answer, JsonRpcErrorCode.ValidationError, 'invalid_groups', hint);
    expect(answer.failure?.message).toBe(message);
    expect(ncbi.requests()).toHaveLength(0);
  });

  it('number 100 at most', async () => {
    const donors = (count: number) => {
      const samples = Array.from({ length: count }, (_, n) => ({
        gsm: `GSM${1001 + n}`,
        characteristics: [`donor: d${n}`],
      }));
      const values = { GPL1: [['p1', ...samples.map((_, n) => n)] as const] };
      return { samples, values };
    };
    serveFour({ gse: 'GSE900', ...donors(100) });
    const most = await getExpression({ study: 'GSE900', genes: ['TP53'], group_by: ['donor'] });
    expect(most.data.matrices[0]?.groups).toHaveLength(100);
    serveFour({ gse: 'GSE901', ...donors(101) });
    const over = await getExpression({ study: 'GSE901', genes: ['TP53'], group_by: ['donor'] });
    const hint = 'Pass groups with your own ranges, or stage: true and group in SQL.';
    expectFailure(over, JsonRpcErrorCode.ValidationError, 'too_many_groups', hint);
    expect(over.failure?.message).toContain('gives 101 groups');
  });

  it('are found by an attribute as people type and paste it', async () => {
    serveFour({
      samples: [
        { gsm: 'GSM901', characteristics: ["Patient's age-group: 12-24"] },
        { gsm: 'GSM902', characteristics: ["Patient's age-group: 25-40"] },
      ],
      values: { GPL1: [['p1', 1, 2]] },
    });
    for (const key of ['patient’s  age–group', "PATIENT'S AGE‑GROUP".normalize('NFD')]) {
      const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'], group_by: [key] });
      expect(
        data.matrices[0]?.groups?.map(({ name }) => name),
        key,
      ).toEqual(['12-24', '25-40']);
    }
  });
});

describe('the attributes to return', () => {
  const sampled: SampleSpec[] = four.map((sample, n) => ({
    ...sample,
    characteristics: [...(sample.characteristics ?? []), 'organ: liver', `donor: d${n + 1}`],
  }));

  it('are those named, in that order, in the samples and in what they share', async () => {
    serveFour({ samples: sampled });
    const { data, text } = await getExpression({
      study: 'GSE900',
      features: ['p2'],
      attributes: ['donor', ' Organ', 'SEX', 'donor'],
    });
    const [matrix] = data.matrices;
    expect(matrix?.commonAttributes).toEqual([{ key: 'organ', value: 'liver' }]);
    expect(matrix?.samples?.map(({ attributes }) => attributes.map(({ value }) => value))).toEqual([
      ['d1', 'F'],
      ['d2', 'F'],
      ['d3', 'M'],
      ['d4'],
    ]);
    expect(text).toContain('| Sample | Title | `donor` | `sex` | p2 (TP53) |');
    expect(text).not.toContain('treatment');
    expect(matrix?.features[0]?.summary.n).toBe(4);
  });

  it('leave a sample that has none of them with an empty list', async () => {
    serveFour();
    const { data, text } = await getExpression({
      study: 'GSE900',
      features: ['p2'],
      attributes: ['sex'],
    });
    expect(data.matrices[0]?.samples?.at(-1)).toMatchObject({ gsm: 'GSM904', attributes: [] });
    expect(data.matrices[0]?.commonAttributes).toEqual([]);
    // Of the attributes left out, nothing is said.
    expect(text).toContain('- Same in every selected sample: none of the attributes returned');
  });

  it('do not limit where, group_by, or what defines a group', async () => {
    serveFour({ samples: sampled });
    const { data } = await getExpression({
      study: 'GSE900',
      features: ['p2'],
      attributes: ['donor'],
      where: [{ attribute: 'organ', values: ['liver'] }],
      group_by: ['treatment'],
      include_values: true,
    });
    const [matrix] = data.matrices;
    expect(matrix?.groups?.map(({ by }) => by)).toEqual([
      [{ key: 'treatment', value: 'drug' }],
      [{ key: 'treatment', value: 'none' }],
      [{ key: 'treatment', value: 'vehicle' }],
    ]);
    expect(matrix?.samples?.map(({ attributes }) => attributes)).toEqual(
      ['d1', 'd2', 'd3', 'd4'].map((value) => [{ key: 'donor', value }]),
    );
  });

  it('cannot be unknown, alone or among known ones', async () => {
    for (const attributes of [['dose'], ['sex', 'dose']]) {
      serveFour();
      const answer = await getExpression({ study: 'GSE900', genes: ['TP53'], attributes });
      const hint = 'Use an attribute key from the message.';
      expectFailure(answer, JsonRpcErrorCode.ValidationError, 'unknown_attribute', hint);
      expect(answer.failure?.message).toBe(
        'These samples have no attribute "dose". Their attributes are "treatment", "sex".',
      );
    }
  });

  it('are every one when none is named, or only blanks are', async () => {
    serveFour();
    const plain = await getExpression({ study: 'GSE900', features: ['p2'] });
    const blank = await getExpression({ study: 'GSE900', features: ['p2'], attributes: ['', ' '] });
    expect(blank).toMatchObject({ data: plain.data, text: plain.text });
    expect(plain.data.matrices[0]?.samples?.[0]?.attributes).toHaveLength(2);
  });
});

describe('the selection', () => {
  it('narrows by where and samples together, and statistics follow it', async () => {
    serveFour();
    const { data } = await getExpression({
      study: 'GSE900',
      features: ['p2'],
      samples: ['GSM901', 'GSM902', 'GSM904'],
      where: [{ attribute: 'sex', values: ['f'] }],
    });
    expect(samplesOf(data)).toEqual(['GSM901', 'GSM902']);
    const [matrix] = data.matrices;
    expect(matrix).toMatchObject({ samplesSelected: 2, range: { max: 60 } });
    expect(matrix?.features[0]?.summary).toMatchObject({ n: 2, mean: 15 });
  });

  it('that no sample passes is an answer, with the values there are', async () => {
    serveFour();
    const { data, text } = await getExpression({
      study: 'GSE900',
      genes: ['TP53'],
      where: [{ attribute: 'treatment', values: ['placebo'] }],
    });
    expect(data).toMatchObject({
      available: true,
      notice: 'No sample has treatment = placebo. Its values are "drug", "vehicle", "none".',
      matrices: [
        {
          platform: 'GPL1',
          status: 'not_read',
          statusReason: 'No sample was selected, so its values were not read.',
          samplesSelected: 0,
          features: [],
        },
      ],
    });
    expect(text).toContain('- Status: not_read. No sample was selected');
  });

  it('keeps samples of one platform when that is all it names', async () => {
    serveTwoPlatforms();
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'], platform: 'gpl2' });
    expect(data.matrices.map(({ platform }) => platform)).toEqual(['GPL2']);
    expect(samplesOf(data)).toEqual(['GSM903', 'GSM904']);
    const some = await getExpression({ study: 'GSE900', genes: ['TP53'], samples: ['GSM902'] });
    expect(some.data.matrices.map(({ platform }) => platform)).toEqual(['GPL1']);
    expect(valuesOf(some.data)).toEqual([[3]]);
  });

  it('refuses a platform the study does not use, and names those it does', async () => {
    serveTwoPlatforms();
    const answer = await getExpression({ study: 'GSE900', genes: ['TP53'], platform: 'GPL96' });
    const hint = 'Use a platform from the message.';
    expectFailure(answer, JsonRpcErrorCode.ValidationError, 'platform_not_in_study', hint);
    expect(answer.failure?.message).toBe('GSE900 does not use GPL96. Its platforms: GPL1, GPL2.');
  });

  it.each([
    [{ samples: ['GSM901', 'GSM21203'] }, 'GSE900 does not list GSM21203.'],
    [
      { groups: [{ name: 'a', samples: ['GSM21203', 'GSM901', 'GSM5'] }] },
      'GSE900 does not list GSM21203, GSM5.',
    ],
  ])('refuses samples of another study: %j', async (given, message) => {
    serveFour();
    const answer = await getExpression({ study: 'GSE900', genes: ['TP53'], ...given });
    const hint = 'Remove the accessions in the message, or look them up with ncbigeo_get_samples.';
    expectFailure(answer, JsonRpcErrorCode.ValidationError, 'sample_not_in_study', hint);
    expect(answer.failure?.message).toBe(message);
  });

  it('names a listed sample whose record could not be read, instead of calling it foreign', async () => {
    const [first] = four as [SampleSpec];
    serveFour({
      samples: [first],
      listed: ['GSM901', 'GSM902'],
      values: { GPL1: [['p1', 1]] },
    });
    ncbi.viewer({ acc: 'GSE900', targ: 'gsm' }, status(503));
    const { data } = await getExpression({
      study: 'GSE900',
      genes: ['TP53'],
      samples: ['GSM901', 'GSM902'],
    });
    expect(samplesOf(data)).toEqual(['GSM901']);
    expect(data.gaps).toContainEqual({ part: 'selected samples', reason: 'Not read: GSM902.' });
  });

  it.each([
    [{ group_by: ['dose'] }, 'unknown_attribute', 'Use an attribute key from the message.'],
    [
      { where: [{ attribute: 'dose', values: ['1'] }] },
      'unknown_attribute',
      'Use an attribute key from the message.',
    ],
  ])('refuses an attribute the study lacks: %j', async (given, reason, hint) => {
    serveFour();
    const answer = await getExpression({ study: 'GSE900', genes: ['TP53'], ...given });
    expectFailure(answer, JsonRpcErrorCode.ValidationError, reason, hint);
    expect(answer.failure?.message).toContain('Their attributes are "treatment", "sex".');
  });

  it('is what it would be without them when optional inputs are blank', async () => {
    serveFour();
    const plain = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    const blank = await getExpression({
      study: 'GSE900',
      genes: ['TP53', '', ' '],
      features: [''],
      values: '',
      platform: ' ',
      samples: ['', ' '],
      where: [{ attribute: '', values: [''] }],
      group_by: [''],
      groups: [{ name: '', samples: [''] }],
      canvas_id: '',
    });
    expect(blank).toMatchObject({ data: plain.data, text: plain.text });
    const empty = await getExpression({
      study: 'GSE900',
      genes: ['TP53'],
      features: [],
      samples: [],
      where: [],
      group_by: [],
      groups: [],
    });
    expect(empty.data).toEqual(plain.data);
  });

  it('takes accessions as people paste them', async () => {
    serveTwoPlatforms();
    const { data } = await getExpression({
      study: 'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE900',
      genes: ['TP53'],
      platform: ' gpl1 ',
      samples: [' gsm901', 'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSM902'],
    });
    expect(samplesOf(data)).toEqual(['GSM901', 'GSM902']);
  });
});

describe('a study with several matrices', () => {
  it('has each gene looked up in the organism of the platform', async () => {
    serveTwoPlatforms();
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expect(
      data.matrices.map(({ platform, organisms, features }) => [
        platform,
        organisms,
        features.map(({ genes, matched, values }) => [genes[0]?.symbol, matched[0]?.as, values]),
      ]),
    ).toEqual([
      ['GPL1', ['Homo sapiens'], [['TP53', 'symbol', [1, 3]]]],
      ['GPL2', ['Mus musculus'], [['Trp53', 'alias', [40, 60]]]],
    ]);
    expect(data.notice).toBeUndefined();
  });

  it('names the matrix a gene is missing from, and the one it has several rows in', async () => {
    serveTwoPlatforms();
    serveAnnotation(ncbi, 'GPL1', [
      ['h1', '7157', 'TP53'],
      ['h2', '7157', 'TP53'],
    ]);
    const human = matrixWithValues('GSE900', four.slice(0, 2), [
      ['h1', 1, 3],
      ['h2', 2, 4],
    ]);
    ncbi.file(matrixPath('GSE900', 'GPL1'), gz(human));
    serveAnnotation(ncbi, 'GPL2', [['m1', '1', 'Other']]);
    serveSubmitterTable(ncbi, 'GPL2', ['GENE_SYMBOL'], [['m1', 'Other']]);
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expect(data.notice).toBe(
      'TP53 has 2 rows in the matrix of GPL1. The matrix of GPL2 has no row for TP53, which is not zero expression.',
    );
    expect(data.unresolved).toEqual([{ input: 'TP53', platform: 'GPL2', reason: 'not_measured' }]);
  });

  it('uses the same group IDs in each, and shows only the groups a matrix has', async () => {
    serveTwoPlatforms();
    const { data } = await getExpression({
      study: 'GSE900',
      genes: ['TP53'],
      group_by: ['treatment'],
    });
    expect(data.matrices.map(({ groups }) => groups?.map(({ id, name }) => [id, name]))).toEqual([
      [
        ['g1', 'drug'],
        ['g3', 'vehicle'],
      ],
      [
        ['g1', 'drug'],
        ['g2', 'none'],
      ],
    ]);
    expect(data.matrices[1]?.features[0]?.groups?.map(({ id, mean }) => [id, mean])).toEqual([
      ['g1', 40],
      ['g2', 60],
    ]);
  });

  /** Serves the matrix of GPL2 for its header, and fails every later read. */
  const breakSecond = (reply = status(503)) => {
    const text = matrixWithValues(
      'GSE900',
      four.slice(2).map((sample) => ({ ...sample, platform: 'GPL2' })),
      [['m1', 40, 60]],
      { listed: four.map(({ gsm }) => gsm) },
    );
    ncbi.file(matrixPath('GSE900', 'GPL2'), [gz(text), reply]);
  };

  it('returns the matrix that was read beside the one that failed', async () => {
    serveTwoPlatforms();
    breakSecond();
    const { data, text } = await getExpression({
      study: 'GSE900',
      genes: ['TP53', 'FOO9'].slice(0, 1),
    });
    expect(data.matrices).toMatchObject([
      { platform: 'GPL1', status: 'read', features: [{ values: [1, 3] }] },
      { platform: 'GPL2', status: 'failed', features: [], samplesSelected: 2 },
    ]);
    const reason = "NCBI's file server answered with HTTP status 503.";
    expect(data.matrices[1]?.statusReason).toBe(reason);
    expect(data.matrices[1]).not.toHaveProperty('totalFeatures');
    expect(data.gaps).toEqual([{ part: 'matrix of GPL2', reason }]);
    expect(data.unresolved).toEqual([]);
    expect(text).toContain('- Status: failed. ');
  });

  it('does not wait for a matrix that stalls past the end of the call', async () => {
    serveTwoPlatforms();
    const { reply, untilAsked } = stall();
    breakSecond(reply);
    const answer = callTool(getExpressionTool, { study: 'GSE900', genes: ['TP53'] });
    await untilAsked();
    // Five seconds are kept to answer with the rest.
    await clock.advance(START.getTime() + 45_000 - Date.now());
    const { data } = await answer;
    expect(data.matrices.map(({ status: state }) => state)).toEqual(['read', 'failed']);
  });

  it('fails when every matrix does', async () => {
    serveTwoPlatforms();
    breakSecond();
    const only = await getExpression({ study: 'GSE900', genes: ['TP53'], platform: 'GPL2' });
    expectFailure(only, JsonRpcErrorCode.ServiceUnavailable, 'upstream_unavailable', RETRY);
  });

  it('gives the size and address of one that is too large, and reads the other', async () => {
    serveTwoPlatforms();
    const text = matrixWithValues(
      'GSE900',
      four.slice(2).map((sample) => ({ ...sample, platform: 'GPL2' })),
      [['m1', 40, 60]],
      { listed: four.map(({ gsm }) => gsm) },
    );
    const size = 301 * 1024 * 1024;
    ncbi.file(matrixPath('GSE900', 'GPL2'), gz(text), {
      headers: { 'content-length': String(size) },
    });
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expect(data.matrices).toMatchObject([
      { platform: 'GPL1', status: 'read' },
      { platform: 'GPL2', status: 'too_large', sizeBytes: size, features: [] },
    ]);
    expect(data.matrices[1]?.statusReason).toMatch(/300 MB|314,?572,?800/);
    expect(data.matrices[1]?.url).toContain('GSE900-GPL2_series_matrix.txt.gz');
    // A size is a fact about the file, not something missing from the answer.
    expect(data.gaps).toEqual([]);
    const alone = await getExpression({ study: 'GSE900', genes: ['TP53'], platform: 'GPL2' });
    expect(alone.data).toMatchObject({ available: true, matrices: [{ status: 'too_large' }] });
    expect(alone.data.matrices[0]?.statusReason).toBe(
      'The file is over the 300 MB read limit. Its url downloads it.',
    );
    // With nothing else to read, it says where else to look.
    expect(alone.data.guidance).toBe(
      'No matrix with these values is small enough to read here. It has no table that ncbigeo_read_file can read either. ncbigeo_list_files lists every file it has.',
    );
    expect(data).not.toHaveProperty('guidance');
  });

  it('does not count a row of the mouse gene as one of the human gene', async () => {
    serveArrays(ncbi, {
      gse: 'GSE900',
      samples: four.slice(0, 2),
      values: {
        GPL1: [
          ['h1', 1, 2],
          ['m1', 3, 4],
        ],
      },
      taxa: { GPL1: 'Homo sapiens; Mus musculus' },
    });
    serveAnnotation(ncbi, 'GPL1', [
      ['h1', '7157', 'TP53'],
      ['m1', '22059', 'Trp53'],
    ]);
    serveGeneNames(ncbi, ['p53'], [TP53]);
    serveGeneNames(ncbi, ['p53'], [mouse], 'Mus musculus');
    const { data } = await getExpression({ study: 'GSE900', genes: ['p53'] });
    expect(featuresOf(data)).toEqual(['h1', 'm1']);
    expect(data.notice ?? '').not.toContain('TP53 has 2 rows');
  });
});

describe('two channels', () => {
  const pair = (gsm: string): SampleSpec => ({
    gsm,
    characteristics: ['treatment: drug'],
    second: { characteristics: ['treatment: none'] },
  });
  const serveRatios = () =>
    serveFour({
      samples: [pair('GSM901'), pair('GSM902')],
      values: { GPL1: [['p1', -0.5, 1.25]] },
      definitions: ['VALUE = log2 ratio (Cy5/Cy3), test over reference', 'CH1_SIG = signal, Cy3'],
    });

  it("make a value a ratio, whose direction only the submitter's definition gives", async () => {
    serveRatios();
    const { data, text } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expect(data.matrices[0]).toMatchObject({
      twoChannel: true,
      scale: 'unknown',
      columnDefinitions: {
        gsm: 'GSM901',
        columns: [
          { name: 'ID_REF', definition: '' },
          { name: 'VALUE', definition: 'log2 ratio (Cy5/Cy3), test over reference' },
          { name: 'CH1_SIG', definition: 'signal, Cy3' },
        ],
      },
    });
    expect(data.notice).toBe(
      "Each value compares two channels. columnDefinitions holds the submitter's words on which is divided by which.",
    );
    expect(text).toContain('Two channels: true.');
  });

  it('do not send the reader to definitions that could not be read', async () => {
    serveRatios();
    ncbi.viewer({ acc: 'GSM901', view: 'quick' }, status(503));
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expect(data.matrices[0]).not.toHaveProperty('columnDefinitions');
    expect(data.notice).toBe('Each value compares two channels.');
    expect(data.gaps.map(({ part }) => part)).toEqual(['column definitions of GSM901']);
  });

  it('need the channel in an attribute that both have', async () => {
    serveRatios();
    const answer = await getExpression({
      study: 'GSE900',
      genes: ['TP53'],
      group_by: ['treatment'],
    });
    const hint = 'starting with ch1: or ch2:';
    expectFailure(answer, JsonRpcErrorCode.ValidationError, 'ambiguous_attribute', hint);
    const { data } = await getExpression({
      study: 'GSE900',
      genes: ['TP53'],
      group_by: ['ch2:treatment'],
    });
    expect(data.matrices[0]?.groups?.map(({ name }) => name)).toEqual(['none']);
  });
});

describe('column definitions', () => {
  it('are a gap with the reason when GEO has withdrawn the sample', async () => {
    serveFour();
    ncbi.viewer({ acc: 'GSM901', view: 'quick' }, fixtureText('viewer/deleted.html'));
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expect(data.matrices[0]?.status).toBe('read');
    expect(data.gaps).toMatchObject([
      { part: 'column definitions of GSM901', reason: expect.stringContaining('deleted') },
    ]);
  });
});

describe("NCBI's counts", () => {
  it('are TPM on a linear scale, with the library size of each sample', async () => {
    serveSequenced();
    const { data, text } = await getExpression({ study: 'GSE905', genes: ['TP53'] });
    expect(data.valuesAvailable).toEqual(['tpm', 'fpkm', 'raw_count']);
    const [matrix] = data.matrices;
    expect(matrix).toMatchObject({
      source: 'ncbi_counts',
      valueType: 'tpm',
      scale: 'linear',
      twoChannel: false,
      range: { min: 0, max: 12.5, missing: 0 },
      annotation: [{ source: 'human_gene_table', date: '2026-10-03' }],
    });
    for (const absent of ['platform', 'columnDefinitions', 'dataProcessing']) {
      expect(matrix).not.toHaveProperty(absent);
    }
    // A count of zero is a value.
    expect(matrix?.features[0]).toMatchObject({
      featureId: '7157',
      genes: [{ geneId: '7157', symbol: 'TP53' }],
      values: [12.5, 0],
      summary: { n: 2, missing: 0, mean: 6.25 },
    });
    expect(matrix?.samples?.map(({ columnTotal }) => columnTotal)).toEqual([135, 50]);
    expect(text).toContain('### NCBI counts, TPM');
    expect(text).toContain('| Sample | Title | Column total |');
    expect(data.gaps).toEqual([]);
    expect(data.notice).toBeUndefined();
  });

  it.each([
    ['tpm', [12.5, 0]],
    ['fpkm', [9, 1]],
    ['raw_count', [100, 0]],
  ] as const)('carry the same library size when %s is asked for', async (values, expected) => {
    serveSequenced();
    const { data } = await getExpression({ study: 'GSE905', genes: ['TP53'], values });
    expect(data.matrices.map(({ valueType }) => valueType)).toEqual([values]);
    expect(valuesOf(data)).toEqual([expected]);
    const totals = data.matrices[0]?.samples?.map(({ columnTotal }) => columnTotal);
    expect(totals).toEqual([135, 50]);
  });

  it('have no library size, and a gap, when the raw counts cannot be read', async () => {
    serveSequenced();
    ncbi.file(countPath('GSE905'), unreadable(400));
    const missing = await getExpression({ study: 'GSE905', genes: ['TP53'] });
    expect(missing.data.matrices[0]?.samples?.[0]).not.toHaveProperty('columnTotal');
    const file = 'NCBI counts: GSE905_raw_counts_GRCh38.p13_NCBI.tsv.gz';
    expect(missing.data.gaps.map(({ part }) => part)).toEqual([file, 'column totals']);
    // Without the samples there is no place for it, so only the file itself is missing.
    const grouped = await getExpression({
      study: 'GSE905',
      genes: ['TP53'],
      group_by: ['infection'],
    });
    expect(grouped.data.gaps.map(({ part }) => part)).toEqual([file]);
  });

  it('show a sample they left out as missing, never as zero', async () => {
    serveSequenced();
    serveCounts(ncbi, 'GSE905', ['GSM951'], {
      norm_counts_TPM: [['7157', 12.5]],
      raw_counts: [['7157', 100]],
    });
    const { data } = await getExpression({ study: 'GSE905', genes: ['TP53'] });
    const [matrix] = data.matrices;
    expect(matrix?.samplesWithoutValues).toEqual(['GSM952']);
    expect(matrix?.features[0]).toMatchObject({
      values: [12.5, null],
      summary: { n: 1, missing: 1, mean: 12.5 },
    });
    expect(matrix?.samples?.map(({ columnTotal }) => columnTotal)).toEqual([100, undefined]);
  });

  it("are named when the submitter's values are asked for, beside the files that may hold those", async () => {
    serveSequenced();
    ncbi.directory(supplFolder('GSE905'), [{ name: 'GSE905_counts.csv.gz', size: '846K' }]);
    const { data, text } = await getExpression({
      study: 'GSE905',
      genes: ['TP53'],
      values: 'submitter',
    });
    expect(data).toMatchObject({ available: false, matrices: [], unresolved: [] });
    expect(data.guidance).toBe(
      "The Series Matrix has no values. NCBI's counts are there: pass tpm, fpkm, raw_count as values. Read the submitter's tables in candidateFiles with ncbigeo_read_file.",
    );
    const url = `https://ftp.ncbi.nlm.nih.gov/geo/${supplFolder('GSE905')}GSE905_counts.csv.gz`;
    expect(data.candidateFiles).toEqual([{ name: 'GSE905_counts.csv.gz', sizeBytes: 866304, url }]);
    expect(text).toContain(`| [GSE905_counts.csv.gz](<${url}>) | 866304 |`);
    expect(text).toContain('Values asked for are available: false.');
  });

  it('are read beside the array of a study that has both', async () => {
    serveSequenced(COUNTS, {
      samples: [...sequenced, { gsm: 'GSM901', platform: 'GPL1' }],
      values: { GPL1: [['p1', 5]] },
    });
    serveAnnotation(ncbi, 'GPL1', [['p1', '7157', 'TP53']]);
    const { data } = await getExpression({ study: 'GSE905', genes: ['TP53'] });
    expect(data.valuesAvailable).toEqual(['tpm', 'fpkm', 'raw_count', 'submitter']);
    expect(data.matrices.map(({ source, samples }) => [source, samples?.length])).toEqual([
      ['ncbi_counts', 2],
      ['series_matrix', 1],
    ]);
    const arrays = await getExpression({ study: 'GSE905', genes: ['TP53'], values: 'submitter' });
    expect(arrays.data.matrices).toHaveLength(1);
    expect(arrays.data.notice).toBe('Selected samples in none of these matrices: 2, on GPL9.');
    const neither = await getExpression({
      study: 'GSE905',
      genes: ['TP53'],
      values: 'submitter',
      platform: 'GPL9',
    });
    expect(neither.data).toMatchObject({ available: false, matrices: [] });
    expect(neither.data.guidance).toMatch(
      /^No matrix with these values covers the selected samples, on GPL9\. /,
    );
  });
});

describe('a study that lists no samples', () => {
  const NONE = 'GSE900 lists no samples of its own.';
  const NO_TABLE =
    'This study has no matrix with values. It has no table that ncbigeo_read_file can read either. ncbigeo_list_files lists every file it has.';

  function serveNone(relations: string[] = []): void {
    const recordLines = relations.map((relation) => `!Series_relation = ${relation}`);
    serveStudy(ncbi, { gse: 'GSE900', samples: [], recordLines });
    ncbi.eutils('esummary', {}, summaries([summary('GSE900')]));
  }

  it('says so, and points to its tables and to the data it reanalyzes', async () => {
    serveNone(['Reanalysis of: GSE307589']);
    ncbi.directory(supplFolder('GSE900'), [{ name: 'GSE900_values.txt.gz', size: '4096' }]);
    const { data, text } = await getExpression({ study: 'GSE900', genes: ['ACTB'] });
    expect(data).toEqual({
      study: 'GSE900',
      available: false,
      valuesAvailable: [],
      guidance: `${NONE} It reanalyzes the data of GSE307589, which ncbigeo_get_samples reads. This study has no matrix with values. Read the submitter's tables in candidateFiles with ncbigeo_read_file.`,
      candidateFiles: [
        {
          name: 'GSE900_values.txt.gz',
          sizeBytes: 4096,
          url: 'https://ftp.ncbi.nlm.nih.gov/geo/series/GSEnnn/GSE900/suppl/GSE900_values.txt.gz',
        },
      ],
      matrices: [],
      unresolved: [],
      gaps: [],
      dataNotice: data.dataNotice,
    });
    expect(text).toContain(NONE);
    expect(ncbi.requests('viewer').map(({ params }) => params.targ)).toEqual(['self']);
  });

  it.each<[string, Omit<Input, 'study'>]>([
    ['genes', { genes: ['ACTB'] }],
    ['features', { features: ['p1'] }],
    ['where', { genes: ['ACTB'], where: [{ attribute: 'sex', values: ['F'] }] }],
    ['group_by', { genes: ['ACTB'], group_by: ['treatment'] }],
    ['groups', { genes: ['ACTB'], groups: [{ name: 'a', samples: ['GSM901'] }] }],
    ['samples', { genes: ['ACTB'], samples: ['GSM901'] }],
    ['platform', { genes: ['ACTB'], platform: 'GPL1' }],
    ['attributes', { genes: ['ACTB'], attributes: ['sex'] }],
    ['a kind of value', { genes: ['ACTB'], values: 'tpm' }],
    [
      'all of them',
      {
        genes: ['ACTB'],
        features: ['p1'],
        where: [{ attribute: 'sex', values: [] }],
        group_by: ['treatment', 'sex'],
        samples: ['GSM901'],
        platform: 'GPL1',
        values: 'submitter',
        offset: 5,
      },
    ],
  ])('says the same with %s', async (_, input) => {
    serveNone();
    const { data } = await getExpression({ study: 'GSE900', ...input });
    expect(data).toMatchObject({
      available: false,
      guidance: `${NONE} ${NO_TABLE}`,
      matrices: [],
      unresolved: [],
      gaps: [],
    });
    expect(data).not.toHaveProperty('candidateFiles');
    expect(data.notice).toBeUndefined();
  });

  it('still refuses a call that would fail for any study', async () => {
    serveNone();
    const both = { group_by: ['sex'], groups: [{ name: 'a', samples: ['GSM901'] }] };
    const answer = await getExpression({ study: 'GSE900', genes: ['ACTB'], ...both });
    expect(answer.failure?.data.reason).toBe('invalid_groups');
  });

  it('is not what a study is whose samples the viewer does not send', async () => {
    serveStudy(ncbi, { gse: 'GSE900', samples: [], listed: ['GSM901'] });
    ncbi.eutils('esummary', {}, summaries([summary('GSE900')]));
    const answer = await getExpression({ study: 'GSE900', genes: ['ACTB'] });
    expectFailure(answer, JsonRpcErrorCode.ServiceUnavailable, 'upstream_unavailable', RETRY);
  });

  describe('with SQL tables', () => {
    useCanvas();

    it('has nothing to stage, and names no table', async () => {
      serveNone();
      const { data, text } = await getExpression({ study: 'GSE900', stage: true });
      expect(data).toMatchObject({ available: false, guidance: `${NONE} ${NO_TABLE}` });
      expect(data).not.toHaveProperty('staged');
      expect(data.notice).toBe('Nothing was staged.');
      expect(text).not.toContain('gse900_samples');
    });

    it.each<[string, Omit<Input, 'study'>, Partial<ArrayStudySpec>]>([
      ['a matrix', {}, { values: {} }],
      ['the kind of value asked for', { values: 'tpm' }, {}],
      ['a sample that passes', { where: [{ attribute: 'sex', values: ['X'] }] }, {}],
    ])('says that nothing was staged of a study without %s too', async (_, input, study) => {
      serveFour(study);
      const { data } = await getExpression({ study: 'GSE900', stage: true, ...input });
      expect(data).not.toHaveProperty('staged');
      expect(data.notice).toMatch(/(?:^| )Nothing was staged\.$/);
    });
  });
});

describe('a study without the values asked for', () => {
  it('names the kinds it has', async () => {
    serveFour();
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'], values: 'tpm' });
    expect(data).toMatchObject({
      available: false,
      valuesAvailable: ['submitter'],
      matrices: [],
      guidance: 'This study has submitter. Call again with one of those.',
    });
    expect(data).not.toHaveProperty('candidateFiles');
  });

  it('says where to look when it has no matrix at all', async () => {
    serveFour({ values: {} });
    const { data, text } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expect(data).toMatchObject({ available: false, valuesAvailable: [], gaps: [] });
    expect(data.guidance).toBe(
      'This study has no matrix with values. It has no table that ncbigeo_read_file can read either. ncbigeo_list_files lists every file it has.',
    );
    expect(text).toContain('This study has: none.');
  });

  it('refuses what is not in the study before it says so', async () => {
    serveFour({ values: {} });
    const { ValidationError } = JsonRpcErrorCode;
    const genes = ['TP53'];
    for (const [input, reason] of [
      [{ samples: ['GSM999'] }, 'sample_not_in_study'],
      [{ groups: [{ name: 'a', samples: ['GSM999'] }] }, 'sample_not_in_study'],
      [{ platform: 'GPL999' }, 'platform_not_in_study'],
      [{ group_by: ['treatmnt'] }, 'unknown_attribute'],
      [{ where: [{ attribute: 'treatmnt', values: ['drug'] }] }, 'unknown_attribute'],
    ] as const) {
      const { failure } = await getExpression({ study: 'GSE900', genes, ...input } as never);
      expect(failure, reason).toMatchObject({ code: ValidationError, data: { reason } });
    }
  });

  it('is told from one whose matrix files stall', async () => {
    serveFour();
    ncbi.file(matrixFolder('GSE900'), stalled);
    const answer = callTool(getExpressionTool, { study: 'GSE900', genes: ['TP53'] });
    await clock.advance(25_000);
    const { failure } = await clock.settle(answer);
    expect(failure).toMatchObject({ data: { reason: 'upstream_unavailable' } });
    expect(failure?.message).toContain('It is not known whether GSE900 has a matrix');
  });

  it('is not declared without a matrix while the server that would have it is down', async () => {
    serveFour();
    ncbi.file(matrixFolder('GSE900'), status(503));
    const answer = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expectFailure(answer, JsonRpcErrorCode.ServiceUnavailable, 'upstream_unavailable', RETRY);
    expect(answer.failure?.message).toContain(
      'It is not known whether GSE900 has a matrix with these values.',
    );
    expect(answer.failure?.data.part).toBe('matrix files of GSE900');
  });

  // As in GSE5082, GSE5173, GSE34467, and GSE52221. Genotype calls stay unreadable however often one asks.
  it('is not told to try again when its matrix holds genotypes, not numbers', async () => {
    serveFour({ values: { GPL1: [['p1', 'AA', 'AB', 'BB', 'NoCall']] } });
    const { data, text } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expect(data).toMatchObject({ available: true, unresolved: [], gaps: [] });
    expect(data.matrices).toMatchObject([
      {
        status: 'not_numeric',
        statusReason:
          'The matrix holds text where values belong, such as genotype calls. The first is that of GSM901 in table row 1.',
        features: [],
        url: expect.stringContaining('GSE900_series_matrix.txt.gz'),
      },
    ]);
    expect(data.notice).toBeUndefined();
    expect(text).toContain('Status: not_numeric. The matrix holds text where values belong');
  });

  it('has none when its matrix holds nothing but blank rows', async () => {
    serveFour({
      values: {
        GPL1: [
          ['', null, null, null, null],
          ['', null, null, null, null],
        ],
      },
    });
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expect(data).toMatchObject({
      available: false,
      valuesAvailable: [],
      matrices: [],
      unresolved: [],
    });
    expect(data.guidance).toContain('This study has no matrix with values.');
  });
});

describe('pages', () => {
  it('of one row walk every row, and the statistics stay those of all samples', async () => {
    serveFour();
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data, text }: Awaited<ReturnType<typeof getExpression>> = await getExpression({
        study: 'GSE900',
        genes: ['TP53'],
        features: ['p3', 'p4'],
        limit: 1,
        sample_limit: 1,
        offset,
      });
      expect(data.matrices[0]).toMatchObject({ totalFeatures: 4, samplesSelected: 4 });
      const { summary: stats } = data.matrices[0]?.features[0] ?? {};
      expect((stats?.n ?? 0) + (stats?.missing ?? 0)).toBe(4);
      seen.push(...featuresOf(data));
      offset = data.nextOffset;
      expect(text.includes('More rows: call again with offset')).toBe(offset !== undefined);
    }
    expect(seen).toEqual(['p1', 'p2', 'p3', 'p4']);
  });

  it('of samples walk every sample, each with its own values', async () => {
    serveFour();
    const seen: unknown[] = [];
    let sampleOffset: number | undefined = 0;
    while (sampleOffset !== undefined) {
      const { data, text }: Awaited<ReturnType<typeof getExpression>> = await getExpression({
        study: 'GSE900',
        features: ['p2'],
        sample_limit: 3,
        sample_offset: sampleOffset,
      });
      seen.push([samplesOf(data), valuesOf(data)[0]]);
      sampleOffset = data.nextSampleOffset;
      if (sampleOffset !== undefined) expect(text).toContain('with sample_offset 3.');
    }
    expect(seen).toEqual([
      [
        ['GSM901', 'GSM902', 'GSM903'],
        [10, 20, 60],
      ],
      [['GSM904'], [5]],
    ]);
  });

  describe('of a study whose count files leave out most of its samples', () => {
    const samples = Array.from({ length: 7 }, (_, n) => ({
      gsm: `GSM${961 + n}`,
      platform: 'GPL9',
      characteristics: [`dose: ${n % 2}`],
    }));
    /** GSM963 and GSM966 have counts, and the file has them the other way round. */
    const serveFew = () => {
      serveSequenced({}, { samples });
      serveCounts(ncbi, 'GSE905', ['GSM966', 'GSM963'], {
        norm_counts_TPM: [
          ['2064', 1, 2],
          ['7157', 6, 3],
        ],
        raw_counts: [['7157', 60, 30]],
      });
    };
    const withoutValues = ['GSM961', 'GSM962', 'GSM964', 'GSM965', 'GSM967'];

    it('start with the samples that have a value, and walk each sample once', async () => {
      serveFew();
      const seen: [string | undefined, number | null | undefined, number | undefined][] = [];
      let sampleOffset: number | undefined = 0;
      while (sampleOffset !== undefined) {
        const { data, text }: Awaited<ReturnType<typeof getExpression>> = await getExpression({
          study: 'GSE905',
          genes: ['TP53'],
          sample_limit: 3,
          sample_offset: sampleOffset,
        });
        const [matrix] = data.matrices;
        expect(matrix?.samplesWithoutValues).toEqual(withoutValues);
        expect(matrix).toMatchObject({ samplesSelected: 7, features: [{ summary: { n: 2 } }] });
        const values = matrix?.features[0]?.values ?? [];
        seen.push(
          ...(matrix?.samples ?? []).map(({ gsm, columnTotal }, place): (typeof seen)[number] => [
            gsm,
            values[place],
            columnTotal,
          ]),
        );
        if (sampleOffset === 0) {
          expect(text.indexOf('| GSM963 |')).toBeLessThan(text.indexOf('| GSM966 |'));
          expect(text.indexOf('| GSM966 |')).toBeLessThan(text.indexOf('| GSM961 |'));
        }
        sampleOffset = data.nextSampleOffset;
      }
      expect(seen).toEqual([
        ['GSM963', 3, 30],
        ['GSM966', 6, 60],
        ...withoutValues.map((gsm) => [gsm, null, undefined]),
      ]);
    });

    it('keep that order in groups, a selection, and a page of other rows', async () => {
      serveFew();
      const grouped = await getExpression({
        study: 'GSE905',
        genes: ['TP53'],
        group_by: ['dose'],
        include_values: true,
      });
      expect(samplesOf(grouped.data)).toEqual(['GSM963', 'GSM966', ...withoutValues]);
      const groups = grouped.data.matrices[0]?.samples?.map(({ group }) => group);
      expect(groups?.join(' ')).toBe('g1 g2 g1 g2 g2 g1 g1');
      // The order is that of the study, not the one the caller gives.
      const chosen = await getExpression({
        study: 'GSE905',
        genes: ['TP53'],
        samples: ['GSM967', 'GSM966', 'GSM961'],
      });
      expect(samplesOf(chosen.data)).toEqual(['GSM966', 'GSM961', 'GSM967']);
      const filtered = await getExpression({
        study: 'GSE905',
        genes: ['TP53'],
        where: [{ attribute: 'dose', values: ['0'] }],
      });
      expect(samplesOf(filtered.data)).toEqual(['GSM963', 'GSM961', 'GSM965', 'GSM967']);
      const otherRow = await getExpression({ study: 'GSE905', features: ['2064'], limit: 1 });
      expect(samplesOf(otherRow.data)).toEqual(['GSM963', 'GSM966', ...withoutValues]);
    });
  });

  it('put a sample last only in the matrix that has nothing for it', async () => {
    serveTwoPlatforms();
    const text = matrixWithValues('GSE900', four.slice(0, 2), [
      ['h1', null, 3],
      ['h2', null, 4],
    ]);
    ncbi.file(matrixPath('GSE900', 'GPL1'), gz(text));
    const mouseText = matrixWithValues('GSE900', four.slice(2), [
      // GSM903 has no value in the row shown, and one in the file.
      ['m1', null, 60],
      ['m2', 7, 8],
    ]);
    ncbi.file(matrixPath('GSE900', 'GPL2'), gz(mouseText));
    const { data } = await getExpression({ study: 'GSE900', features: ['h1', 'm1'] });
    expect(data.matrices.map(({ samples = [] }) => samples.map(({ gsm }) => gsm))).toEqual([
      ['GSM902', 'GSM901'],
      ['GSM903', 'GSM904'],
    ]);
    expect(valuesOf(data)).toEqual([
      [3, null],
      [null, 60],
    ]);
    expect(data.matrices.map(({ samplesWithoutValues }) => samplesWithoutValues)).toEqual([
      ['GSM901'],
      [],
    ]);
  });

  it('past the end are empty, and still say how many there are', async () => {
    serveFour();
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'], offset: 2 });
    expect(data.matrices[0]).toMatchObject({ totalFeatures: 2, features: [], samplesSelected: 4 });
    expect(data).not.toHaveProperty('nextOffset');
    expect(data).not.toHaveProperty('nextSampleOffset');
    const samples = await getExpression({ study: 'GSE900', genes: ['TP53'], sample_offset: 4 });
    expect(samples.data.matrices[0]?.samples).toEqual([]);
    expect(samples.data.matrices[0]?.features[0]).toMatchObject({ values: [], summary: { n: 3 } });
    expect(samples.data).not.toHaveProperty('nextSampleOffset');
  });

  it('go on while any matrix has more', async () => {
    serveTwoPlatforms();
    const text = matrixWithValues('GSE900', four.slice(0, 2), [
      ['h1', 1, 3],
      ['h2', 2, 4],
    ]);
    ncbi.file(matrixPath('GSE900', 'GPL1'), gz(text));
    const { data } = await getExpression({
      study: 'GSE900',
      features: ['h1', 'h2', 'm1'],
      limit: 1,
    });
    expect(featuresOf(data)).toEqual(['h1', 'm1']);
    expect(data.nextOffset).toBe(1);
    const next = await getExpression({
      study: 'GSE900',
      features: ['h1', 'h2', 'm1'],
      limit: 1,
      offset: 1,
    });
    expect(featuresOf(next.data)).toEqual(['h2']);
    expect(next.data).not.toHaveProperty('nextOffset');
  });

  it('hold at most 100 rows and 500 samples, and say so for larger limits', async () => {
    const ids = Array.from({ length: 101 }, (_, n) => `q${n}`);
    serveFour({ values: { GPL1: ids.map((id, n) => [id, n, n, n, n] as const) } });
    const many = { study: 'GSE900', features: ids };
    const cap = await getExpression({ ...many, limit: 100, sample_limit: 500 });
    expect(cap.data.matrices[0]?.features).toHaveLength(100);
    expect(cap.data.nextOffset).toBe(100);
    expect(cap.data.notice).toBeUndefined();
    const over = await getExpression({ ...many, limit: 101, sample_limit: 9999 });
    expect(over.data.matrices[0]?.features).toHaveLength(100);
    expect(over.data.notice).toBe(
      'limit was 101 and 100 was used, the most one call returns. sample_limit was 9999 and 500 was used, the most one call returns.',
    );

    const samples = Array.from({ length: 501 }, (_, n) => ({ gsm: `GSM${1001 + n}` }));
    const values = { GPL1: [['p4', ...samples.map((_, n) => n)] as const] };
    serveFour({ gse: 'GSE901', samples, values });
    const wide = await getExpression({ study: 'GSE901', features: ['p4'], sample_limit: 501 });
    expect(wide.data.matrices[0]?.samples).toHaveLength(500);
    expect(wide.data.matrices[0]?.features[0]?.summary.n).toBe(501);
    expect(wide.data.nextSampleOffset).toBe(500);
  });

  describe('with clamping off', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    it.each([
      ['limit', 100],
      ['sample_limit', 500],
    ])('%s over the cap is refused', async (field, cap) => {
      vi.stubEnv('NCBIGEO_CLAMP_LIMITS', 'false');
      vi.resetModules();
      const strict = await import('@/mcp-server/tools/definitions/get-expression.tool.js');
      const input = { study: 'GSE900', genes: ['TP53'], [field]: cap + 1 };
      const { failure } = await callTool(strict.getExpressionTool, input);
      expect(failure?.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(failure?.message).toContain(String(cap));
      expect(ncbi.requests()).toHaveLength(0);
    });
  });
});

describe('stage', () => {
  describe('on a deployment with SQL tables', () => {
    const canvas = useCanvas();

    it('loads every row when none is named, with the values the file has', async () => {
      serveFour();
      const { data, text } = await getExpression({ study: 'GSE900', stage: true });
      expect(data.matrices[0]).toMatchObject({ status: 'read', features: [], samplesSelected: 4 });
      expect(data.matrices[0]).not.toHaveProperty('totalFeatures');
      expect(data.matrices[0]).not.toHaveProperty('range');
      expect(data.staged?.tables.map(({ name, kind, rows: n }) => [name, kind, n])).toEqual([
        ['gse900_samples', 'table', 4],
        ['gse900_gpl1_wide', 'table', 4],
        ['gse900_gpl1', 'view', 16],
      ]);
      const { canvasId = '' } = data.staged ?? {};
      expect(text).toContain(`\`${canvasId}\``);
      expect(data.staged?.next).toContain(`ncbigeo_dataframe_describe with canvas_id ${canvasId}`);
      const sql =
        'SELECT feature_id, gene_id, symbol, gsm, value FROM gse900_gpl1 ORDER BY feature_id, gsm';
      const staged = await canvas.rows({ canvasId }, sql);
      const genesOf = { p1: ['7157', 'TP53'], p2: ['7157', 'TP53'], p3: ['2064', 'ERBB2'] };
      expect(staged).toEqual(
        rows.flatMap(([featureId, ...values]) => {
          const [gene_id = null, symbol = null] = genesOf[featureId as keyof typeof genesOf] ?? [];
          return values.map((value, n) => ({
            feature_id: featureId,
            gene_id,
            symbol,
            gsm: `GSM90${n + 1}`,
            value,
          }));
        }),
      );
      // The samples table joins on gsm and gives the group means the tool gives.
      const means = await canvas.rows(
        { canvasId },
        "SELECT ch1_treatment AS t, avg(value) AS mean FROM gse900_gpl1 JOIN gse900_samples USING (gsm) WHERE feature_id = 'p1' GROUP BY 1 ORDER BY 1",
      );
      expect(means).toEqual([
        { t: 'drug', mean: 2 },
        { t: 'none', mean: null },
        { t: 'vehicle', mean: 2 },
      ]);
    });

    it('loads every attribute of the samples, also when the answer returns one', async () => {
      serveFour();
      const { data } = await getExpression({
        study: 'GSE900',
        features: ['p2'],
        attributes: ['sex'],
        stage: true,
      });
      expect(data.matrices[0]?.samples?.[0]?.attributes).toEqual([{ key: 'sex', value: 'F' }]);
      const target = { canvasId: data.staged?.canvasId ?? '' };
      const sql = 'SELECT ch1_treatment, ch1_sex FROM gse900_samples ORDER BY gsm LIMIT 1';
      expect(await canvas.rows(target, sql)).toEqual([{ ch1_treatment: 'drug', ch1_sex: 'F' }]);
    });

    it('puts a narrowed load beside the full one, under a name of its own', async () => {
      serveFour();
      const caller = testContext();
      const whole = await getExpression({ study: 'GSE900', stage: true }, { caller });
      const canvas_id = whole.data.staged?.canvasId ?? '';
      const narrowed = await getExpression(
        { study: 'GSE900', genes: ['TP53'], samples: ['GSM901', 'GSM903'], stage: true, canvas_id },
        { caller },
      );
      // The rows come back as well as going into the table.
      expect(valuesOf(narrowed.data)).toEqual([
        [1, 3],
        [10, 60],
      ]);
      const names = narrowed.data.staged?.tables.map(({ name }) => name) ?? [];
      expect(names).toEqual([
        'gse900_samples',
        expect.stringMatching(/^gse900_gpl1_[0-9a-f]{6}_wide$/),
        expect.stringMatching(/^gse900_gpl1_[0-9a-f]{6}$/),
      ]);
      expect(narrowed.data.staged?.replaced).toEqual(['gse900_samples']);
      const sql = `SELECT * FROM ${names[1]} ORDER BY feature_id`;
      expect(await canvas.rows({ canvasId: canvas_id }, sql)).toEqual([
        { feature_id: 'p1', gene_id: '7157', symbol: 'TP53', GSM901: 1, GSM903: 3 },
        { feature_id: 'p2', gene_id: '7157', symbol: 'TP53', GSM901: 10, GSM903: 60 },
      ]);
      const count = 'SELECT count(*) AS n FROM gse900_gpl1_wide';
      expect(await canvas.rows({ canvasId: canvas_id }, count)).toEqual([{ n: '4' }]);
      // The samples table holds the whole study, whatever was selected.
      const samples = 'SELECT count(*) AS n FROM gse900_samples';
      expect(await canvas.rows({ canvasId: canvas_id }, samples)).toEqual([{ n: '4' }]);
    });

    it('puts two studies on one canvas, with the library sizes of the counts', async () => {
      serveFour();
      const caller = testContext();
      const first = await getExpression({ study: 'GSE900', stage: true }, { caller });
      const canvas_id = first.data.staged?.canvasId ?? '';
      serveSequenced();
      const second = await getExpression({ study: 'GSE905', stage: true, canvas_id }, { caller });
      expect(second.data.staged).toMatchObject({ canvasId: canvas_id, replaced: [] });
      expect(await canvas.names({ canvasId: canvas_id })).toEqual([
        'gse900_gpl1',
        'gse900_gpl1_wide',
        'gse900_samples',
        'gse905_samples',
        'gse905_totals',
        'gse905_tpm',
        'gse905_tpm_wide',
      ]);
      const target = { canvasId: canvas_id };
      expect(await canvas.rows(target, 'SELECT * FROM gse905_totals ORDER BY gsm')).toEqual([
        { gsm: 'GSM951', column_total: 135 },
        { gsm: 'GSM952', column_total: 50 },
      ]);
      expect(await canvas.rows(target, 'SELECT * FROM gse905_tpm_wide ORDER BY symbol')).toEqual([
        { feature_id: '2064', gene_id: '2064', symbol: 'ERBB2', GSM951: 3, GSM952: 4 },
        { feature_id: '7157', gene_id: '7157', symbol: 'TP53', GSM951: 12.5, GSM952: 0 },
      ]);
    });

    it('stages the matrix that was read when another one fails', async () => {
      serveTwoPlatforms();
      const second = four.slice(2).map((sample) => ({ ...sample, platform: 'GPL2' }));
      const text = matrixWithValues('GSE900', second, [['m1', 40, 60]], {
        listed: four.map(({ gsm }) => gsm),
      });
      ncbi.file(matrixPath('GSE900', 'GPL2'), [gz(text), status(503)]);
      const { data } = await getExpression({ study: 'GSE900', stage: true });
      expect(data.matrices.map(({ status: state }) => state)).toEqual(['read', 'failed']);
      expect(data.staged?.tables.map(({ name }) => name)).toEqual([
        'gse900_samples',
        'gse900_gpl1_wide',
        'gse900_gpl1',
      ]);
    });

    it('says so when no row was found to load', async () => {
      serveFour();
      serveSubmitterTable(ncbi, 'GPL1', ['GENE_SYMBOL'], [['p1', 'TP53']]);
      serveGeneNames(ncbi, ['ALB'], [{ id: '213', symbol: 'ALB' }]);
      const { data } = await getExpression({ study: 'GSE900', genes: ['ALB'], stage: true });
      expect(data.staged?.tables.map(({ name }) => name)).toEqual(['gse900_samples']);
      expect(data.notice).toContain(
        'No row was found in the matrix of GPL1, so none was staged from it.',
      );
    });

    it('stops at 40 million values, and a selection gets under that', async () => {
      const samples = four.slice(0, 2);
      serveFour({ samples });
      const text = matrixWithValues('GSE900', samples, [['p1', 1, 2]], { rowCount: 20_000_001 });
      ncbi.file(matrixPath('GSE900'), gz(text));
      const whole = await getExpression({ study: 'GSE900', stage: true });
      const hint = 'Narrow the load with genes, where, or samples, or download the file';
      expectFailure(whole, JsonRpcErrorCode.ValidationError, 'stage_too_large', hint);
      expect(whole.failure?.data).toMatchObject({ values: 40_000_002, samples: 2 });
      expect(whole.failure?.message).toContain('40,000,002 values for 2 samples');
      expect(whole.failure?.message).toContain(matrixPath('GSE900'));
      const one = await getExpression({ study: 'GSE900', stage: true, samples: ['GSM901'] });
      expect(one.data.staged?.tables).toHaveLength(3);
      const gene = await getExpression({ study: 'GSE900', stage: true, genes: ['TP53'] });
      expect(gene.data.staged?.tables).toHaveLength(3);
    });

    it('stops at 8,000 samples', async () => {
      const samples = Array.from({ length: 8001 }, (_, n) => ({ gsm: `GSM${10_001 + n}` }));
      serveFour({ samples, values: { GPL1: [['p1', ...samples.map(() => 1)]] } });
      const answer = await getExpression({ study: 'GSE900', stage: true });
      const hint = 'Narrow the load with genes, where, or samples';
      expectFailure(answer, JsonRpcErrorCode.ValidationError, 'stage_too_large', hint);
      expect(answer.failure?.data).toMatchObject({ values: 8001, samples: 8001 });
    });

    it('of a matrix of genotypes says what it holds, and loads the samples alone', async () => {
      serveFour({ values: { GPL1: [['p1', 'AA', 'AB', 'BB', 'NoCall']] } });
      const { data } = await getExpression({ study: 'GSE900', stage: true });
      expect(data.matrices).toMatchObject([{ status: 'not_numeric', features: [] }]);
      expect(data.gaps).toEqual([]);
      expect(data.staged?.tables.map(({ name }) => name)).toEqual(['gse900_samples']);
    });

    it('refuses a canvas that is gone before it asks NCBI anything', async () => {
      const answer = await getExpression({ study: 'GSE900', stage: true, canvas_id: 'abcdefghij' });
      const hint = 'without canvas_id to get a new canvas';
      expectFailure(answer, JsonRpcErrorCode.NotFound, 'canvas_not_found', hint);
      expect(ncbi.requests()).toHaveLength(0);
    });
  });

  describe('on a deployment whose canvases are all taken', () => {
    useCanvas({ maxCanvasesPerTenant: 1 });

    it('says to pass a canvas_id or leave stage out', async () => {
      serveFour();
      await getExpression({ study: 'GSE900', stage: true });
      const answer = await getExpression({ study: 'GSE900', stage: true });
      const hint = 'Pass a canvas_id you already hold, or call again without stage.';
      expectFailure(answer, JsonRpcErrorCode.RateLimited, 'canvas_capacity_exhausted', hint);
    });
  });

  it('is refused at once on a deployment without SQL tables', async () => {
    const answer = await getExpression({ study: 'GSE900', genes: ['TP53'], stage: true });
    // Without rows named, the next call would fail with `nothing_requested`, whose recovery offers stage.
    const hint = 'Call again without stage, and name the rows to read in genes or features.';
    expectFailure(answer, JsonRpcErrorCode.ServiceUnavailable, 'canvas_unavailable', hint);
    expect(ncbi.requests()).toHaveLength(0);
  });

  it('is what canvas_id is for: without it the ID is not used, and the notice says so', async () => {
    serveFour();
    const { data } = await getExpression({
      study: 'GSE900',
      features: ['p4'],
      canvas_id: 'abcdefghij',
    });
    expect(data.notice).toBe('canvas_id was not used, since stage is not true.');
    expect(data).not.toHaveProperty('staged');
  });
});

describe('text a submitter wrote', () => {
  it('stays in its place on the page and is returned as written', async () => {
    const value = 'a | b \\| c <b>x</b> ![i](https://evil.example/i.png)';
    const title = '[click](https://evil.example) | row';
    const definition = 'ratio </b> [see](https://evil.example/d) | ch2/ch1';
    const hidden = `in${String.fromCodePoint(0x200b)}visible${String.fromCodePoint(0x2028)}line`;
    const id = 'pro|be [x](https://evil.example/p)';
    serveFour({
      samples: [
        {
          gsm: 'GSM901',
          title,
          characteristics: [`__proto__: ${value}`, 'a|b\\: 1'],
          processing: ['# Heading', '> quote ![p](https://evil.example/q)'],
        },
        { gsm: 'GSM902', title: hidden, characteristics: ['__proto__: plain', 'a|b\\: 2'] },
      ],
      values: { GPL1: [[id, 1, 2]] },
      definitions: [`VALUE = ${definition}`],
    });
    const {
      data,
      text,
      rows: rowsOf,
    } = await getExpression({
      study: 'GSE900',
      features: [id],
      group_by: ['__proto__'],
      include_values: true,
    });
    const [matrix] = data.matrices;
    expect(matrix?.samples?.map((sample) => sample.title)).toEqual([title, hidden]);
    expect(matrix?.samples?.[0]?.attributes).toEqual([
      { key: '__proto__', value },
      { key: 'a|b\\', value: '1' },
    ]);
    expect(matrix?.groups?.map(({ name }) => name).toSorted()).toEqual([value, 'plain'].toSorted());
    expect(matrix?.columnDefinitions?.columns.at(-1)?.definition).toBe(definition);
    expect(matrix?.features[0]?.featureId).toBe(id);
    expect(matrix?.dataProcessing?.[0]?.lines).toHaveLength(2);
    // One line a sample, with as many cells as the header has.
    const cells = (row = '') => row.split(/(?<!\\)\|/).length;
    const header = text.split('\n').find((line) => line.startsWith('| Sample | Title |'));
    expect(rowsOf('GSM901').map(cells)).toEqual([cells(header)]);
    expect(rowsOf('GSM902').map(cells)).toEqual([cells(header)]);
    // Inside a code span nothing is live, so what is left has to be escaped.
    const live = text.replace(/`[^`\n]*`/g, '');
    expect(live).not.toMatch(/(?<!\\)\]\(https:\/\/evil/);
    expect(live).not.toMatch(/(?<!\\)<\/?b>/);
    expect(live).not.toMatch(/^(?:> )?(?:- )?# Heading/m);
  });
});

describe('a host that does not answer', () => {
  it('costs the link to GEO2R when it is the search index, and genes are still found', async () => {
    serveAlzheimer();
    serveGeneNames(ncbi, ['TP53'], [TP53], '9606');
    ncbi.eutils('esummary', {}, [status(500)]);
    const { data } = await getExpression({ study: 'GSE1297', genes: ['TP53'] });
    // The matrix header names one organism, by its number, which stands in for the summary.
    expect(data.matrices[0]?.organisms).toEqual(['taxonomy ID 9606']);
    expect(featuresOf(data)).toEqual(['201746_at', '211300_s_at']);
    expect(data).not.toHaveProperty('geo2rUrl');
    expect(data.gaps.map(({ part }) => part)).toEqual(
      expect.arrayContaining(['platform organisms', 'GEO2R link']),
    );
  });

  it('is an error when it is the gene service, for an organism with no table to use instead', async () => {
    serveTwoPlatforms();
    ncbi.datasets(genePath(['TP53'], 'Mus musculus'), status(503));
    const only = { study: 'GSE900', genes: ['TP53'], platform: 'GPL2' };
    const answer = await getExpression(only);
    expectFailure(answer, JsonRpcErrorCode.ServiceUnavailable, 'upstream_unavailable', RETRY);
    // Rows asked for by ID do not depend on it.
    const { data } = await getExpression({ ...only, features: ['m1'] });
    expect(featuresOf(data)).toEqual(['m1']);
    expect(reasonsOf(data)).toEqual([['TP53', 'not_checked']]);
    expect(data.gaps.map(({ part }) => part)).toEqual(['genes of Mus musculus']);
  });

  it('is named with the date of the older table that human genes were read from instead', async () => {
    serveFour();
    ncbi.datasets(genePath(['TP53']), status(503));
    ncbi.file(HUMAN_TABLE_PATH, gz(fixtureText('genes/human-gene-table.tsv')));
    const { data } = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expect(featuresOf(data)).toEqual(['p1', 'p2']);
    expect(data.gaps[0]?.reason).toContain("NCBI's human gene table of 2026-10-03 instead.");
  });

  it('passes on how long to wait when NCBI limits requests', async () => {
    serveFour();
    const text = matrixWithValues('GSE900', four, rows);
    ncbi.file(matrixPath('GSE900'), [gz(text), status(429, { 'retry-after': '45' })]);
    const answer = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expectFailure(answer, JsonRpcErrorCode.RateLimited, 'rate_limited', 'seconds in retryAfter');
    expect(answer.failure?.data.retryAfter).toBe(45);
  });

  it('ends the call when the only matrix never arrives', async () => {
    serveFour();
    const text = matrixWithValues('GSE900', four, rows);
    const { reply, untilAsked } = stall();
    ncbi.file(matrixPath('GSE900'), [gz(text), reply]);
    const answer = callTool(getExpressionTool, { study: 'GSE900', genes: ['TP53'] });
    await untilAsked();
    await clock.advance(START.getTime() + 50_000 - Date.now());
    const hint = 'Repeat the same call, since NCBI is often slow for only a moment.';
    expectFailure(await answer, JsonRpcErrorCode.Timeout, 'call_timed_out', hint);
  });

  it('is not asked again once the caller has cancelled', async () => {
    serveFour();
    const text = matrixWithValues('GSE900', four, rows);
    const { reply, untilAsked } = stall();
    ncbi.file(matrixPath('GSE900'), [gz(text), reply]);
    const caller = new AbortController();
    const input = { study: 'GSE900', genes: ['TP53'] };
    const answer = callTool(getExpressionTool, input, { signal: caller.signal });
    await untilAsked();
    const sent = ncbi.requests().length;
    caller.abort(new Error('The user stopped it.'));
    expect((await clock.settle(answer)).failure).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
    });
    await clock.advance(10_000);
    expect(ncbi.requests()).toHaveLength(sent);
  });
});

describe('failures', () => {
  it('asks for genes, features, or stage when none is given, or all are blank', async () => {
    const hint = 'Pass genes or features to read values, or stage: true';
    for (const input of [{}, { genes: [], features: [''] }, { genes: [' '], stage: false }]) {
      const answer = await getExpression({ study: 'GSE900', ...input });
      expectFailure(answer, JsonRpcErrorCode.ValidationError, 'nothing_requested', hint);
    }
    expect(ncbi.requests()).toHaveLength(0);
  });

  it.each([
    [{ study: 'GSM901' }, '"GSM901" is not a GSE accession.'],
    [{ study: 'GSE900', samples: ['GSM901', 'GSE900'] }, '"GSE900" is not a GSM accession.'],
    [{ study: 'GSE900', platform: 'HG-U133A' }, '"HG-U133A" is not a GPL accession.'],
    [
      { study: 'GSE900', groups: [{ name: 'a', samples: ['liver 1'] }] },
      '"liver 1" is not a GSM accession.',
    ],
  ])('refuses %j', async (input, message) => {
    const answer = await getExpression({ genes: ['TP53'], ...input });
    const hint = 'study takes a GSE, samples and groups take GSMs, and platform takes a GPL';
    expectFailure(answer, JsonRpcErrorCode.ValidationError, 'invalid_accession', hint);
    expect(answer.failure?.message).toBe(message);
    expect(ncbi.requests()).toHaveLength(0);
  });

  it.each([
    ['private', 'accession_private', 'on the date in the message', 'Jun 17, 2029'],
    ['deleted', 'accession_deleted', "using the paper's PMID", 'Jul 22, 2024'],
    ['not-found', 'accession_not_found', 'Check the digits', 'Could not find'],
  ] as const)('of a study that is %s name it', async (page, reason, hint, inMessage) => {
    servePage(page, 'GSE900');
    ncbi.missing(matrixFolder('GSE900'));
    ncbi.missing(countPath('GSE900'));
    ncbi.eutils('esummary', {}, summaries([]));
    const answer = await getExpression({ study: 'GSE900', genes: ['TP53'] });
    expectFailure(answer, JsonRpcErrorCode.NotFound, reason, hint);
    expect(answer.failure?.message).toContain(inMessage);
  });

  it.each([
    ['genes', 501, 500],
    ['features', 501, 500],
    ['samples', 1001, 1000],
  ])('refuses %s over the most it takes', async (field, count, most) => {
    const list = Array.from({ length: count }, (_, n) => `GSM${n}`);
    const { failure } = await getExpression({ study: 'GSE900', [field]: list });
    expect(failure?.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure?.message).toContain(String(most));
  });
});

describe('a row ID as people paste it', () => {
  it('is found with spaces around it', async () => {
    serveFour();
    const { data } = await getExpression({ study: 'GSE900', features: [' p1 ', 'p9 '] });
    expect(featuresOf(data)).toEqual(['p1']);
    expect(reasonsOf(data)).toEqual([['p9 ', 'unknown_feature']]);
  });
});

describe('names of genes as people paste them', () => {
  it('get the way to write a Greek letter when NCBI does not know the name', async () => {
    serveFour();
    serveAnnotation(ncbi, 'GPL1', [['p1', '3553', 'IL1B']]);
    serveGeneNames(ncbi, ['IL-1beta', 'FOO9'], []);
    const { data } = await getExpression({ study: 'GSE900', genes: ['IL-1β', 'FOO9'] });
    expect(reasonsOf(data)).toEqual([
      ['IL-1β', 'unknown_gene'],
      ['FOO9', 'unknown_gene'],
    ]);
    expect(data.notice).toContain(
      'For IL-1β pass the official symbol: most write a Greek letter as a Latin one, such as IL1B.',
    );
  });

  it('are found with a curly quote or another kind of hyphen, as the plain name is', async () => {
    serveFour();
    const il6: GeneSpec = { id: '3569', symbol: 'IL6', synonyms: ['IL-6', "IL6'"] };
    serveAnnotation(ncbi, 'GPL1', [['p1', '3569', 'IL6']]);
    serveGeneNames(ncbi, ['IL-6'], [il6]);
    // A quote does not fit the address of a lookup by name, so Entrez is asked for it.
    ncbi.eutils('esearch', { db: 'gene' }, found(['3569']));
    serveGeneIds(ncbi, ['3569'], [il6]);
    for (const name of ['IL-6', 'IL–6', 'IL‑6', "IL6'", 'IL6’']) {
      const { data } = await getExpression({ study: 'GSE900', genes: [name] });
      expect(featuresOf(data), name).toEqual(['p1']);
    }
  });
});

describe('the files behind an answer', () => {
  it('leave the raw counts alone when no library size is shown', async () => {
    serveSequenced();
    await getExpression({ study: 'GSE905', genes: ['TP53'], include_values: false });
    const raw = ncbi
      .requests('static')
      .filter(({ method, path }) => method === 'GET' && path === countPath('GSE905'));
    // Its first line is read to know its samples.
    expect(raw.map(({ headers }) => headers.has('range'))).toEqual([true]);
  });
});
