/**
 * @fileoverview Tests for finding the gene a caller means, over cut answers of the gene service, Entrez, and the human gene table.
 * @module tests/services/genes/gene-service.test
 */

import { describe, expect, it } from 'vitest';
import type { GeneResolution } from '@/services/ncbi/types.js';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureJson, fixtureText, gz } from '../../helpers/fixtures.js';
import { stalled, status, useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

const HUMAN = 'Homo sapiens';
const TABLE = 'rnaseq_counts/annot/Human.GRCh38.p13.annot.tsv.gz';
const TABLE_DATE = 'Mon, 11 Jul 2022 14:00:00 GMT';

const humanTable = () =>
  ncbi.file(TABLE, gz(fixtureText('genes/human-gene-table.tsv')), { modified: TABLE_DATE });
const entrezFinds = (...idlist: string[]) =>
  ncbi.eutils('esearch', { db: 'gene' }, { esearchresult: { idlist } });

const resolve = (inputs: string[], organism = HUMAN, ctx = testContext()) =>
  clock.settle(services.genes.resolve(inputs, organism, ctx));

/** A resolution in one line: `CAP1 is CAP1 10487 by symbol, also PRSS8`. */
function told(gene: GeneResolution): string {
  if (gene.status === 'unknown_gene') return `${gene.input} is unknown`;
  if (gene.status === 'ambiguous') {
    return `${gene.input} is one of ${gene.candidates.map(({ symbol }) => symbol).join(' ')}`;
  }
  const { symbol, geneId } = gene.gene;
  const others = gene.alsoAliasOf.map((other) => other.symbol).join(' ');
  return `${gene.input} is ${symbol} ${geneId} by ${gene.as}${others && `, also ${others}`}`;
}

/** The path of each request to the gene service, decoded. */
const asked = () => ncbi.requests('datasets').map(({ path }) => decodeURIComponent(path));

describe('names', () => {
  it('gives the whole record of a gene', async () => {
    ncbi.datasets('gene/symbol/TP53/taxon/Homo%20sapiens', fixtureJson('datasets/tp53.json'));
    expect(await resolve(['TP53'])).toEqual({
      genes: [
        {
          input: 'TP53',
          status: 'resolved',
          as: 'symbol',
          alsoAliasOf: [],
          gene: {
            taxId: 9606,
            geneId: '7157',
            symbol: 'TP53',
            description: 'tumor protein p53',
            synonyms: ['P53', 'BCC7', 'LFS1', 'BMFS5', 'TRP53'],
            ensemblIds: ['ENSG00000141510'],
          },
        },
      ],
      gaps: [],
    });
  });

  it('prefers the official symbol to an alias, names the other gene, and drops near matches', async () => {
    // The answer also holds TRAF3, whose alias is CAP-1.
    ncbi.datasets('gene/symbol/CAP1,IL8/taxon/Homo%20sapiens', fixtureJson('datasets/cap1.json'));
    const { genes } = await resolve(['CAP1', 'IL8']);
    expect(genes.map(told)).toEqual([
      'CAP1 is CAP1 10487 by symbol, also PRSS8',
      'IL8 is CXCL8 3576 by alias',
    ]);
  });

  it('gives all candidates for an alias of several genes', async () => {
    ncbi.datasets('gene/symbol/NAP1/taxon/Homo%20sapiens', fixtureJson('datasets/nap1.json'));
    const { genes } = await resolve(['NAP1']);
    expect(genes.map(told)).toEqual(['NAP1 is one of CXCL8 NAPSA NAP1L1 TAB3 NCKAP1']);
  });

  it('ignores case and surrounding spaces, and answers every input in order', async () => {
    ncbi.datasets('gene/symbol/tp53,TP53/taxon/Homo%20sapiens', fixtureJson('datasets/tp53.json'));
    const { genes } = await resolve(['tp53', ' TP53 ', 'tp53']);
    expect(genes.map(told)).toEqual([
      'tp53 is TP53 7157 by symbol',
      ' TP53  is TP53 7157 by symbol',
      'tp53 is TP53 7157 by symbol',
    ]);
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('reads official symbols that differ only in case by the case given', async () => {
    const gene = (gene_id: string, symbol: string) => ({
      gene: { gene_id, symbol, tax_id: '7227', taxname: 'Drosophila melanogaster' },
    });
    const both = { reports: [gene('38995', 'h'), gene('43162', 'H')] };
    ncbi.datasets('gene/symbol/h,H/taxon/7227', both);
    expect((await resolve(['h', 'H'], '7227')).genes.map(told)).toEqual([
      'h is h 38995 by symbol',
      'H is H 43162 by symbol',
    ]);
  });

  it('finds fruit-fly symbols with punctuation, and not the genes that share them as an alias', async () => {
    ncbi.datasets(
      'gene/symbol/Su(H),mt%3ACoI,na/taxon/Drosophila%20melanogaster',
      fixtureJson('datasets/fly.json'),
    );
    const { genes } = await resolve(['Su(H)', 'mt:CoI', 'na'], 'Drosophila melanogaster');
    expect(genes.map(told)).toEqual([
      'Su(H) is Su(H) 34881 by symbol',
      'mt:CoI is mt:CoI 19893533 by symbol',
      'na is na 45338 by symbol, also Atpalpha nrv2 nrv1',
    ]);
  });

  it('says unknown when NCBI has only near matches or nothing', async () => {
    ncbi.datasets('gene/symbol/IL-8,NOTAGENE1/taxon/Homo%20sapiens', [
      fixtureJson('datasets/cap1.json'),
    ]);
    const { genes, gaps } = await resolve(['IL-8', 'NOTAGENE1']);
    expect(genes).toEqual([
      { input: 'IL-8', status: 'unknown_gene' },
      { input: 'NOTAGENE1', status: 'unknown_gene' },
    ]);
    expect(gaps).toEqual([]);
  });

  it('searches Entrez for names that would break the path of a request', async () => {
    ncbi.eutils('esearch', { db: 'gene' }, fixtureJson('eutils/esearch-gene-slash.json') as object);
    const erbb2 = {
      gene_id: '2064',
      symbol: 'ERBB2',
      tax_id: '9606',
      taxname: HUMAN,
      synonyms: ['HER2', 'HER-2/neu', 'NEU'],
    };
    const [tp53] = (fixtureJson('datasets/tp53.json') as { reports: unknown[] }).reports;
    ncbi.datasets('gene/id/2064,7157', { reports: [{ query: ['2064'], gene: erbb2 }, tp53] });
    const { genes } = await resolve(['HER-2/neu', 'TP53%']);
    expect(genes.map(told)).toEqual(['HER-2/neu is ERBB2 2064 by alias', 'TP53% is unknown']);
    expect(ncbi.requests('eutils')[0]?.params).toMatchObject({
      term: '("HER-2/neu"[Gene Name] OR "TP53%"[Gene Name]) AND "Homo sapiens"[Organism] AND alive[prop]',
    });
  });

  it('finds a name pasted with an en dash or a curly apostrophe, as the plain one', async () => {
    const report = (gene_id: string, symbol: string, synonyms: string[]) => ({
      query: [gene_id],
      gene: { gene_id, symbol, synonyms, tax_id: '9606', taxname: HUMAN },
    });
    const hla = report('3105', 'HLA-A', ['HLAA']);
    ncbi.datasets('gene/symbol/HLA-A/taxon/Homo%20sapiens', { reports: [hla] });
    entrezFinds('3105', '3310');
    ncbi.datasets('gene/id/3105,3310', { reports: [hla, report('3310', 'HSPA6', ["HSP70B'"])] });
    expect((await resolve(['HLA–A', 'HSP70B’'])).genes.map(told)).toEqual([
      'HLA–A is HLA-A 3105 by symbol',
      'HSP70B’ is HSPA6 3310 by alias',
    ]);
  });

  it('looks up a Greek letter by its name, as NCBI writes it in aliases', async () => {
    const tnf = {
      query: ['TNF-alpha'],
      gene: {
        gene_id: '7124',
        symbol: 'TNF',
        synonyms: ['TNF-alpha'],
        tax_id: '9606',
        taxname: HUMAN,
      },
    };
    ncbi.datasets('gene/symbol/TNF-alpha/taxon/Homo%20sapiens', { reports: [tnf] });
    expect((await resolve(['TNF-α'])).genes.map(told)).toEqual(['TNF-α is TNF 7124 by alias']);
  });

  it('never lets a name become part of the search or the address', async () => {
    entrezFinds();
    const inputs = ['..', '---', '', 'a/../../id/7157', 'x"[Organism] OR "y', 'a,b', 'a?b#c'];
    const { genes } = await resolve(inputs);
    expect(genes.map(({ status }) => status)).toEqual(inputs.map(() => 'unknown_gene'));
    expect(ncbi.requests('datasets')).toEqual([]);
    const terms = ncbi.requests('eutils').map(({ params }) => params.term);
    expect(terms).toEqual([
      '("a/../../id/7157"[Gene Name] OR "x  Organism  OR  y"[Gene Name] OR "a,b"[Gene Name] OR "a?b#c"[Gene Name]) AND "Homo sapiens"[Organism] AND alive[prop]',
    ]);
  });

  it('finds the genes of an organism that NCBI files under one strain', async () => {
    const yeast = 'Saccharomyces cerevisiae';
    ncbi.datasets('gene/symbol/TFC3/taxon/Saccharomyces%20cerevisiae', {});
    entrezFinds('851262');
    ncbi.datasets('gene/id/851262', fixtureJson('datasets/yeast-strain.json'));
    expect((await resolve(['TFC3'], yeast)).genes.map(told)).toEqual([
      'TFC3 is TFC3 851262 by symbol',
    ]);
    expect(ncbi.requests('eutils')[0]?.params.term).toContain(`"${yeast}"[Organism]`);
  });

  it('knows no gene of an organism NCBI does not recognize', async () => {
    ncbi.datasets(
      'gene/symbol/TP53/taxon/Notus%20organismus',
      fixtureJson('datasets/unknown-organism.json'),
    );
    entrezFinds();
    expect(await resolve(['TP53'], 'Notus organismus')).toEqual({
      genes: [{ input: 'TP53', status: 'unknown_gene' }],
      gaps: [],
    });
  });

  it('asks for 100 names at a time and reads every page', async () => {
    const report = (index: number) => ({
      gene: { gene_id: String(index), symbol: `GENE${index}`, tax_id: '9606' },
    });
    const names = Array.from({ length: 101 }, (_, index) => `GENE${index + 1}`);
    const first = `gene/symbol/${names.slice(0, 100).join(',')}/taxon/Homo%20sapiens`;
    ncbi.datasets(first, { reports: [report(1)], next_page_token: 'second' });
    ncbi.datasets(first, { reports: [report(100)] }, { page_token: 'second' });
    ncbi.datasets('gene/symbol/GENE101/taxon/Homo%20sapiens', { reports: [report(101)] });
    const { genes } = await resolve(names);
    const found = genes.filter(({ status }) => status === 'resolved').map(told);
    expect(found).toEqual([
      'GENE1 is GENE1 1 by symbol',
      'GENE100 is GENE100 100 by symbol',
      'GENE101 is GENE101 101 by symbol',
    ]);
  });
});

describe('locus tags', () => {
  const report = (gene_id: string, symbol: string, locus_tag: string, synonyms: string[] = []) => ({
    gene: { gene_id, symbol, locus_tag, synonyms, tax_id: '1', taxname: 'Made up' },
  });
  const serve = (input: string, ...reports: ReturnType<typeof report>[]) => {
    ncbi.datasets(`gene/symbol/${input}/taxon/Made%20up`, {});
    entrezFinds(...reports.map(({ gene }) => gene.gene_id));
    const ids = reports.map(({ gene }) => gene.gene_id).join(',');
    ncbi.datasets(`gene/id/${ids}`, { reports });
  };

  it.each([
    ['Os01g0884300', 'OSNPB_010884300', 'LOC4325006'],
    ['gene:Zm00001d033673', 'ZEAMMB73_Zm00001d033673', 'tb1'],
    ['Glyma.12G040000', 'GLYMA_12G040000v4', 'NARK'],
    ['GLYMA_12G040000', 'GLYMA_12G040000v4', 'NARK'],
    ['Glyma.20G184500.Wm82.a4.v1', 'GLYMA_20G184500v4', 'XYZ'],
    ['Sobic.001G000200.v3.2', 'SORBI_3001G000200', 'XYZ'],
    ['Bradi3g49250.2', 'BRADI_3g49250v3', 'XYZ'],
    ['Phvul.004G158200.v2.1', 'PHAVU_004G158200', 'XYZ'],
    ['Potri.003G128600.v4.1', 'POPTR_003G128600v4', 'XYZ'],
    ['Cre02.g085257_4532.v6.1', 'CHLRE_02g085257v5', 'XYZ'],
    ['AT5G10140.1', 'AT5G10140', 'FLC'],
    ['YFL039C', 'YFL039C', 'ACT1'],
    ['At4g18960', 'AT4G18960', 'AG'],
    ['CG4027', 'Dmel_CG4027', 'Act5C'],
    ['Dmel_CG4027', 'Dmel_CG4027', 'Act5C'],
    ['T04C12.6', 'CELE_T04C12.6', 'act-1'],
    ['SPBC32H8.12c', 'SPOM_SPBC32H8.12C', 'act1'],
  ])('find the gene as tables write them: %s for %s', async (input, tag, symbol) => {
    serve(encodeURIComponent(input), report('5', symbol, tag));
    const { genes } = await resolve([input], 'Made up');
    expect(genes.map(told)).toEqual([`${input} is ${symbol} 5 by locus_tag`]);
    expect(genes[0]).toMatchObject({ gene: { locusTag: tag } });
  });

  it.each([
    ['FBgn0004837', 'FLYBASE'],
    ['WBGene00006789', 'WormBase'],
  ])('checks the authority ID for %s against the gene record', async (identifier, authority) => {
    ncbi.datasets(`gene/symbol/${identifier}/taxon/1`, {});
    entrezFinds('1', '2');
    ncbi.datasets('gene/id/1,2', {
      reports: [
        { gene: { gene_id: '1', tax_id: '1', nomenclature_authority: { identifier, authority } } },
        report('2', 'other', 'YFL039C'),
      ],
    });
    expect((await resolve([identifier], '1')).genes).toMatchObject([
      { status: 'resolved', as: 'locus_tag', gene: { geneId: '1', authorityId: identifier } },
    ]);
    expect(ncbi.requests('eutils')[0]?.params.term).toContain(`"${identifier}"[All Fields]`);
  });

  it('come after a symbol and before an alias', async () => {
    serve(
      'B12',
      report('1', 'B12', 'X1'),
      report('2', 'other', 'B12'),
      report('3', 'c', 'X3', ['B12']),
    );
    expect((await resolve(['B12'], 'Made up')).genes.map(told)).toEqual([
      'B12 is B12 1 by symbol, also c',
    ]);
    serve('B13', report('2', 'other', 'B13'), report('3', 'c', 'X3', ['B13']));
    expect((await resolve(['B13'], 'Made up')).genes.map(told)).toEqual([
      'B13 is other 2 by locus_tag, also c',
    ]);
  });
});

describe('Gene IDs', () => {
  it('drops leading zeros, and never asks for a number no gene can have', async () => {
    ncbi.datasets('gene/id/7157', fixtureJson('datasets/discontinued-ids.json'));
    const { genes } = await resolve(['007157', '0', '99999999999999999999']);
    expect(genes.map(told)).toEqual([
      '007157 is TP53 7157 by gene_id',
      '0 is unknown',
      '99999999999999999999 is unknown',
    ]);
  });

  it('gives the gene an old ID was merged into', async () => {
    ncbi.datasets('gene/id/2952,92973,26148', fixtureJson('datasets/merged-ids.json'));
    const { genes } = await resolve(['2952', '92973', '26148']);
    expect(genes.map(told)).toEqual([
      '2952 is GSTT1 2952 by gene_id',
      '92973 is TMEM8B 51754 by gene_id',
      '26148 is LCOR 84458 by gene_id',
    ]);
  });

  it('does not know a discontinued ID', async () => {
    ncbi.datasets('gene/id/100128329,7157', fixtureJson('datasets/discontinued-ids.json'));
    const { genes } = await resolve(['100128329', '7157']);
    expect(genes.map(told)).toEqual(['100128329 is unknown', '7157 is TP53 7157 by gene_id']);
  });

  it('does not take the ID of a gene in another organism', async () => {
    const report = {
      query: ['7157'],
      gene: { gene_id: '7157', symbol: 'TP53', tax_id: '9606', taxname: HUMAN },
    };
    ncbi.datasets('gene/id/7157', { reports: [report] });
    entrezFinds();
    expect((await resolve(['7157'], 'Mus musculus')).genes.map(told)).toEqual(['7157 is unknown']);
    expect((await resolve(['7157'], '10090')).genes.map(told)).toEqual(['7157 is unknown']);
  });

  const yeastById = () => {
    const [report] = (fixtureJson('datasets/yeast-strain.json') as { reports: object[] }).reports;
    ncbi.datasets('gene/id/851262', { reports: [{ ...report, query: ['851262'] }] });
  };

  it.each(['Saccharomyces cerevisiae', 'Saccharomyces cerevisiae S288C', '559292'])(
    'takes the ID of a gene filed under a strain of the species, for %s',
    async (organism) => {
      yeastById();
      expect((await resolve(['851262'], organism)).genes.map(told)).toEqual([
        '851262 is TFC3 851262 by gene_id',
      ]);
    },
  );

  it('takes the ID of a gene filed under a strain, for the taxonomy ID of the species', async () => {
    yeastById();
    entrezFinds('851262');
    expect((await resolve(['851262'], '4932')).genes.map(told)).toEqual([
      '851262 is TFC3 851262 by gene_id',
    ]);
  });
});

describe('Ensembl IDs', () => {
  it('finds human ones in the gene table, whatever their version and case', async () => {
    humanTable();
    const { genes } = await resolve([
      'ENSG00000141510.18',
      'ensg00000141736',
      'ENSG00000141510.18_1',
    ]);
    expect(genes.map(told)).toEqual([
      'ENSG00000141510.18 is TP53 7157 by ensembl_id',
      'ensg00000141736 is ERBB2 2064 by ensembl_id',
      'ENSG00000141510.18_1 is TP53 7157 by ensembl_id',
    ]);
    expect(ncbi.requests('datasets')).toEqual([]);
  });

  it('searches Entrez for one the table lacks, and takes only a gene that lists it', async () => {
    humanTable();
    entrezFinds('7157', '100');
    const report = (gene_id: string, symbol: string, ensembl_gene_ids: string[]) => ({
      query: [gene_id],
      gene: { gene_id, symbol, tax_id: '9606', taxname: HUMAN, ensembl_gene_ids },
    });
    ncbi.datasets('gene/id/7157,100', {
      reports: [
        report('7157', 'TP53', ['ENSG00000141510']),
        report('100', 'ADA', ['ENSG00000196839']),
      ],
    });
    const { genes } = await resolve(['ENSG00000196839.13', 'ENSG00000999999']);
    expect(genes.map(told)).toEqual([
      'ENSG00000196839.13 is ADA 100 by ensembl_id',
      'ENSG00000999999 is unknown',
    ]);
    expect(ncbi.requests('eutils')[0]?.params.term).toContain('"ENSG00000196839"[All Fields]');
  });

  it('finds those of other organisms through Entrez, without the human table', async () => {
    entrezFinds('13866', '110308');
    ncbi.datasets('gene/id/13866,110308', fixtureJson('datasets/mouse.json'));
    const { genes } = await resolve(['ENSMUSG00000062312'], 'Mus musculus');
    expect(genes.map(told)).toEqual(['ENSMUSG00000062312 is Erbb2 13866 by ensembl_id']);
  });
});

describe('when the gene service fails', () => {
  const TP53 = 'gene/symbol/TP53/taxon/Homo%20sapiens';

  it('looks human genes up in the gene table, and says so with its date', async () => {
    ncbi.datasets('gene/symbol/IL8,NAP1,ZZZ9/taxon/Homo%20sapiens', [status(400)]);
    ncbi.datasets('gene/id/2064', [status(400)]);
    humanTable();
    const { genes, gaps } = await resolve(['IL8', 'NAP1', '2064', 'ZZZ9']);
    expect(genes.map(told)).toEqual([
      'IL8 is CXCL8 3576 by alias',
      'NAP1 is one of NCKAP1 CXCL8 NAP1L1 NAPSA TAB3',
      '2064 is ERBB2 2064 by gene_id',
      'ZZZ9 is unknown',
    ]);
    expect(gaps).toEqual([
      {
        part: 'gene names',
        reason: expect.stringMatching(
          /HTTP status 400\. Genes were looked up in NCBI's human gene table of 2022-07-11 instead\.$/,
        ),
      },
    ]);
  });

  it('asks the gene service again next time', async () => {
    ncbi.datasets(TP53, [status(400), fixtureJson('datasets/tp53.json')]);
    humanTable();
    const ctx = testContext();
    expect((await resolve(['TP53'], HUMAN, ctx)).gaps).toHaveLength(1);
    expect((await resolve(['TP53'], HUMAN, laterCall(ctx))).gaps).toEqual([]);
  });

  it('keeps time for the gene table when the service never answers', async () => {
    ncbi.datasets(TP53, [stalled]);
    humanTable();
    const read = services.genes.resolve(['TP53'], HUMAN, testContext());
    await clock.advance(45_000);
    expect(await clock.settle(read, 1000)).toMatchObject({
      genes: [{ status: 'resolved', gene: { geneId: '7157' } }],
      gaps: [{ part: 'gene names' }],
    });
  });

  it('fails, rather than say unknown, when the table cannot be read either', async () => {
    ncbi.datasets(TP53, [status(400)]);
    ncbi.file(TABLE, [status(400)]);
    expect(
      await clock.settle(outcome(services.genes.resolve(['TP53'], HUMAN, testContext()))),
    ).toMatchObject({ data: { reason: 'upstream_unavailable', host: 'ftp.ncbi.nlm.nih.gov' } });
  });

  it('fails for another organism, which has no such table', async () => {
    ncbi.datasets('gene/symbol/Erbb2/taxon/Mus%20musculus', [status(400)]);
    const read = services.genes.resolve(['Erbb2'], 'Mus musculus', testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'upstream_unavailable', host: 'api.ncbi.nlm.nih.gov' },
    });
  });

  it.each([
    ['an error', { error: { status: 500 } }],
    ['an error among its messages', { messages: [{ error: { gene_error_code: 'UNSPECIFIED' } }] }],
    ['another shape', { reports: 'none' }],
  ])('does not take %s inside a 200 for an answer without genes', async (_what, answer) => {
    ncbi.datasets('gene/symbol/Erbb2/taxon/Mus%20musculus', answer);
    const read = services.genes.resolve(['Erbb2'], 'Mus musculus', testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });
});

describe('the cache of found genes', () => {
  const path = 'gene/symbol/TP53/taxon/Homo%20sapiens';

  it('answers for a day without a request, and hands out copies', async () => {
    ncbi.datasets(path, fixtureJson('datasets/tp53.json'));
    const ctx = testContext();
    const [first] = (await resolve(['TP53'], HUMAN, ctx)).genes;
    if (first?.status === 'resolved') first.gene.synonyms.length = 0;
    const [second] = (await resolve(['TP53'], 'homo sapiens ', laterCall(ctx))).genes;
    expect(second).toMatchObject({ gene: { synonyms: ['P53', 'BCC7', 'LFS1', 'BMFS5', 'TRP53'] } });
    expect(asked()).toHaveLength(1);
    await clock.advance(24 * 60 * 60 * 1000);
    await resolve(['TP53']);
    expect(asked()).toHaveLength(2);
  });

  it('asks only for the names it does not hold, and keeps organisms apart', async () => {
    ncbi.datasets(path, fixtureJson('datasets/tp53.json'));
    ncbi.datasets('gene/symbol/IL8/taxon/Homo%20sapiens', fixtureJson('datasets/cap1.json'));
    ncbi.datasets('gene/symbol/TP53/taxon/Mus%20musculus', {});
    entrezFinds();
    await resolve(['TP53']);
    expect((await resolve(['IL8', 'TP53'])).genes.map(told)).toEqual([
      'IL8 is CXCL8 3576 by alias',
      'TP53 is TP53 7157 by symbol',
    ]);
    expect((await resolve(['TP53'], 'Mus musculus')).genes.map(told)).toEqual(['TP53 is unknown']);
  });

  it('asks again for a name NCBI did not know', async () => {
    ncbi.datasets(path, [{}, fixtureJson('datasets/tp53.json')]);
    expect((await resolve(['TP53'])).genes.map(told)).toEqual(['TP53 is unknown']);
    expect((await resolve(['TP53'])).genes.map(told)).toEqual(['TP53 is TP53 7157 by symbol']);
  });
});
