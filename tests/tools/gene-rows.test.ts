/**
 * @fileoverview Tests for the way from genes and row IDs to the rows of one matrix, and for why an input has none.
 * @module tests/tools/gene-rows.test
 */

import { describe, expect, it } from 'vitest';
import {
  annotationOf,
  type GeneLookups,
  lookUpGenes,
  organismName,
  planRows,
  type RowQuery,
} from '@/mcp-server/tools/gene-rows.js';
import type { Gap, GeneRef, GeneResolution, MatrixRef } from '@/services/ncbi/types.js';
import { outcome, testContext } from '../helpers/context.js';
import {
  annotationPath,
  ERBB2,
  genePath,
  HUMAN_TABLE_PATH,
  serveAnnotation,
  serveGeneNames,
  serveNoAnnotation,
  serveSubmitterTable,
  TP53,
} from '../helpers/expression-data.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { fixtureText, gz } from '../helpers/fixtures.js';
import { status, useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';
import { matrixRefOf } from '../helpers/staged-data.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();

const HUMAN = 'Homo sapiens';
const MOUSE = 'Mus musculus';

const tp53: GeneRef = {
  geneId: '7157',
  symbol: 'TP53',
  synonyms: ['P53', 'LFS1'],
  ensemblIds: ['ENSG00000141510'],
  taxId: 9606,
};
const erbb2: GeneRef = {
  geneId: '2064',
  symbol: 'ERBB2',
  synonyms: ['HER2', 'NEU'],
  ensemblIds: ['ENSG00000141736'],
  taxId: 9606,
};
const trp53: GeneRef = {
  geneId: '22059',
  symbol: 'Trp53',
  synonyms: ['p53'],
  ensemblIds: ['ENSMUSG00000059552'],
  taxId: 10090,
};

type Kind = Extract<GeneResolution, { status: 'resolved' }>['as'];
const resolved = (input: string, gene: GeneRef, as: Kind = 'symbol'): GeneResolution => ({
  input,
  status: 'resolved',
  gene,
  as,
  alsoAliasOf: [],
});
const unknown = (input: string): GeneResolution => ({ input, status: 'unknown_gene' });

const array = (over: Partial<MatrixRef> = {}) =>
  matrixRefOf(['GSM1'], { platform: 'GPL1', ...over });
const counts: MatrixRef = {
  source: 'ncbi_counts',
  study: 'GSE1',
  organisms: [HUMAN],
  valueType: 'tpm',
  url: 'https://ftp.ncbi.nlm.nih.gov/geo/x.tsv.gz',
  sampleIds: ['GSM1'],
};

/** Plans the rows of a matrix that turns out to hold `present`, in that order. */
async function rowsOf(
  ref: MatrixRef,
  { genes = [], features = [] }: Partial<RowQuery>,
  lookups: Record<string, readonly GeneResolution[] | undefined>,
  present: readonly string[],
) {
  const gaps: Gap[] = [];
  const known: GeneLookups = new Map(Object.entries(lookups));
  const plan = await clock.settle(planRows(ref, { genes, features }, known, gaps, testContext()));
  const { found, repeated, unresolved } = plan.settle(new Map(present.map((id) => [id, []])));
  return {
    plan,
    gaps,
    found,
    ids: found.map(({ featureId }) => featureId),
    repeated: [...repeated],
    unresolved,
  };
}

describe('organismName', () => {
  it('says that a number is a taxonomy ID', () => {
    expect(organismName('9606')).toBe('taxonomy ID 9606');
    expect(organismName('Influenza A virus (H1N1)')).toBe('Influenza A virus (H1N1)');
  });
});

describe('lookUpGenes', () => {
  const lookUp = (genes: string[], organisms: string[], mayFail = false) => {
    const gaps: Gap[] = [];
    const work = lookUpGenes(genes, organisms, { mayFail, gaps }, testContext());
    return clock.settle(outcome(work)).then((lookups) => ({ gaps, lookups }));
  };

  it('asks nothing when no gene is named', async () => {
    const { lookups } = await lookUp([], [HUMAN]);
    expect(lookups).toEqual(new Map());
    expect(ncbi.requests()).toEqual([]);
  });

  it('looks every gene up once in each organism', async () => {
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    serveGeneNames(ncbi, ['TP53'], [{ ...TP53, id: '22059', taxId: 10090 }], MOUSE);
    const { lookups, gaps } = await lookUp(['TP53'], [HUMAN, MOUSE, HUMAN]);
    const ids = Array.from(lookups as GeneLookups, ([organism, genes]) => {
      const first = genes?.[0];
      return [organism, first?.status === 'resolved' && first.gene.geneId];
    });
    expect(ids).toEqual([
      [HUMAN, '7157'],
      [MOUSE, '22059'],
    ]);
    expect(gaps).toEqual([]);
    expect(ncbi.requests('datasets')).toHaveLength(2);
  });

  it('keeps the organism that answered when the other one cannot be looked up', async () => {
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    ncbi.datasets(genePath(['TP53'], MOUSE), status(503));
    const { lookups, gaps } = await lookUp(['TP53'], [HUMAN, MOUSE]);
    expect((lookups as GeneLookups).get(HUMAN)).toHaveLength(1);
    expect((lookups as GeneLookups).get(MOUSE)).toBeUndefined();
    expect(gaps).toMatchObject([{ part: 'genes of Mus musculus' }]);
  });

  it('fails when no organism could be looked up, unless the call asks for more than genes', async () => {
    ncbi.datasets(genePath(['Trp53'], '10090'), status(503));
    const failed = await lookUp(['Trp53'], ['10090']);
    expect(failed.lookups).toMatchObject({ data: { reason: 'upstream_unavailable' } });
    const kept = await lookUp(['Trp53'], ['10090'], true);
    expect(kept.lookups).toEqual(new Map([['10090', undefined]]));
    expect(kept.gaps).toMatchObject([{ part: 'genes of taxonomy ID 10090' }]);
  });

  it('asks for no name that can only be a microRNA, and says that it knows none', async () => {
    serveGeneNames(ncbi, ['TP53', 'hsa-miR-21'], [TP53]);
    const genes = ['hsa-miR-21-5p', 'TP53', 'MIMAT0000076', 'hsa-miR-21'];
    const { lookups } = await lookUp(genes, [HUMAN]);
    const answers = (lookups as GeneLookups).get(HUMAN);
    expect(answers?.map(({ input, status: found }) => [input, found])).toEqual([
      ['hsa-miR-21-5p', 'unknown_gene'],
      ['TP53', 'resolved'],
      ['MIMAT0000076', 'unknown_gene'],
      ['hsa-miR-21', 'unknown_gene'],
    ]);
  });

  it('is a gap for a microRNA when no organism could be looked up', async () => {
    ncbi.datasets(genePath(['TP53'], MOUSE), status(503));
    const { lookups, gaps } = await lookUp(['TP53', 'mmu-miR-21a-5p'], [MOUSE]);
    expect(lookups).toEqual(new Map([[MOUSE, undefined]]));
    expect(gaps.map(({ part }) => part)).toEqual(['genes of Mus musculus']);
  });

  it('passes on that human genes were read from an older table', async () => {
    ncbi.datasets(genePath(['TP53']), status(503));
    ncbi.file(HUMAN_TABLE_PATH, gz(fixtureText('genes/human-gene-table.tsv')));
    const { lookups, gaps } = await lookUp(['TP53'], [HUMAN]);
    expect((lookups as GeneLookups).get(HUMAN)).toMatchObject([
      { status: 'resolved', gene: { geneId: '7157' } },
    ]);
    expect(gaps).toMatchObject([
      { part: 'gene names', reason: expect.stringContaining('human gene table of 2026-10-03') },
    ]);
  });
});

describe('rows of an annotated platform', () => {
  it('are every probe of a gene, in the order of the inputs and then of the file', async () => {
    serveAnnotation(ncbi, 'GPL1', [
      ['a_at', '7157', 'TP53'],
      ['b_at', '2064', 'ERBB2'],
      ['c_at', '7157', 'TP53'],
    ]);
    const { found, repeated, unresolved, plan, gaps } = await rowsOf(
      array(),
      { genes: ['HER2', 'TP53'] },
      { [HUMAN]: [resolved('HER2', erbb2, 'alias'), resolved('TP53', tp53)] },
      ['c_at', 'b_at', 'a_at', 'd_at'],
    );
    expect(found).toEqual([
      {
        featureId: 'b_at',
        genes: [{ geneId: '2064', symbol: 'ERBB2' }],
        matched: [{ input: 'HER2', as: 'alias', via: 'gene_id' }],
      },
      {
        featureId: 'c_at',
        genes: [{ geneId: '7157', symbol: 'TP53' }],
        matched: [{ input: 'TP53', as: 'symbol', via: 'gene_id' }],
      },
      {
        featureId: 'a_at',
        genes: [{ geneId: '7157', symbol: 'TP53' }],
        matched: [{ input: 'TP53', as: 'symbol', via: 'gene_id' }],
      },
    ]);
    expect(repeated).toEqual([['TP53', 2]]);
    expect(unresolved).toEqual([]);
    expect(gaps).toEqual([]);
    expect(plan.sources).toEqual([
      {
        source: 'ncbi',
        date: '2016-08-09',
        url: 'https://ftp.ncbi.nlm.nih.gov/geo/platforms/GPLnnn/GPL1/annot/GPL1.annot.gz',
      },
    ]);
    // Every gene was found in NCBI's table, so the submitter's is not asked for.
    expect(ncbi.requests('viewer')).toEqual([]);
  });

  it('list every gene a probe measures, and answer two inputs with one row', async () => {
    serveAnnotation(ncbi, 'GPL1', [['a_at', '7157///55135', 'TP53///WRAP53']]);
    const { found } = await rowsOf(
      array(),
      { genes: ['TP53', 'P53'], features: ['a_at'] },
      { [HUMAN]: [resolved('TP53', tp53), resolved('P53', tp53, 'alias')] },
      ['a_at'],
    );
    expect(found).toEqual([
      {
        featureId: 'a_at',
        genes: [
          { geneId: '7157', symbol: 'TP53' },
          { geneId: '55135', symbol: 'WRAP53' },
        ],
        matched: [
          { input: 'TP53', as: 'symbol', via: 'gene_id' },
          { input: 'P53', as: 'alias', via: 'gene_id' },
          { input: 'a_at', as: 'feature_id', via: 'feature_id' },
        ],
      },
    ]);
  });

  it("do not guess which symbol is whose when a probe's lists differ in length", async () => {
    serveAnnotation(ncbi, 'GPL1', [['a_at', '7157///55135', 'TP53']]);
    const { found } = await rowsOf(array(), { features: ['a_at'] }, {}, ['a_at']);
    expect(found[0]?.genes).toEqual([{ geneId: '7157' }, { geneId: '55135' }, { symbol: 'TP53' }]);
  });

  it("come from the submitter's table for a gene that NCBI's lacks", async () => {
    serveAnnotation(ncbi, 'GPL1', [
      ['a_at', '2064', 'ERBB2'],
      ['b_at', '', ''],
    ]);
    serveSubmitterTable(
      ncbi,
      'GPL1',
      ['GENE_SYMBOL'],
      [
        ['a_at', 'ERBB2'],
        ['b_at', 'TP53'],
      ],
    );
    const { found, plan, unresolved } = await rowsOf(
      array(),
      { genes: ['ERBB2', 'TP53'] },
      { [HUMAN]: [resolved('ERBB2', erbb2), resolved('TP53', tp53)] },
      ['a_at', 'b_at'],
    );
    expect(found.map(({ featureId, matched }) => [featureId, matched[0]?.via])).toEqual([
      ['a_at', 'gene_id'],
      ['b_at', 'symbol'],
    ]);
    // The row has no Gene ID of its own, so it gets that of the gene it was matched to.
    expect(found[1]?.genes).toEqual([{ geneId: '7157', symbol: 'TP53' }]);
    expect(plan.sources.map(({ source }) => source)).toEqual(['ncbi', 'submitter']);
    expect(unresolved).toEqual([]);
  });

  it("join what two tables say of a row that the submitter's ties to the gene", async () => {
    serveAnnotation(ncbi, 'GPL1', [['a_at', '55135', 'WRAP53']]);
    serveSubmitterTable(ncbi, 'GPL1', ['GENE_ID', 'GENE_SYMBOL'], [['a_at', '7157', 'TP53']]);
    const { found } = await rowsOf(
      array(),
      { genes: ['TP53'] },
      { [HUMAN]: [resolved('TP53', tp53)] },
      ['a_at'],
    );
    expect(found[0]?.genes).toEqual([
      { geneId: '55135', symbol: 'WRAP53' },
      { geneId: '7157', symbol: 'TP53' },
    ]);
  });

  it('say that a row found by an alias may belong to another gene', async () => {
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(ncbi, 'GPL1', ['GENE_SYMBOL'], [['a', 'NEU']]);
    const { found } = await rowsOf(
      array(),
      { genes: ['ERBB2'] },
      { [HUMAN]: [resolved('ERBB2', erbb2)] },
      ['a'],
    );
    expect(found).toEqual([
      {
        featureId: 'a',
        genes: [{ geneId: '2064', symbol: 'ERBB2' }, { symbol: 'NEU' }],
        matched: [{ input: 'ERBB2', as: 'symbol', via: 'alias' }],
      },
    ]);
  });

  it('are looked up in every organism of the platform, each row naming its own gene', async () => {
    serveAnnotation(ncbi, 'GPL1', [
      ['hs', '7157', 'TP53'],
      ['mm', '22059', 'Trp53'],
    ]);
    const { found } = await rowsOf(
      array({ organisms: [HUMAN, MOUSE] }),
      { genes: ['p53'] },
      { [HUMAN]: [resolved('p53', tp53, 'alias')], [MOUSE]: [resolved('p53', trp53, 'alias')] },
      ['hs', 'mm'],
    );
    expect(found.map(({ genes }) => genes)).toEqual([
      [{ geneId: '7157', symbol: 'TP53' }],
      [{ geneId: '22059', symbol: 'Trp53' }],
    ]);
  });

  it('are counted for each gene, and by Gene ID where two organisms share a symbol', async () => {
    serveAnnotation(ncbi, 'GPL1', [
      ['h1', '7157', 'TP53'],
      ['m1', '22059', 'Trp53'],
      ['m2', '22059', 'Trp53'],
    ]);
    const ref = array({ organisms: [HUMAN, MOUSE] });
    const rows = ['h1', 'm1', 'm2'];
    const both = (mouse: GeneRef) => ({
      [HUMAN]: [resolved('p53', tp53, 'alias')],
      [MOUSE]: [resolved('p53', mouse, 'alias')],
    });
    const { repeated } = await rowsOf(ref, { genes: ['p53'] }, both(trp53), rows);
    expect(repeated).toEqual([['Trp53', 2]]);
    const namesake = await rowsOf(
      ref,
      { genes: ['p53'] },
      both({ ...trp53, symbol: 'TP53' }),
      rows,
    );
    expect(namesake.repeated).toEqual([['TP53 (Gene ID 22059)', 2]]);
  });

  // As in GSE160666, where NCBI calls AGAP004050 `LOC1270904` and the platform `AgaP_AGAP004050`.
  it('are counted under the name asked for when no row has the symbol NCBI gives', async () => {
    serveAnnotation(ncbi, 'GPL1', [
      ['a1', '1270904', 'AgaP_AGAP004050'],
      ['a2', '1270904', 'AgaP_AGAP004050'],
    ]);
    const placeholder = {
      ...tp53,
      geneId: '1270904',
      symbol: 'LOC1270904',
      locusTag: 'AGAP004050',
    };
    const { repeated } = await rowsOf(
      array(),
      { genes: ['AGAP004050'] },
      { [HUMAN]: [resolved('AGAP004050', placeholder, 'locus_tag')] },
      ['a1', 'a2'],
    );
    expect(repeated).toEqual([['AGAP004050', 2]]);
  });

  it('hold a gene one organism has when the other has none by that name', async () => {
    serveAnnotation(ncbi, 'GPL1', [['mm', '22059', 'Trp53']]);
    const { ids, unresolved } = await rowsOf(
      array({ organisms: [HUMAN, MOUSE] }),
      { genes: ['Trp53'] },
      { [HUMAN]: [unknown('Trp53')], [MOUSE]: [resolved('Trp53', trp53)] },
      ['mm'],
    );
    expect(ids).toEqual(['mm']);
    expect(unresolved).toEqual([]);
  });
});

describe('rows named by gene', () => {
  it('can still read an ordinary annotation after a long gene lookup', async () => {
    serveAnnotation(ncbi, 'GPL96', [['117_at', '7157', 'TP53']]);
    const ctx = testContext();
    await clock.advance(27_500);
    const gaps: Gap[] = [];
    const plan = await clock.settle(
      planRows(
        array({ platform: 'GPL96' }),
        { genes: ['TP53'], features: ['1007_s_at'] },
        new Map([[HUMAN, [resolved('TP53', tp53)]]]),
        gaps,
        ctx,
      ),
    );
    expect(gaps).toEqual([]);
    expect(plan.rowIds.has('117_at')).toBe(true);
  });

  it('selects an explicit remapped row separately from the other copies of its gene', async () => {
    unannotated();
    const gene = { ...tp53, geneId: '4267', symbol: 'CD99', ensemblIds: ['ENSG00000002586'] };
    const copy = 'ENSG00000002586.18_2_PAR_Y';
    const { ids } = await rowsOf(
      array(),
      { genes: [copy] },
      { [HUMAN]: [resolved(copy, gene, 'ensembl_id')] },
      ['ENSG00000002586.18_2', copy],
    );
    expect(ids).toEqual([copy]);
    const missing = await rowsOf(
      array(),
      { genes: [copy, 'CD99'] },
      { [HUMAN]: [resolved(copy, gene, 'ensembl_id'), resolved('CD99', gene)] },
      ['ENSG00000002586.18_2'],
    );
    expect(missing.found[0]?.matched.map(({ input }) => input)).toEqual(['CD99']);
    expect(missing.unresolved).toMatchObject([{ input: copy }]);
  });

  it('keeps a pasted copy ID even when a platform also names a gene-level probe', async () => {
    serveAnnotation(ncbi, 'GPL1', [['generic', '4267', 'CD99']]);
    const gene = { ...tp53, geneId: '4267', symbol: 'CD99', ensemblIds: ['ENSG00000002586'] };
    const copy = 'ENSG00000002586.18_2_PAR_Y';
    const input = 'ENSG00000002586.18_2_\u200bPAR_Y';
    const { plan, ids } = await rowsOf(
      array(),
      { genes: [input] },
      { [HUMAN]: [resolved(input, gene, 'ensembl_id')] },
      ['generic', 'ENSG00000002586.18_2', copy],
    );
    expect(plan.rowIds.has(copy)).toBe(true);
    expect(ids).toEqual([copy]);
  });

  const unannotated = () => {
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(ncbi, 'GPL1', ['SPOT_ID'], [['TP53', 'x']]);
  };

  it.each([
    ['TP53', 'symbol'],
    ['ENSG00000141510', 'ensembl_id'],
    ['ENSG00000141510_at', 'ensembl_id'],
  ])('are found as %s', async (rowId, via) => {
    unannotated();
    const { found } = await rowsOf(
      array(),
      { genes: ['TP53'] },
      { [HUMAN]: [resolved('TP53', tp53)] },
      ['other', rowId],
    );
    expect(found).toEqual([
      {
        featureId: rowId,
        genes: [{ geneId: '7157', symbol: 'TP53' }],
        matched: [{ input: 'TP53', as: 'symbol', via }],
      },
    ]);
  });

  it.each(['YFL039C', 'YFL039C_at'])('are found as %s, the locus tag', async (rowId) => {
    unannotated();
    const act1 = { ...tp53, geneId: '850504', symbol: 'ACT1', locusTag: 'YFL039C', ensemblIds: [] };
    const lookups = { [HUMAN]: [resolved('ACT1', act1)] };
    const { found } = await rowsOf(array(), { genes: ['ACT1'] }, lookups, [rowId]);
    expect(found).toEqual([
      {
        featureId: rowId,
        genes: [{ geneId: '850504', symbol: 'ACT1' }],
        matched: [{ input: 'ACT1', as: 'symbol', via: 'locus_tag' }],
      },
    ]);
  });

  it('are found by an input that is the name of no gene', async () => {
    unannotated();
    const { found, unresolved } = await rowsOf(
      array(),
      { genes: ['hsa-miR-21*'] },
      { [HUMAN]: [unknown('hsa-miR-21*')] },
      ['hsa-miR-21*'],
    );
    expect(found).toEqual([
      {
        featureId: 'hsa-miR-21*',
        genes: [],
        matched: [{ input: 'hsa-miR-21*', as: 'feature_id', via: 'feature_id' }],
      },
    ]);
    expect(unresolved).toEqual([]);
  });

  it('are never found by a plain number, which is a Gene ID, except through features', async () => {
    unannotated();
    const byGene = await rowsOf(array(), { genes: ['20'] }, { [HUMAN]: [unknown('20')] }, [
      '20',
      '20_at',
      '7157',
      '7157_at',
    ]);
    expect(byGene.ids).toEqual([]);
    expect(byGene.unresolved).toEqual([{ input: '20', platform: 'GPL1', reason: 'unknown_gene' }]);
    const known = await rowsOf(
      array(),
      { genes: ['7157'] },
      { [HUMAN]: [resolved('7157', tp53, 'gene_id')] },
      ['20', '20_at', '7157', '7157_at'],
    );
    expect(known.ids).toEqual([]);
    const byFeature = await rowsOf(array(), { features: ['20'] }, {}, ['20', '20_at']);
    expect(byFeature.ids).toEqual(['20']);
  });

  it('do not settle an ambiguous name', async () => {
    unannotated();
    const { ids, unresolved } = await rowsOf(
      array(),
      { genes: ['NAP1'] },
      { [HUMAN]: [{ input: 'NAP1', status: 'ambiguous', candidates: [tp53, erbb2] }] },
      ['NAP1'],
    );
    expect(ids).toEqual([]);
    expect(unresolved).toEqual([
      { input: 'NAP1', platform: 'GPL1', reason: 'ambiguous', candidates: [tp53, erbb2] },
    ]);
  });
});

describe('an input without a row', () => {
  it('requires compatible identifiers for each gene, including versioned matrix row IDs', async () => {
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(ncbi, 'GPL1', ['GENE_NAME'], [['z', 'AT3G05730.1']]);
    const flc = { ...tp53, symbol: 'FLC', locusTag: 'AT5G10140' };
    const genes = ['TP53', 'FLC'];
    const lookups = { [HUMAN]: [resolved('TP53', tp53), resolved('FLC', flc)] };
    const absent = await rowsOf(array(), { genes }, lookups, ['z']);
    expect(absent.unresolved.map(({ reason }) => reason)).toEqual([
      'platform_not_annotated',
      'not_measured',
    ]);
    const present = await rowsOf(array(), { genes, features: ['AT5G10140'] }, lookups, [
      'AT5G10140.1',
      'AT5G10140.2',
    ]);
    expect(present.ids).toEqual(['AT5G10140.1', 'AT5G10140.2']);
    expect(present.found[0]?.matched).toEqual([{ input: 'FLC', as: 'symbol', via: 'locus_tag' }]);
  });
  const one = { [HUMAN]: [resolved('TP53', tp53)] };
  const reasonOf = async (
    lookups: Record<string, GeneResolution[] | undefined> = one,
    over: Partial<MatrixRef> = {},
  ) => {
    const { unresolved, gaps } = await rowsOf(array(over), { genes: ['TP53'] }, lookups, ['z']);
    return [unresolved[0]?.reason, gaps.map(({ part }) => part)];
  };

  it('is not measured when the tables name genes and not this one', async () => {
    serveAnnotation(ncbi, 'GPL1', [['z', '2064', 'ERBB2']]);
    serveSubmitterTable(ncbi, 'GPL1', ['GENE_SYMBOL'], [['z', 'ERBB2']]);
    expect(await reasonOf()).toEqual(['not_measured', []]);
  });

  it('is not measured when the platform has its probe and the matrix does not', async () => {
    serveAnnotation(ncbi, 'GPL1', [['dropped', '7157', 'TP53']]);
    expect(await reasonOf()).toEqual(['not_measured', []]);
  });

  it('is on a platform that is not annotated when no table names a gene', async () => {
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(ncbi, 'GPL1', ['SEQUENCE'], [['z', 'ACGT']]);
    expect(await reasonOf()).toEqual(['platform_not_annotated', []]);
  });

  it("is not checked when the submitter's table, which could have it, cannot be read", async () => {
    serveAnnotation(ncbi, 'GPL1', [['z', '2064', 'ERBB2']]);
    ncbi.missing('platforms/GPLnnn/GPL1/soft/GPL1_family.soft.gz');
    ncbi.viewer({ acc: 'GPL1', view: 'data' }, status(503));
    expect(await reasonOf()).toEqual(['not_checked', ["the submitter's gene table of GPL1"]]);
  });

  it("is not checked when NCBI's annotation cannot be read and the other table lacks it", async () => {
    ncbi.file(annotationPath('GPL1'), status(503));
    serveSubmitterTable(ncbi, 'GPL1', ['GENE_SYMBOL'], [['z', 'ERBB2']]);
    expect(await reasonOf()).toEqual(['not_checked', ["NCBI's gene table of GPL1"]]);
  });

  it('is not checked when its name could not be looked up, or the organism is not known', async () => {
    serveAnnotation(ncbi, 'GPL1', [['z', '2064', 'ERBB2']]);
    expect(await reasonOf({ [HUMAN]: undefined })).toEqual(['not_checked', []]);
    expect(await reasonOf({}, { organisms: [] })).toEqual(['not_checked', []]);
  });

  it('is not checked when one of two organisms could not be looked up', async () => {
    serveAnnotation(ncbi, 'GPL1', [['z', '2064', 'ERBB2']]);
    serveSubmitterTable(ncbi, 'GPL1', ['GENE_SYMBOL'], [['z', 'ERBB2']]);
    const lookups = { [HUMAN]: [unknown('TP53')], [MOUSE]: undefined };
    expect(await reasonOf(lookups, { organisms: [HUMAN, MOUSE] })).toEqual(['not_checked', []]);
  });

  it('is unknown when NCBI knows no such gene', async () => {
    serveAnnotation(ncbi, 'GPL1', [['z', '2064', 'ERBB2']]);
    expect(await reasonOf({ [HUMAN]: [unknown('TP53')] })).toEqual(['unknown_gene', []]);
  });

  it('has one when a gene table knows the name that NCBI does not', async () => {
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(
      ncbi,
      'GPL1',
      ['GENE_NAME'],
      [
        ['a1', 'sigA'],
        ['a2', 'gyrB'],
      ],
    );
    const lookups = { [HUMAN]: [unknown('SigA'), unknown('gyrB'), unknown('rpoD')] };
    const genes = ['SigA', 'gyrB', 'rpoD'];
    const { found, unresolved, plan } = await rowsOf(array(), { genes }, lookups, ['a1']);
    expect(found).toEqual([
      {
        featureId: 'a1',
        genes: [{ symbol: 'sigA' }],
        matched: [{ input: 'SigA', as: 'symbol', via: 'symbol' }],
      },
    ]);
    // The table has a probe for gyrB, which this matrix lacks. Nothing has rpoD.
    expect(unresolved).toEqual([
      { input: 'gyrB', platform: 'GPL1', reason: 'not_measured' },
      { input: 'rpoD', platform: 'GPL1', reason: 'unknown_gene' },
    ]);
    expect(plan.unresolvedNames).toEqual([
      { input: 'rpoD', platform: 'GPL1', reason: 'unknown_gene' },
    ]);
  });

  it('has one by its name in the table while NCBI cannot be asked', async () => {
    serveAnnotation(ncbi, 'GPL1', [['a_at', '7157', 'TP53']]);
    const { found } = await rowsOf(array(), { genes: ['tp53'] }, { [HUMAN]: undefined }, ['a_at']);
    expect(found).toMatchObject([
      { featureId: 'a_at', genes: [{ geneId: '7157', symbol: 'TP53' }] },
    ]);
  });

  it('is not called unknown while a table that could have it is down', async () => {
    serveNoAnnotation(ncbi, 'GPL1');
    ncbi.missing('platforms/GPLnnn/GPL1/soft/GPL1_family.soft.gz');
    ncbi.viewer({ acc: 'GPL1', view: 'data' }, status(503));
    expect(await reasonOf({ [HUMAN]: [unknown('TP53')] })).toEqual([
      'not_checked',
      ["the submitter's gene table of GPL1"],
    ]);
  });

  it("does not have the submitter's table read for a name NCBI and its annotation lack", async () => {
    serveAnnotation(ncbi, 'GPL1', [['z', '2064', 'ERBB2']]);
    expect(await reasonOf({ [HUMAN]: [unknown('TP53')] })).toEqual(['unknown_gene', []]);
    expect(ncbi.requests('viewer')).toEqual([]);
  });

  it('is told apart for a matrix that was not read: only names can be wrong there', async () => {
    serveAnnotation(ncbi, 'GPL1', [['a_at', '7157', 'TP53']]);
    const { plan } = await rowsOf(
      array(),
      { genes: ['TP53', 'FOO9'] },
      { [HUMAN]: [resolved('TP53', tp53), unknown('FOO9')] },
      [],
    );
    expect(plan.unresolvedNames).toEqual([
      { input: 'FOO9', platform: 'GPL1', reason: 'unknown_gene' },
    ]);
  });
});

describe("rows of NCBI's counts", () => {
  const table = () => ncbi.file(HUMAN_TABLE_PATH, gz(fixtureText('genes/human-gene-table.tsv')));

  it('are Gene IDs, named by the human gene table', async () => {
    table();
    const { found, plan } = await rowsOf(
      counts,
      { genes: ['P53'], features: ['2064'] },
      { [HUMAN]: [resolved('P53', tp53, 'alias')] },
      ['2064', '7157'],
    );
    expect(found).toEqual([
      {
        featureId: '7157',
        genes: [{ geneId: '7157', symbol: 'TP53' }],
        matched: [{ input: 'P53', as: 'alias', via: 'gene_id' }],
      },
      {
        featureId: '2064',
        genes: [{ geneId: '2064', symbol: 'ERBB2' }],
        matched: [{ input: '2064', as: 'feature_id', via: 'feature_id' }],
      },
    ]);
    expect(plan.sources).toEqual([
      {
        source: 'human_gene_table',
        date: '2026-10-03',
        url: 'https://ftp.ncbi.nlm.nih.gov/geo/rnaseq_counts/annot/Human.GRCh38.p13.annot.tsv.gz',
      },
    ]);
  });

  it('are found by symbol for a gene whose ID changed since the files were made', async () => {
    table();
    const renumbered = { ...tp53, geneId: '990001' };
    const { found } = await rowsOf(
      counts,
      { genes: ['TP53'] },
      { [HUMAN]: [resolved('TP53', renumbered)] },
      ['7157'],
    );
    expect(found[0]).toMatchObject({
      featureId: '7157',
      genes: [{ geneId: '7157', symbol: 'TP53' }],
      matched: [{ input: 'TP53', as: 'symbol', via: 'symbol' }],
    });
  });

  it('are found by the old number of a merged Gene ID', async () => {
    table();
    const merged = { ...tp53, geneId: '990001', symbol: 'TP53L' };
    const { ids } = await rowsOf(
      counts,
      { genes: ['7157'] },
      { [HUMAN]: [resolved('7157', merged, 'gene_id')] },
      ['7157'],
    );
    expect(ids).toEqual(['7157']);
  });

  it('do not hold a gene the table lacks, and without the table that is not known', async () => {
    const newer = { ...tp53, geneId: '990001', symbol: 'NEWGENE1' };
    const query = { genes: ['NEWGENE1'] };
    const lookups = { [HUMAN]: [resolved('NEWGENE1', newer)] };
    table();
    const measured = await rowsOf(counts, query, lookups, ['7157']);
    expect(measured.unresolved).toEqual([{ input: 'NEWGENE1', reason: 'not_measured' }]);
  });

  it('are read by Gene ID, unnamed, while the human gene table is down', async () => {
    ncbi.file(HUMAN_TABLE_PATH, status(503));
    const { found, unresolved, gaps } = await rowsOf(
      counts,
      { genes: ['TP53', 'ERBB2'], features: ['3576'] },
      { [HUMAN]: [resolved('TP53', tp53), resolved('ERBB2', erbb2)] },
      ['7157', '3576'],
    );
    expect(found.map(({ featureId, genes }) => [featureId, genes])).toEqual([
      ['7157', [{ geneId: '7157', symbol: 'TP53' }]],
      ['3576', []],
    ]);
    expect(unresolved).toEqual([{ input: 'ERBB2', reason: 'not_checked' }]);
    expect(gaps).toMatchObject([{ part: 'human gene table' }]);
  });

  it('are not read as a row of the same name', async () => {
    table();
    const { ids, unresolved } = await rowsOf(
      counts,
      { genes: ['FOO9'] },
      { [HUMAN]: [unknown('FOO9')] },
      ['FOO9'],
    );
    expect(ids).toEqual([]);
    expect(unresolved).toEqual([{ input: 'FOO9', reason: 'unknown_gene' }]);
  });
});

describe('the genes of a whole matrix', () => {
  it("come from the submitter's table when NCBI has not annotated the platform", async () => {
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(ncbi, 'GPL1', ['GENE_SYMBOL'], [['a', 'TP53']]);
    const { plan } = await rowsOf(array(), {}, {}, []);
    expect([...plan.annotation]).toEqual([
      ['a', { featureId: 'a', geneIds: [], symbols: ['TP53'], ensemblIds: [] }],
    ]);
    expect(plan.rowIds.size).toBe(0);
  });

  it('of found rows are those the rows were given', () => {
    const genes = [{ geneId: '7157', symbol: 'TP53' }, { geneId: '55135' }, { symbol: 'NEU' }];
    const annotation = annotationOf([{ featureId: 'a', genes, matched: [] }]);
    expect(annotation.get('a')).toMatchObject({
      geneIds: ['7157', '55135'],
      symbols: ['TP53', 'NEU'],
    });
  });
});

describe('ERBB2 and TP53 as the gene service reports them', () => {
  it('are the genes these tests resolve by hand', async () => {
    serveGeneNames(ncbi, ['ERBB2', 'P53'], [ERBB2, TP53]);
    const lookups = await clock.settle(
      lookUpGenes(['ERBB2', 'P53'], [HUMAN], { mayFail: false, gaps: [] }, testContext()),
    );
    expect(lookups.get(HUMAN)).toMatchObject([
      { as: 'symbol', gene: erbb2 },
      { as: 'alias', gene: tp53 },
    ]);
  });
});

describe('a mature microRNA without its strand', () => {
  const mir21: GeneRef = {
    geneId: '406991',
    symbol: 'MIR21',
    synonyms: ['MIRN21', 'hsa-mir-21', 'miR-21'],
    ensemblIds: ['ENSG00000284190'],
    taxId: 9606,
  };
  const gene = (id: string, symbol: string): GeneRef => ({ ...mir21, geneId: id, symbol });
  const genes = ['hsa-miR-21'];
  const asGene = { [HUMAN]: [resolved('hsa-miR-21', mir21, 'alias')] };
  it('uses the same qualified mature name on a platform as in a file', async () => {
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(
      ncbi,
      'GPL1',
      ['miRNA'],
      [
        ['a', 'hsa-miR-21'],
        ['b', 'hsa-mir-21'],
        ['c', 'hsa-miR-21*'],
      ],
    );
    const { ids } = await rowsOf(
      array(),
      { genes: ['miR-21'] },
      { [HUMAN]: [resolved('miR-21', mir21, 'alias')] },
      ['a', 'b', 'c'],
    );
    expect(ids).toEqual(['a']);
  });
  const let7a = [gene('406881', 'MIRLET7A1'), gene('406882', 'MIRLET7A2')];
  const severalGenes: Record<string, GeneResolution[]> = {
    [HUMAN]: [{ input: 'hsa-let-7a', status: 'ambiguous', candidates: let7a }],
  };

  it('has the rows of its gene on a platform of genes, as an alias of it', async () => {
    serveAnnotation(ncbi, 'GPL1', [
      ['a', '406991', 'MIR21'],
      ['b', '406991///81671', 'MIR21///VMP1'],
      ['c', '7157', 'TP53'],
    ]);
    const { found, repeated, unresolved } = await rowsOf(array(), { genes }, asGene, [
      'a',
      'b',
      'c',
    ]);
    const matched = [{ input: 'hsa-miR-21', as: 'alias', via: 'gene_id' }];
    expect(found).toEqual([
      { featureId: 'a', matched, genes: [{ geneId: '406991', symbol: 'MIR21' }] },
      {
        featureId: 'b',
        matched,
        genes: [
          { geneId: '406991', symbol: 'MIR21' },
          { geneId: '81671', symbol: 'VMP1' },
        ],
      },
    ]);
    expect(repeated).toEqual([['MIR21', 2]]);
    expect(unresolved).toEqual([]);
    // NCBI's annotation settles it, as it does for a gene.
    expect(ncbi.requests('viewer')).toEqual([]);
  });

  it('is not measured on a platform of genes that has no row for its gene', async () => {
    serveAnnotation(ncbi, 'GPL1', [['c', '7157', 'TP53']]);
    serveSubmitterTable(ncbi, 'GPL1', ['SEQUENCE'], [['c', 'ACGT']]);
    const { unresolved } = await rowsOf(array(), { genes }, asGene, ['c']);
    expect(unresolved).toMatchObject([
      { input: 'hsa-miR-21', reason: 'not_measured', candidates: [{ geneId: '406991' }] },
    ]);
  });

  it("has the row of its gene in NCBI's counts, and one named by the gene itself", async () => {
    ncbi.file(HUMAN_TABLE_PATH, gz(fixtureText('genes/human-gene-table.tsv')));
    const byGene = { [HUMAN]: [resolved('hsa-miR-21', tp53, 'alias')] };
    const { found } = await rowsOf(counts, { genes }, byGene, ['7157']);
    expect(found).toMatchObject([
      { featureId: '7157', matched: [{ input: 'hsa-miR-21', as: 'alias', via: 'gene_id' }] },
    ]);
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(ncbi, 'GPL1', ['SEQUENCE'], [['MIR21', 'ACGT']]);
    expect((await rowsOf(array(), { genes }, asGene, ['MIR21'])).found).toMatchObject([
      { featureId: 'MIR21', matched: [{ input: 'hsa-miR-21', as: 'alias', via: 'symbol' }] },
    ]);
  });

  it('has the row of its gene by a name with its strand that NCBI gives the gene', async () => {
    ncbi.file(HUMAN_TABLE_PATH, gz(fixtureText('genes/human-gene-table.tsv')));
    const byGene = { [HUMAN]: [resolved('MIR17-5p', tp53, 'alias')] };
    const { found } = await rowsOf(counts, { genes: ['MIR17-5p'] }, byGene, ['7157']);
    expect(found).toMatchObject([
      { featureId: '7157', matched: [{ input: 'MIR17-5p', as: 'alias', via: 'gene_id' }] },
    ]);
  });

  it('has no row of its gene that names another microRNA, nor any beside a row of its own', async () => {
    serveNoAnnotation(ncbi, 'GPL1', 'GPL2');
    const columns = ['GENE_SYMBOL', 'miRNA'];
    const strands = [
      ['a', 'MIR21', 'hsa-miR-21-5p'],
      ['b', 'MIR21', 'hsa-miR-21-3p'],
      ['c', 'MIR21', 'hsa-mir-21'],
    ];
    serveSubmitterTable(ncbi, 'GPL1', columns, strands);
    const without = await rowsOf(array(), { genes }, asGene, ['a', 'b', 'c']);
    expect(without.found).toEqual([]);
    expect(without.unresolved).toMatchObject([
      { reason: 'ambiguous', nearNames: ['hsa-miR-21-5p', 'hsa-miR-21-3p'] },
    ]);

    serveSubmitterTable(ncbi, 'GPL2', columns, [
      ...strands,
      ['d', 'MIR21', ''],
      ['e', '', 'hsa-miR-21'],
    ]);
    const ref = array({ platform: 'GPL2' });
    expect((await rowsOf(ref, { genes }, asGene, ['a', 'd', 'e'])).ids).toEqual(['e']);
  });

  it('stays ambiguous between genes on a platform of genes and in counts', async () => {
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(ncbi, 'GPL1', ['GENE_SYMBOL'], [['z', 'TP53']]);
    ncbi.file(HUMAN_TABLE_PATH, gz(fixtureText('genes/human-gene-table.tsv')));
    for (const ref of [array(), counts]) {
      const { unresolved } = await rowsOf(ref, { genes: ['hsa-let-7a'] }, severalGenes, ['z']);
      expect(unresolved).toMatchObject([
        {
          input: 'hsa-let-7a',
          reason: 'ambiguous',
          candidates: [{ geneId: '406881' }, { geneId: '406882' }],
        },
      ]);
    }
  });

  it('is not checked where only its gene could have a row and could not be looked up', async () => {
    ncbi.file(HUMAN_TABLE_PATH, gz(fixtureText('genes/human-gene-table.tsv')));
    const { unresolved } = await rowsOf(counts, { genes }, { [HUMAN]: undefined }, ['7157']);
    expect(unresolved).toEqual([{ input: 'hsa-miR-21', reason: 'not_checked' }]);
  });

  it('keeps names with a strand and accessions from the rows of a gene', async () => {
    serveAnnotation(ncbi, 'GPL1', [['a', '406991', 'MIR21']]);
    serveSubmitterTable(ncbi, 'GPL1', ['GENE_SYMBOL'], [['a', 'MIR21']]);
    const inputs = ['hsa-miR-21-5p', 'MIMAT0000076'];
    const lookups = { [HUMAN]: inputs.map(unknown) };
    const { found, unresolved } = await rowsOf(array(), { genes: inputs }, lookups, ['a']);
    expect(found).toEqual([]);
    expect(unresolved.map(({ reason }) => reason)).toEqual([
      'platform_not_annotated',
      'platform_not_annotated',
    ]);
  });
});
