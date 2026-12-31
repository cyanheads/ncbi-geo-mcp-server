/**
 * @fileoverview Tests for microRNAs in `genes` of `ncbigeo_get_expression`: which rows measure one, beside genes and by the names of real platforms, why one has no row, and the column they get in SQL.
 * @module tests/tools/expression-micrornas.test
 */

import { describe, expect, it } from 'vitest';
import { getExpressionTool } from '@/mcp-server/tools/definitions/get-expression.tool.js';
import { useCanvas } from '../helpers/canvas.js';
import {
  type ArrayStudySpec,
  ERBB2,
  genePath,
  HUMAN_TABLE_PATH,
  MIR21,
  serveAnnotation,
  serveArrays,
  serveCounts,
  serveGeneNames,
  serveNoAnnotation,
  serveSubmitterTable,
  TP53,
} from '../helpers/expression-data.js';
import { START, useFakeClock } from '../helpers/fake-clock.js';
import { gz, lines } from '../helpers/fixtures.js';
import { stalled, status, useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';
import { callTool } from '../helpers/tool-calls.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();

type Input = Parameters<typeof callTool<typeof getExpressionTool>>[1];
const getExpression = (input: Omit<Input, 'study'>) =>
  clock.settle(callTool(getExpressionTool, { study: 'GSE900', ...input }));
type Data = Awaited<ReturnType<typeof getExpression>>['data'];

/** GSE900, made up: two samples on GPL1 with a row for each ID, whose values are its place. */
function serveRows(ids: readonly string[], study: Partial<ArrayStudySpec> = {}): void {
  const samples = [{ gsm: 'GSM901' }, { gsm: 'GSM902' }];
  const values = { GPL1: ids.map((id, place): [string, number, number] => [id, place, place]) };
  serveArrays(ncbi, { gse: 'GSE900', samples, values, ...study });
}

/** GSE900 on a platform whose only table is the submitter's, with every row of it in the matrix. */
function serveTable(columns: readonly string[], ...rows: string[][]): void {
  serveRows(rows.map(([id = '']) => id));
  serveNoAnnotation(ncbi, 'GPL1');
  serveSubmitterTable(ncbi, 'GPL1', columns, rows);
}

const features = ({ matrices }: Data) => matrices.flatMap((matrix) => matrix.features);
const rowsOf = (data: Data) =>
  features(data).map(({ featureId, matched }) => [
    featureId,
    ...matched.map(({ input, as, via }) => `${input}: ${as}, ${via}`),
  ]);
const unresolvedOf = ({ unresolved }: Data) =>
  unresolved.map(({ input, reason, nearNames = [] }) => [input, reason, ...nearNames]);

/** GPL21263 and GPL18058: names of three species, and accessions. */
const toray = [
  ['147506', 'hsa-miR-21-5p', 'mmu-miR-21-5p', 'rno-miR-21', 'MIMAT0000076'],
  ['147507', 'hsa-miR-21-3p', '', '', 'MIMAT0004494'],
  ['147508', 'hsa-miR-155-5p', 'mmu-miR-155-5p', '', 'MIMAT0000646'],
];
const serveToray = () =>
  serveTable(['Human_miRNA', 'Mouse_miRNA', 'Rat_miRNA', 'miRNA_ID'], ...toray);

describe('a microRNA', () => {
  it('is found by its name in the table, and no gene is looked up', async () => {
    serveToray();
    const { data, text } = await getExpression({ genes: ['hsa-miR-21-5p'] });
    expect(features(data)).toMatchObject([
      {
        featureId: '147506',
        genes: [],
        microRNAs: ['hsa-miR-21-5p', 'mmu-miR-21-5p', 'rno-miR-21'],
        matched: [{ input: 'hsa-miR-21-5p', as: 'mirna', via: 'mirna' }],
        values: [0, 0],
      },
    ]);
    expect(data).toMatchObject({ unresolved: [], gaps: [] });
    expect(ncbi.requests('datasets')).toEqual([]);
    expect(text).toContain(
      '| `147506` | none named | hsa-miR-21-5p, mmu-miR-21-5p, rno-miR-21 | hsa-miR-21-5p, read as mirna, via mirna |',
    );
    expect(text).toContain('| 147506 (hsa-miR-21-5p, mmu-miR-21-5p, rno-miR-21) |');
  });

  it('has one row for all the ways to write it, its accession among them', async () => {
    serveToray();
    const genes = ['HSA-MIR-21-5P', 'mimat0000076', 'hsa-mir-21-5p', ' hsa-miR-21-5p '];
    const { data } = await getExpression({ genes });
    expect(rowsOf(data)).toEqual([
      [
        '147506',
        'HSA-MIR-21-5P: mirna, mirna',
        'mimat0000076: mirna, mirna',
        'hsa-mir-21-5p: mirna, mirna',
        'hsa-miR-21-5p: mirna, mirna',
      ],
    ]);
    expect(data.matrices[0]?.totalFeatures).toBe(1);
  });

  it('has every row that measures it, which the notice counts by the name asked for', async () => {
    serveTable(['miRNA'], ['a', 'hsa-miR-21-5p'], ['b', 'hsa-miR-22-3p'], ['c', 'hsa-miR-21-5p']);
    const { data } = await getExpression({ genes: ['hsa-miR-21-5p'] });
    expect(rowsOf(data).map(([id]) => id)).toEqual(['a', 'c']);
    expect(data.notice).toBe('hsa-miR-21-5p has 2 rows.');
  });

  it('names the row that features asks for', async () => {
    serveToray();
    const { data } = await getExpression({ features: ['147507'] });
    expect(features(data)).toMatchObject([{ genes: [], microRNAs: ['hsa-miR-21-3p'] }]);
  });

  it("is found in the submitter's table when NCBI has annotated the platform without it", async () => {
    serveRows(['p1', 'p2']);
    serveAnnotation(ncbi, 'GPL1', [
      ['p1', '7157', 'TP53'],
      ['p2', '', ''],
    ]);
    serveSubmitterTable(
      ncbi,
      'GPL1',
      ['NAME'],
      [
        ['p1', 'TP53'],
        ['p2', 'hsa-miR-21-5p'],
      ],
    );
    const { data } = await getExpression({ genes: ['hsa-miR-21-5p'] });
    expect(features(data)).toMatchObject([{ featureId: 'p2', microRNAs: ['hsa-miR-21-5p'] }]);
    expect(data.matrices[0]?.annotation.map(({ source }) => source)).toEqual(['ncbi', 'submitter']);
  });
});

describe('microRNAs and genes in one list', () => {
  const genes = ['TP53', 'hsa-miR-21-5p', 'MIMAT0000076', 'HER2', 'hsa-miR-155-5p'];
  const looked = () => serveGeneNames(ncbi, ['TP53', 'HER2'], [TP53, ERBB2]);

  it('are found side by side on a platform that has both', async () => {
    looked();
    serveTable(
      ['GENE_SYMBOL', 'miRNA_ID', 'Accession'],
      ['g1', 'ERBB2', '', ''],
      ['m1', '', 'hsa-miR-21-5p', 'MIMAT0000076'],
      ['g2', 'TP53', '', ''],
      ['m2', '', 'hsa-miR-155-5p', 'MIMAT0000646'],
    );
    const { data, text } = await getExpression({ genes });
    expect(rowsOf(data)).toEqual([
      ['g2', 'TP53: symbol, symbol'],
      ['m1', 'hsa-miR-21-5p: mirna, mirna', 'MIMAT0000076: mirna, mirna'],
      ['g1', 'HER2: alias, symbol'],
      ['m2', 'hsa-miR-155-5p: mirna, mirna'],
    ]);
    expect(features(data).map((row) => [row.genes, row.microRNAs])).toEqual([
      [[{ geneId: '7157', symbol: 'TP53' }], undefined],
      [[], ['hsa-miR-21-5p']],
      [[{ geneId: '2064', symbol: 'ERBB2' }], undefined],
      [[], ['hsa-miR-155-5p']],
    ]);
    expect(text).toContain(
      '| `g2` | TP53 (7157) | none named | TP53, read as symbol, via symbol |',
    );
    expect(data.unresolved).toEqual([]);
  });

  it('leave the microRNAs without a row on a platform of genes, with row IDs to look among', async () => {
    looked();
    serveTable(['GENE_SYMBOL'], ['g1', 'ERBB2'], ['g2', 'TP53']);
    const { data } = await getExpression({ genes });
    expect(rowsOf(data).map(([id]) => id)).toEqual(['g2', 'g1']);
    expect(unresolvedOf(data)).toEqual([
      ['hsa-miR-21-5p', 'platform_not_annotated'],
      ['MIMAT0000076', 'platform_not_annotated'],
      ['hsa-miR-155-5p', 'platform_not_annotated'],
    ]);
    expect(data.matrices[0]?.featureIdExamples).toEqual(['g1', 'g2']);
  });

  it('leave the genes without a row on a platform of microRNAs', async () => {
    looked();
    serveToray();
    const { data } = await getExpression({ genes });
    expect(rowsOf(data).map(([id]) => id)).toEqual(['147506', '147508']);
    expect(unresolvedOf(data)).toEqual([
      ['TP53', 'platform_not_annotated'],
      ['HER2', 'platform_not_annotated'],
    ]);
  });
});

describe('what a platform gave before microRNAs were read', () => {
  /** Rows of GPL8179. Its SYMBOL column holds the row's own ID. */
  const illumina = [
    ['ILMN_3167371', 'ILMN_3167371', 'hsa-miR-21', 'hsa-miR-21', 'hsa-miR-21'],
    ['ILMN_3167971', 'ILMN_3167971', 'hsa-let-7a', 'hsa-let-7a', 'hsa-let-7a'],
    ['ILMN_3168410', 'ILMN_3168410', 'hsa-miR-425*', 'hsa-miR-425*', 'hsa-miR-425'],
  ];

  it('stays on GPL8179: rows, their genes with the Gene ID, and what ties them', async () => {
    serveTable(['SYMBOL', 'ILMN_Gene', 'miRNA_ID', 'OriginalMatureName'], ...illumina);
    serveGeneNames(ncbi, ['hsa-miR-21', 'hsa-let-7a', 'MIR21'], [MIR21]);
    const { data } = await getExpression({ genes: ['hsa-miR-21', 'hsa-let-7a', 'MIR21'] });
    expect(features(data)).toMatchObject([
      {
        featureId: 'ILMN_3167371',
        genes: [
          { geneId: '406991', symbol: 'MIR21' },
          { symbol: 'ILMN_3167371' },
          { symbol: 'hsa-miR-21' },
        ],
        matched: [
          { input: 'hsa-miR-21', as: 'alias', via: 'alias' },
          { input: 'MIR21', as: 'symbol', via: 'alias' },
        ],
        microRNAs: ['hsa-miR-21'],
      },
      {
        featureId: 'ILMN_3167971',
        genes: [{ symbol: 'ILMN_3167971' }, { symbol: 'hsa-let-7a' }],
        matched: [{ input: 'hsa-let-7a', as: 'symbol', via: 'symbol' }],
        microRNAs: ['hsa-let-7a'],
      },
    ]);
    expect(data).toMatchObject({ unresolved: [], gaps: [] });
  });

  it('stays where the row ID is the name, also one that the table has renamed since', async () => {
    // GPL18402, and GPL17982.
    serveTable(['miRNA'], ['hsa-miR-21-5p', 'hsa-miR-21-5p'], ['rno-miR-20b', 'rno-miR-20b-5p']);
    serveGeneNames(ncbi, ['rno-miR-20b'], []);
    const { data } = await getExpression({ genes: ['hsa-miR-21-5p', 'rno-miR-20b'] });
    expect(rowsOf(data)).toEqual([
      ['hsa-miR-21-5p', 'hsa-miR-21-5p: feature_id, feature_id'],
      ['rno-miR-20b', 'rno-miR-20b: feature_id, feature_id'],
    ]);
    expect(features(data)[1]?.microRNAs).toEqual(['rno-miR-20b-5p']);
  });

  it.each(['mir-21', 'hsa-mir-21', 'miR-21', 'MIR21'])(
    'stays for %s on a platform of genes',
    async (input) => {
      serveRows(['p1', 'p2']);
      serveAnnotation(ncbi, 'GPL1', [
        ['p1', '406991', 'MIR21'],
        ['p2', '7157', 'TP53'],
      ]);
      serveGeneNames(ncbi, [input], [MIR21]);
      const { data } = await getExpression({ genes: [input] });
      const as = input === 'MIR21' ? 'symbol' : 'alias';
      expect(rowsOf(data)).toEqual([['p1', `${input}: ${as}, gene_id`]]);
      expect(features(data)[0]).not.toHaveProperty('microRNAs');
      expect(ncbi.requests('viewer').filter(({ params }) => params.view === 'data')).toEqual([]);
    },
  );
});

describe('a stem-loop', () => {
  /** Rows of GPL16384, whose columns name the stem-loop in every row. */
  const affymetrix = [
    ['hsa-miR-21_st', 'hsa-mir-21'],
    ['hsa-miR-21-star_st', 'hsa-mir-21'],
    ['hp_hsa-mir-21_st', 'hsa-mir-21'],
  ];

  it('is a gene first, and then has the row of its own name, never that of the mature one', async () => {
    serveTable(['miRNA_ID_LIST'], ...affymetrix);
    const genes = ['hsa-mir-21', 'hsa-miR-21', 'hsa-miR-21*', 'hsa-miR-21-star'];
    serveGeneNames(ncbi, ['hsa-mir-21', 'hsa-miR-21'], [MIR21]);
    const { data } = await getExpression({ genes });
    expect(rowsOf(data)).toEqual([
      ['hp_hsa-mir-21_st', 'hsa-mir-21: mirna, mirna'],
      ['hsa-miR-21_st', 'hsa-miR-21: mirna, mirna'],
      ['hsa-miR-21-star_st', 'hsa-miR-21*: mirna, mirna', 'hsa-miR-21-star: mirna, mirna'],
    ]);
    // Many callers write it for the mature one, whose values are other values.
    expect(data.notice).toBe(
      'hsa-mir-21 is the stem-loop. For its mature microRNAs pass hsa-miR-21, hsa-miR-21*.',
    );
  });

  it('is not explained where it was asked for by its accession, or the platform has no mature one', async () => {
    serveTable(['Name', 'ID'], ['a', 'hsa-mir-21', 'MI0000077'], ['b', 'hsa-miR-22-3p', '']);
    serveGeneNames(ncbi, ['hsa-mir-21'], [MIR21]);
    const { data } = await getExpression({ genes: ['hsa-mir-21', 'MI0000077'] });
    expect(rowsOf(data)).toEqual([['a', 'hsa-mir-21: mirna, mirna', 'MI0000077: mirna, mirna']]);
    expect(data.notice).toBeUndefined();
  });

  it('has the names of its mature microRNAs listed where the platform has those alone', async () => {
    serveToray();
    serveGeneNames(ncbi, ['hsa-mir-21', 'HSA-MIR-21', 'miR-21'], [MIR21]);
    const { data } = await getExpression({ genes: ['hsa-mir-21', 'HSA-MIR-21', 'miR-21'] });
    const strands = ['hsa-miR-21-5p', 'hsa-miR-21-3p'];
    expect(unresolvedOf(data)).toEqual([
      ['hsa-mir-21', 'platform_not_annotated', ...strands],
      ['HSA-MIR-21', 'platform_not_annotated', ...strands],
      [
        'miR-21',
        'platform_not_annotated',
        ...strands.with(1, 'mmu-miR-21-5p'),
        'rno-miR-21',
        strands[1],
      ],
    ]);
  });
});

describe('a microRNA without a row', () => {
  it('has those that can be it listed, and the gene of its stem-loop, on both surfaces', async () => {
    serveToray();
    serveGeneNames(ncbi, ['hsa-miR-21', 'mmu-miR-155'], [MIR21]);
    const { data, text } = await getExpression({ genes: ['hsa-miR-21', 'mmu-miR-155'] });
    expect(data.unresolved).toMatchObject([
      {
        input: 'hsa-miR-21',
        platform: 'GPL1',
        reason: 'ambiguous',
        candidates: [{ geneId: '406991', symbol: 'MIR21' }],
        nearNames: ['hsa-miR-21-5p', 'hsa-miR-21-3p'],
      },
      { input: 'mmu-miR-155', reason: 'ambiguous', nearNames: ['mmu-miR-155-5p'] },
    ]);
    expect(features(data)).toEqual([]);
    expect(text).toContain('| Input | Platform | Reason | Candidates | Near names |');
    expect(text).toContain(
      '| `hsa-miR-21` | GPL1 | ambiguous | MIR21 (406991), taxonomy ID 9606, microRNA 21 | hsa-miR-21-5p, hsa-miR-21-3p |',
    );
  });

  it('is not measured when the table names others, or the matrix lacks its row', async () => {
    serveRows(['a']);
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(
      ncbi,
      'GPL1',
      ['miRNA'],
      [
        ['a', 'hsa-miR-22-3p'],
        ['b', 'hsa-miR-21-5p'],
      ],
    );
    const { data } = await getExpression({ genes: ['hsa-miR-155-5p', 'hsa-miR-21-5p'] });
    expect(unresolvedOf(data)).toEqual([
      ['hsa-miR-155-5p', 'not_measured'],
      ['hsa-miR-21-5p', 'not_measured'],
    ]);
    expect(data.notice).toBe(
      'The matrix of GPL1 has no row for hsa-miR-155-5p, hsa-miR-21-5p, which is not zero expression.',
    );
  });

  it('is not known to be missing when its accession is given and the table has names alone', async () => {
    serveTable(['miRNA'], ['a', 'hsa-miR-21-5p']);
    const { data } = await getExpression({ genes: ['MIMAT0000076'] });
    expect(unresolvedOf(data)).toEqual([['MIMAT0000076', 'platform_not_annotated']]);
    expect(data.matrices[0]?.featureIdExamples).toEqual(['a']);
  });

  it('is not checked while the table that could have it is down', async () => {
    serveRows(['a']);
    serveNoAnnotation(ncbi, 'GPL1');
    ncbi.missing('platforms/GPLnnn/GPL1/soft/GPL1_family.soft.gz');
    ncbi.viewer({ acc: 'GPL1', view: 'data' }, status(503));
    const { data } = await getExpression({ genes: ['hsa-miR-21-5p'] });
    expect(unresolvedOf(data)).toEqual([['hsa-miR-21-5p', 'not_checked']]);
    expect(data.gaps).toMatchObject([{ part: "the submitter's gene table of GPL1" }]);
  });

  it('has the row of its gene on a platform of genes when it is given without a strand', async () => {
    serveRows(['p1']);
    serveAnnotation(ncbi, 'GPL1', [['p1', '406991', 'MIR21']]);
    serveSubmitterTable(ncbi, 'GPL1', ['GENE_SYMBOL'], [['p1', 'MIR21']]);
    serveGeneNames(ncbi, ['hsa-miR-21'], [MIR21]);
    const { data } = await getExpression({ genes: ['hsa-miR-21', 'hsa-miR-21-5p'] });
    expect(rowsOf(data)).toEqual([['p1', 'hsa-miR-21: alias, gene_id']]);
    expect(unresolvedOf(data)).toEqual([['hsa-miR-21-5p', 'platform_not_annotated']]);
  });

  it("is in NCBI's counts by its gene alone, and never by its strand, which the notice says", async () => {
    const samples = ['GSM901', 'GSM902'].map((gsm) => ({ gsm, platform: 'GPL9' }));
    serveRows([], { samples, values: {} });
    const counts = [['406991', 3, 4] as const, ['7157', 5, 6] as const].map((row) => [...row]);
    serveCounts(ncbi, 'GSE900', ['GSM901', 'GSM902'], {
      norm_counts_TPM: counts as [string, number, number][],
      raw_counts: counts as [string, number, number][],
    });
    const table = lines(
      'GeneID\tSymbol\tDescription\tSynonyms\tGeneType\tEnsemblGeneID\tStatus',
      '406991\tMIR21\t\t\tncRNA\t\tactive',
      '7157\tTP53\t\t\tprotein-coding\t\tactive',
    );
    ncbi.file(HUMAN_TABLE_PATH, gz(table));
    serveGeneNames(ncbi, ['hsa-miR-21', 'TP53'], [MIR21, TP53]);
    const genes = ['hsa-miR-21', 'TP53', 'hsa-miR-21-5p', 'MIMAT0000076'];
    const { data } = await getExpression({ genes });
    expect(rowsOf(data)).toEqual([
      ['406991', 'hsa-miR-21: alias, gene_id'],
      ['7157', 'TP53: symbol, gene_id'],
    ]);
    expect(unresolvedOf(data)).toEqual([
      ['hsa-miR-21-5p', 'not_measured'],
      ['MIMAT0000076', 'not_measured'],
    ]);
    expect(data.notice).toBe(
      "NCBI's count matrix has no row for hsa-miR-21-5p, MIMAT0000076, which is not zero expression. NCBI's counts are of genes and have no mature microRNA. For the stem-loop pass its gene, such as MIR21 for hsa-miR-21-5p.",
    );
  });
});

describe('a gene service that does not answer', () => {
  it('fails no microRNA: the row is there, and the genes beside it are not checked', async () => {
    serveToray();
    ncbi.datasets(genePath(['hsa-miR-155', 'TP53']), status(503));
    ncbi.file(HUMAN_TABLE_PATH, status(503));
    const { data } = await getExpression({ genes: ['hsa-miR-21-5p', 'hsa-miR-155', 'TP53'] });
    expect(rowsOf(data)).toEqual([['147506', 'hsa-miR-21-5p: mirna, mirna']]);
    expect(unresolvedOf(data)).toEqual([
      ['hsa-miR-155', 'ambiguous', 'hsa-miR-155-5p'],
      ['TP53', 'not_checked'],
    ]);
    expect(data.gaps).toMatchObject([{ part: 'genes of Homo sapiens' }]);
  });

  it('leaves the microRNA the time to be read when it stalls', async () => {
    serveToray();
    ncbi.datasets(genePath(['hsa-miR-155']), stalled);
    ncbi.file(HUMAN_TABLE_PATH, stalled);
    const work = callTool(getExpressionTool, {
      study: 'GSE900',
      genes: ['hsa-miR-21-5p', 'hsa-miR-155'],
    });
    const { data } = await clock.settle(work, 20_000);
    expect(rowsOf(data).map(([id]) => id)).toEqual(['147506']);
    expect(data.gaps.map(({ part }) => part)).toEqual(['genes of Homo sapiens']);
    // The lookup ends 20 seconds into the call's 50.
    expect(Date.now() - START.getTime()).toBeLessThan(30_000);
    expect(data.gaps[0]?.reason).toBe('It took longer than the time this call keeps for it.');
  });
});

describe('a matrix in SQL', () => {
  const canvas = useCanvas();

  it('has a column of microRNAs when its rows measure any, in the table and the view', async () => {
    serveTable(
      ['Human_miRNA', 'SPOT_ID'],
      ['a', 'hsa-miR-21-5p', ''],
      ['b', '', 'control'],
      ['c', 'hsa-miR-199a-3p, hsa-miR-199b-3p', ''],
    );
    const { data } = await getExpression({ stage: true });
    const { canvasId = '', tables = [] } = data.staged ?? {};
    expect(tables.find(({ name }) => name === 'gse900_gpl1')?.description).toContain(
      'A feature with several genes or microRNAs has them joined with " /// ".',
    );
    const wide = 'SELECT * FROM gse900_gpl1_wide ORDER BY feature_id';
    const noGene = { gene_id: null, symbol: null };
    expect(await canvas.rows({ canvasId }, wide)).toEqual([
      { feature_id: 'a', ...noGene, microrna: 'hsa-miR-21-5p', GSM901: 0, GSM902: 0 },
      { feature_id: 'b', ...noGene, microrna: null, GSM901: 1, GSM902: 1 },
      {
        feature_id: 'c',
        ...noGene,
        microrna: 'hsa-miR-199a-3p /// hsa-miR-199b-3p',
        GSM901: 2,
        GSM902: 2,
      },
    ]);
    const long = "SELECT gsm, value FROM gse900_gpl1 WHERE microrna = 'hsa-miR-21-5p' ORDER BY gsm";
    expect(await canvas.rows({ canvasId }, long)).toEqual([
      { gsm: 'GSM901', value: 0 },
      { gsm: 'GSM902', value: 0 },
    ]);
  });

  it('has it for the rows of one microRNA too', async () => {
    serveToray();
    const { data } = await getExpression({ genes: ['hsa-miR-21-3p'], stage: true });
    const wide = data.staged?.tables.find(({ name }) => name.endsWith('_wide'))?.name;
    const sql = `SELECT feature_id, microrna FROM ${wide}`;
    expect(await canvas.rows({ canvasId: data.staged?.canvasId ?? '' }, sql)).toEqual([
      { feature_id: '147507', microrna: 'hsa-miR-21-3p' },
    ]);
  });

  it('has none when its rows measure genes', async () => {
    serveRows(['p1']);
    serveAnnotation(ncbi, 'GPL1', [['p1', '406991', 'MIR21']]);
    const { data } = await getExpression({ stage: true });
    const sql = 'SELECT * FROM gse900_gpl1_wide';
    expect(await canvas.rows({ canvasId: data.staged?.canvasId ?? '' }, sql)).toEqual([
      { feature_id: 'p1', gene_id: '406991', symbol: 'MIR21', GSM901: 0, GSM902: 0 },
    ]);
  });
});
