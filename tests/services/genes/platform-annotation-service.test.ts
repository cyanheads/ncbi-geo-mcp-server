/**
 * @fileoverview Tests for which genes a platform's rows measure, over cut tables of NCBI and of submitters.
 * @module tests/services/genes/platform-annotation-service.test
 */

import { describe, expect, it } from 'vitest';
import type { ResolvedGene } from '@/services/genes/gene-service.js';
import { findGeneRows, rowIdsNamingGene } from '@/services/genes/platform-annotation-service.js';
import type { FeatureAnnotation, PlatformAnnotation } from '@/services/ncbi/types.js';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText, gz, lines } from '../../helpers/fixtures.js';
import { brokenOff, status, useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

const GPL96 = 'platforms/GPLnnn/GPL96/annot/GPL96.annot.gz';
const gpl96 = fixtureText('platforms/GPL96.annot.txt');

const ofNcbi = (gpl = 'GPL96') => clock.settle(services.platforms.ncbi(gpl, testContext()));
const ofSubmitter = (gpl: string) => clock.settle(services.platforms.submitter(gpl, testContext()));

/** The viewer's answer for a platform. It ends its lines with CRLF, which Git would not keep in a fixture. */
const viewer = (acc: string, text: string) => {
  ncbi.missing(`platforms/GPL${acc.slice(3, -3)}nnn/${acc}/soft/${acc}_family.soft.gz`);
  ncbi.viewer({ acc }, text.replaceAll('\n', '\r\n'), { chunkBytes: 101 });
};

/** A submitter's table with the given columns after `ID`, read by the service. */
const made = (columns: string, ...rows: string[]) => {
  const text = lines(
    '^PLATFORM = GPL1',
    '!platform_table_begin',
    `ID\t${columns}`,
    ...rows,
    '!platform_table_end',
  );
  viewer('GPL1', text);
  return ofSubmitter('GPL1');
};

/** An annotation without its URL, with a line for each row: `ID | Gene IDs | symbols | Ensembl IDs`. */
const shown = ({ geneColumns, byFeature }: PlatformAnnotation) => ({
  geneColumns,
  rows: [...byFeature].map(([id, { geneIds, symbols, ensemblIds }]) =>
    [id, ...[geneIds, symbols, ensemblIds].map((each) => each.join(' '))].join(' | '),
  ),
});

describe("NCBI's annotation", () => {
  it('gives the genes of each row, and leaves out a row that names none', async () => {
    ncbi.file(GPL96, gz(gpl96), { chunkBytes: 211 });
    const annotation = await ofNcbi();
    expect(annotation).toMatchObject({
      gpl: 'GPL96',
      source: 'ncbi',
      date: '2016-08-09',
      geneColumns: ['Gene symbol', 'Gene ID'],
      url: `https://ftp.ncbi.nlm.nih.gov/geo/${GPL96}`,
    });
    expect(annotation?.byFeature.get('1007_s_at')).toEqual({
      featureId: '1007_s_at',
      geneIds: ['100616237', '780'],
      symbols: ['MIR4640', 'DDR1'],
      ensemblIds: [],
    });
    expect([...(annotation?.byFeature.keys() ?? [])]).toEqual([
      '1007_s_at',
      '1053_at',
      '117_at',
      '121_at',
      '201746_at',
      '211300_s_at',
      '216836_s_at',
    ]);
  });

  it('is undefined when NCBI has none for the platform, and is asked for again', async () => {
    ncbi.missing('platforms/GPL30nnn/GPL30838/annot/GPL30838.annot.gz');
    expect(await ofNcbi('GPL30838')).toBeUndefined();
    expect(await ofNcbi('GPL30838')).toBeUndefined();
    expect(ncbi.requests()).toHaveLength(2);
  });

  it('is downloaded once a week', async () => {
    ncbi.file(GPL96, gz(gpl96));
    const ctx = testContext();
    const first = await clock.settle(services.platforms.ncbi('GPL96', ctx));
    expect(await clock.settle(services.platforms.ncbi('GPL96', laterCall(ctx)))).toBe(first);
    expect(ncbi.requests()).toHaveLength(1);
    await clock.advance(7 * 24 * 60 * 60 * 1000);
    await ofNcbi();
    expect(ncbi.requests()).toHaveLength(2);
  });

  it('is kept for the 10 platforms read last', async () => {
    const requestsFor = async (n: number) => {
      const sent = ncbi.requests().length;
      await ofNcbi(`GPL${n}`);
      return ncbi.requests().length - sent;
    };
    for (let n = 1; n <= 11; n++) {
      ncbi.file(`platforms/GPLnnn/GPL${n}/annot/GPL${n}.annot.gz`, gz(gpl96));
      expect(await requestsFor(n)).toBe(1);
    }
    expect(await requestsFor(2)).toBe(0);
    expect(await requestsFor(1)).toBe(1);
  });

  const whole = gz(gpl96);
  it.each([
    ['its end marker is missing', gz(gpl96.replace('!platform_table_end\n', ''))],
    ['it ends before the header line', gz(gpl96.slice(0, gpl96.indexOf('ID\tGene title')))],
    ['the gzip data is cut short', whole.subarray(0, whole.byteLength - 200)],
  ])('fails when %s, after three reads, and never gives the part it has', async (_what, body) => {
    ncbi.file(GPL96, body);
    const read = services.platforms.ncbi('GPL96', testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'upstream_unavailable', host: 'ftp.ncbi.nlm.nih.gov' },
    });
    expect(ncbi.requests()).toHaveLength(3);
  });

  it('is read again when the download breaks off', async () => {
    ncbi.file(GPL96, [brokenOff(whole.subarray(0, 700)), whole]);
    expect((await ofNcbi())?.byFeature.size).toBe(7);
  });

  it('fails when the server does', async () => {
    ncbi.file(GPL96, [status(400)]);
    const read = services.platforms.ncbi('GPL96', testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'upstream_unavailable', status: 400 },
    });
  });

  it('fails on a table over 1024 MiB, and stops the download there', async () => {
    const megabyte = gz(`1\t${'x'.repeat(32 * 1024 - 3)}\n`.repeat(32));
    const start = gz('^Annotation\n!platform_table_begin\nID\tTitle\n');
    ncbi.file(GPL96, Buffer.concat([start, ...Array<Buffer>(1025).fill(megabyte)]));
    const read = services.platforms.ncbi('GPL96', testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'read_limit_exceeded', limitBytes: 1024 * 1024 * 1024 },
    });
    expect(ncbi.requests()).toHaveLength(1);
  });
});

describe('platform families', () => {
  const path = 'platforms/GPL13nnn/GPL13534/soft/GPL13534_family.soft.gz';
  const start = ['^DATABASE = GeoMiame', '!Database_name = GEO', '^PLATFORM = GPL13534'];
  const header =
    'ID\tGenome_Build\tCHR\tMAPINFO\tUCSC_RefGene_Name\tUCSC_RefGene_Group\tRelation_to_UCSC_CpG_Island';

  it('reads a platform prefix even when the family far exceeds the table limit', async () => {
    ncbi.file(
      path,
      gz(
        lines(
          ...start,
          '!platform_table_begin',
          header,
          'cg05575921\t37\t5\t373378\tAHRR;AHRR\tBody;Body\tN_Shore',
          'cg2\tGRCh38\tchr5\t373263\t\tBody\tS_Shelf;N_Shore',
          'cg3\t37\tchr0\t0\tAHRR\tBody\t',
          '!platform_table_end',
          '^SAMPLE = GSM1',
        ),
      ),
      { headers: { 'content-length': '145304415218' } },
    );
    const table = await ofSubmitter('GPL13534');
    expect(table.url).toBe(`https://ftp.ncbi.nlm.nih.gov/geo/${path}`);
    expect(table.byFeature.get('cg05575921')).toMatchObject({
      symbols: ['AHRR'],
      site: {
        genomeBuild: '37',
        chromosome: '5',
        position: 373378,
        geneRegions: ['Body'],
        island: 'N_Shore',
      },
    });
    expect(table.byFeature.get('cg2')?.site).toEqual({
      genomeBuild: 'GRCh38',
      chromosome: '5',
      position: 373263,
      island: 'S_Shelf;N_Shore',
    });
    expect(table.byFeature.get('cg3')).not.toHaveProperty('site');
  });

  it.each(['^SAMPLE = GSM1', '^SERIES = GSE1'])(
    'stops a platform without a table at %s',
    async (marker) => {
      ncbi.file(path, brokenOff(lines(...start, marker, '!platform_table_begin'), 'stall'));
      expect((await ofSubmitter('GPL13534')).byFeature.size).toBe(0);
    },
  );

  it('never uses a sample table to complete a truncated platform', async () => {
    ncbi.file(
      path,
      gz(lines(...start, '!platform_table_begin', header, '^SAMPLE = GSM1', '!platform_table_end')),
    );
    ncbi.viewer({ acc: 'GPL13534' }, '^PLATFORM = GPL13534\n!platform_table_begin\n');
    expect(
      await clock.settle(outcome(services.platforms.submitter('GPL13534', testContext()))),
    ).toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });

  it('keeps coordinates with either spelling and omits incomplete sites', async () => {
    const table = await made(
      'Chr\tMapInfo\tGenomeBuild\tSymbol',
      'a\t16\t28797601\t36\tATP2A1',
      'b\t16\t\t36\tB',
      'c\t16\t37\t\tC',
      'd\t\t37\t36\tD',
    );
    expect(table.byFeature.get('a')?.site).toEqual({
      chromosome: '16',
      position: 28797601,
      genomeBuild: '36',
    });
    for (const id of ['b', 'c', 'd']) expect(table.byFeature.get(id)).not.toHaveProperty('site');
  });
});

describe('EPIC manifest', () => {
  const path = 'platforms/GPL21nnn/GPL21145/suppl/GPL21145_MethylationEPIC_15073387_v-1-0.csv.gz';
  const rows = [
    '[Header],,',
    '[Assay],,',
    'Name,IlmnID,UCSC_RefGene_Name,CHR,MAPINFO,Genome_Build',
    '"A,B",cg1,AHRR;AHRR,5,373378,37',
    'C,cg2,,5,123,36',
  ];
  it('shares one parsed assay by URL and keeps the requesting platform', async () => {
    ncbi.file(path, gz(lines(...rows, '[Controls],,', 'X,ctrl,AHRR')));
    const first = await ofSubmitter('GPL23976');
    const second = await ofSubmitter('GPL21145');
    expect(first.gpl).toBe('GPL23976');
    expect(second.gpl).toBe('GPL21145');
    expect(second.byFeature).toBe(first.byFeature);
    expect(first.url).toBe(`https://ftp.ncbi.nlm.nih.gov/geo/${path}`);
    expect([...first.byFeature.keys()]).toEqual(['cg1', 'cg2']);
    expect(first.byFeature.get('cg1')?.symbols).toEqual(['AHRR']);
    expect(ncbi.requests()).toHaveLength(1);
  });
  it('rejects a missing Controls marker', async () => {
    ncbi.file(path, gz(lines(...rows)));
    expect(
      await clock.settle(outcome(services.platforms.submitter('GPL21145', testContext()))),
    ).toMatchObject({ data: { reason: 'upstream_unavailable', incomplete: true } });
  });
});

describe("a submitter's table", () => {
  it('names genes by symbol and Ensembl ID when it has no Gene IDs', async () => {
    viewer('GPL1390', fixtureText('platforms/GPL1390.txt'));
    const annotation = await ofSubmitter('GPL1390');
    expect(shown(annotation)).toEqual({
      geneColumns: ['GENE_NAME', 'Ensembl Gene ID'],
      rows: [
        '1 |  | Pro25G | ',
        '3 |  | FS | ENSG00000148288',
        '4 |  | I_1000682 | ',
        '1330 |  | TP53 | ENSG00000141510',
      ],
    });
    expect(annotation).toMatchObject({ gpl: 'GPL1390', source: 'submitter' });
    expect(annotation).not.toHaveProperty('date');
    expect(ncbi.requests('viewer')[0]?.params).toEqual({
      acc: 'GPL1390',
      targ: 'self',
      form: 'text',
      view: 'data',
    });
  });

  it('passes over columns whose contents are not what their name says', async () => {
    // GENE_NAME holds descriptions here, and ENSEMBL_ID holds transcripts.
    viewer('GPL891', fixtureText('platforms/GPL891.txt'));
    expect(shown(await ofSubmitter('GPL891'))).toEqual({
      geneColumns: ['GENE', 'GENE_SYMBOL'],
      rows: [
        '3 | 170734 | Zfp371 | ',
        '4 | 171183 | V1rc10 | ',
        '11434 | 13866 | Erbb2 | ',
        '20920 | 22059 | Trp53 | ',
      ],
    });
  });

  it('unpacks gene_assignment, each gene once and those with a Gene ID first', async () => {
    viewer('GPL6246', fixtureText('platforms/GPL6246.txt'));
    expect(shown(await ofSubmitter('GPL6246'))).toEqual({
      geneColumns: ['gene_assignment'],
      rows: [
        '10344614 | 100040658 | Gm2889 Gm16088 Gm14300 G430049J08Rik | ',
        '10344616 |  | Gm26206 | ',
        '10377550 | 22059 | Trp53 | ',
        '10504755 | 68188 13866 | Sympk Erbb2 | ',
      ],
    });
  });

  it.each([
    ['Gene IDs', 'GENE', ['1\t7157', '2\t672', '3\tNA'], ['1 | 7157 |  | ', '2 | 672 |  | ']],
    ['symbols', 'Gene', ['1\tTP53', '2\t---', '3\tBRCA1'], ['1 |  | TP53 | ', '3 |  | BRCA1 | ']],
  ])('reads a column called gene that holds %s', async (_what, column, rows, expected) => {
    expect(shown(await made(column, ...rows))).toEqual({ geneColumns: [column], rows: expected });
  });

  it.each([
    'ENTREZ_GENE_ID',
    'Entrez_Gene_ID',
    'Entrez ID',
    'GENE_ID',
    'Gene ID',
    'LOCUSLINK_ID',
    'ORF',
  ])('reads Gene IDs from a column called %s', async (column) => {
    expect(shown(await made(column, '1\t7157'))).toEqual({
      geneColumns: [column],
      rows: ['1 | 7157 |  | '],
    });
  });

  it.each(['Gene Symbol', 'GENE_SYMBOL', 'Symbol', 'ILMN_Gene', 'UCSC_RefGene_Name'])(
    'reads symbols from a column called %s',
    async (column) => {
      expect(shown(await made(column, '1\tTP53'))).toEqual({
        geneColumns: [column],
        rows: ['1 |  | TP53 | '],
      });
    },
  );

  it.each(['ORF', 'ORF_LIST', 'Locus_Tag', 'Platform_ORF', 'Gene ID'])(
    'reads systematic names from a column called %s',
    async (column) => {
      const { geneColumns, rows } = shown(await made(column, 'p1\tYFL039C', 'p2\tYER040W', 'p3\t'));
      expect(geneColumns).toEqual([column]);
      expect(rows).toEqual(['p1 |  | YFL039C | ', 'p2 |  | YER040W | ']);
    },
  );

  it('keeps a systematic name beside a symbol apart from it', async () => {
    const { byFeature } = await made(
      'ORF\tGENE_SYMBOL\tENTREZ_GENE_ID',
      'p1\tYFL039C\tACT1\t850504',
      'p2\tYER040W\t\t856763',
    );
    expect([...byFeature.values()]).toEqual([
      {
        featureId: 'p1',
        geneIds: ['850504'],
        symbols: ['ACT1'],
        locusTags: ['YFL039C'],
        ensemblIds: [],
      },
      { featureId: 'p2', geneIds: ['856763'], symbols: ['YER040W'], ensemblIds: [] },
    ]);
  });

  it('splits cells that hold several genes, whatever separates them, and names each once', async () => {
    const table = await made(
      'Symbol\tENTREZ_GENE_ID',
      'cg1\tTP53;TP53;WRAP53\t7157;7157;55135',
      'p2\tDDR1 /// MIR4640\t780 /// 100616237',
      'p3\tACE2,TMPRSS2\t59272|7113',
      'p4\tHLA-A // HLA-B\t3105//3106',
      'p5\tA /// ---\t1',
    );
    expect(shown(table).rows).toEqual([
      'cg1 | 7157 55135 | TP53 WRAP53 | ',
      'p2 | 780 100616237 | DDR1 MIR4640 | ',
      'p3 | 59272 7113 | ACE2 TMPRSS2 | ',
      'p4 | 3105 3106 | HLA-A HLA-B | ',
      'p5 | 1 | A | ',
    ]);
  });

  it('names each gene once in a cell that holds tens of thousands', async () => {
    const ids = Array.from({ length: 60_000 }, (_, n) => n + 1);
    const table = await made(
      'Symbol\tENTREZ_GENE_ID',
      `p1\t${[...ids, 1].map((id) => `S${id}`).join(';')}\t${[...ids, 1].join(';')}`,
    );
    const { geneIds, symbols } = table.byFeature.get('p1') ?? {};
    expect(geneIds).toHaveLength(60_000);
    expect(geneIds?.slice(0, 2)).toEqual(['1', '2']);
    expect(symbols).toHaveLength(60_000);
    expect(symbols?.at(-1)).toBe('S60000');
  });

  it('reads Ensembl gene IDs without their version, of any species, and no transcripts', async () => {
    const table = await made(
      'Ensembl',
      '1\tENSG00000141510.11 // ENSG00000141510.12',
      '2\tENSMUSG00000030483',
      '3\tENST00000372043',
    );
    expect(shown(table).rows).toEqual([
      '1 |  |  | ENSG00000141510',
      '2 |  |  | ENSMUSG00000030483',
    ]);
  });

  it('keeps a stray text in a column of Gene IDs from becoming one', async () => {
    const table = await made('GENE_ID', '1\t7157', '2\t672', '3\tcontrol');
    expect(shown(table).rows).toEqual(['1 | 7157 |  | ', '2 | 672 |  | ']);
  });

  it('finds the right column when another name is there twice', async () => {
    const table = await made('SPOT_ID\tSPOT_ID\tGENE', '1\ta\tb\t7157', '2\tc\td\t672');
    expect(shown(table)).toEqual({
      geneColumns: ['GENE'],
      rows: ['1 | 7157 |  | ', '2 | 672 |  | '],
    });
  });

  it('keeps rows and genes with the names of object properties', async () => {
    const table = await made('Symbol', '__proto__\tconstructor', 'toString\tvalueOf');
    expect(shown(table).rows).toEqual([
      '__proto__ |  | constructor | ',
      'toString |  | valueOf | ',
    ]);
  });

  it('says which columns it used, so that none is told from rows without a gene', async () => {
    expect(shown(await made('SEQUENCE', '1\tACGT'))).toEqual({ geneColumns: [], rows: [] });
    // A sequencer has fields and no table at all.
    viewer('GPL24676', '^PLATFORM = GPL24676\n!Platform_title = Illumina NovaSeq 6000\n');
    expect(shown(await ofSubmitter('GPL24676'))).toEqual({ geneColumns: [], rows: [] });
  });

  it('says which microRNAs its rows measure, also of rows that name no gene', async () => {
    // GPL8179, and a row of GPL18402.
    const { byFeature, geneColumns } = await made(
      'ILMN_Gene\tACCESSION_STRING',
      'a\thsa-miR-21\t',
      'b\t\tmir|hsa-miR-21-5p|mir|MIMAT0000076|mir|hsa-miR-21_v17.0|mir|MIMAT0000076',
      'c\tMIR21\tref|NR_029493',
      'd\t\t',
    );
    expect(geneColumns).toEqual(['ILMN_Gene']);
    const none = { geneIds: [], ensemblIds: [] };
    expect([...byFeature.values()]).toEqual([
      { featureId: 'a', ...none, symbols: ['hsa-miR-21'], microRNAs: ['hsa-miR-21'] },
      {
        featureId: 'b',
        ...none,
        symbols: [],
        microRNAs: ['hsa-miR-21-5p'],
        mirbaseIds: ['MIMAT0000076'],
      },
      { featureId: 'c', ...none, symbols: ['MIR21'] },
    ]);
  });

  it('fails when the table is cut short', async () => {
    const text = fixtureText('platforms/GPL891.txt').replace('!platform_table_end\n', '');
    viewer('GPL891', text);
    const read = services.platforms.submitter('GPL891', testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'upstream_unavailable', host: 'www.ncbi.nlm.nih.gov' },
    });
  });

  it.each(['not-found', 'private', 'deleted'])(
    'fails on the page for a %s record, which comes with status 200',
    async (page) => {
      ncbi.missing('platforms/GPLnnn/GPL891/soft/GPL891_family.soft.gz');
      ncbi.viewer({ acc: 'GPL891' }, fixtureText(`viewer/${page}.html`));
      const read = services.platforms.submitter('GPL891', testContext());
      expect(await clock.settle(outcome(read))).toMatchObject({
        data: { reason: 'upstream_unavailable' },
      });
    },
  );

  it('is kept apart from the annotation NCBI made for the same platform', async () => {
    ncbi.file(GPL96, gz(gpl96));
    viewer('GPL96', '^PLATFORM = GPL96\n');
    expect((await ofNcbi())?.byFeature.size).toBe(7);
    expect((await ofSubmitter('GPL96')).source).toBe('submitter');
    expect((await ofNcbi())?.source).toBe('ncbi');
    expect(ncbi.requests()).toHaveLength(3);
  });
});

describe('findGeneRows', () => {
  const gene = (
    input: string,
    geneId: string,
    symbol: string,
    { synonyms = [] as string[], ensemblIds = [] as string[], as = 'symbol' as const } = {},
  ): ResolvedGene => ({
    input,
    status: 'resolved',
    as,
    alsoAliasOf: [],
    gene: { taxId: 9606, geneId, symbol, synonyms, ensemblIds },
  });

  const annotation = (...rows: Partial<FeatureAnnotation>[]): PlatformAnnotation => ({
    gpl: 'GPL1',
    source: 'submitter',
    url: 'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GPL1',
    geneColumns: ['GENE'],
    byFeature: new Map(
      rows.map((row, index) => {
        const featureId = row.featureId ?? `row${index + 1}`;
        return [featureId, { geneIds: [], symbols: [], ensemblIds: [], ...row, featureId }];
      }),
    ),
  });

  const found = (table: PlatformAnnotation, ...genes: ResolvedGene[]) =>
    [...findGeneRows(table, genes)].map(
      ([input, rows]) =>
        `${input}: ${rows.map(({ featureId, via }) => `${featureId} by ${via}`).join(', ')}`,
    );

  it('finds only whole systematic IDs in probe names and accession lists', async () => {
    const table = await made(
      'Accessions\tProbeName\tGeneName',
      '27988\tAK068392|Os01g0884300|NA\tcontrol\tmRNA',
      '30866\tAB028185\tOs01g0884300|mRNA|AB028185\tmRNA',
      'other\txOs01g0884300\tOs01g08843001|mRNA\tmRNA',
    );
    const rice = gene('OsNAC6', '4325006', 'LOC4325006');
    rice.gene.locusTag = 'OSNPB_010884300';
    expect(found(table, rice)).toEqual(['OsNAC6: 27988 by locus_tag, 30866 by locus_tag']);
    expect(findGeneRows(table, [], ['Os01g0884300']).get('Os01g0884300')).toHaveLength(2);
    expect(found(table, gene('mRNA', '10', 'mRNA'))).toEqual(['mRNA: ']);
  });

  it("finds a gene's rows in a real table by Gene ID, in table order", async () => {
    ncbi.file(GPL96, gz(gpl96));
    const table = await ofNcbi();
    if (!table) throw new Error('no table');
    expect(
      found(
        table,
        gene('TP53', '7157', 'TP53', { synonyms: ['P53'] }),
        gene('DDR1', '780', 'DDR1'),
        gene('117', '117', 'ADCYAP1R1'),
        gene('ACE2', '59272', 'ACE2'),
      ),
    ).toEqual([
      'TP53: 201746_at by gene_id, 211300_s_at by gene_id',
      'DDR1: 1007_s_at by gene_id',
      // 117_at is a probe of HSPA6, not a row of Gene ID 117.
      '117: ',
      'ACE2: ',
    ]);
  });

  it("lets a row's Gene ID decide before its Ensembl ID, symbol, and aliases", () => {
    const table = annotation(
      { geneIds: ['1'], symbols: ['B'], ensemblIds: ['ENSG00000000002'] },
      { ensemblIds: ['ENSG00000000002'], symbols: ['A'] },
      { symbols: ['b'] },
      { symbols: ['OLDB'] },
    );
    expect(
      found(
        table,
        gene('A', '1', 'A'),
        gene('B', '2', 'B', { synonyms: ['oldb'], ensemblIds: ['ENSG00000000002'] }),
      ),
    ).toEqual(['A: row1 by gene_id', 'B: row2 by ensembl_id, row3 by symbol, row4 by alias']);
  });

  it("uses a symbol beside another gene's ID only when nothing better finds the gene", () => {
    const old = annotation({ geneIds: ['999'], symbols: ['TP53'] });
    const tp53 = gene('TP53', '7157', 'TP53', { synonyms: ['P53'] });
    expect(found(old, tp53)).toEqual(['TP53: row1 by symbol']);
    const newer = annotation({ geneIds: ['999'], symbols: ['TP53'] }, { geneIds: ['7157'] });
    expect(found(newer, tp53)).toEqual(['TP53: row2 by gene_id']);
    // An alias beside another gene's ID is that other gene's name.
    expect(found(annotation({ geneIds: ['999'], symbols: ['P53'] }), tp53)).toEqual(['TP53: ']);
  });

  it('finds a merged Gene ID where the table still has the old one', () => {
    const merged = { ...gene('92973', '51754', 'TMEM8B'), as: 'gene_id' as const };
    const table = annotation({ geneIds: ['92973'] }, { geneIds: ['51754'] });
    expect(found(table, merged)).toEqual(['92973: row1 by gene_id, row2 by gene_id']);
  });

  it('gives a row that measures several genes to each of them, and once to each', () => {
    const table = annotation({ geneIds: ['780', '100616237'], symbols: ['DDR1', 'MIR4640'] });
    expect(
      found(
        table,
        gene('DDR1', '780', 'DDR1'),
        gene('780', '780', 'DDR1'),
        gene('MIR4640', '100616237', 'MIR4640'),
      ),
    ).toEqual(['DDR1: row1 by gene_id', '780: row1 by gene_id', 'MIR4640: row1 by gene_id']);
  });

  it('finds a gene by its locus tag, in any case and beside a symbol, before its aliases', () => {
    const table = annotation(
      { symbols: ['At4g18960'] },
      { symbols: ['old name'], locusTags: ['AT4G18960'] },
      { symbols: ['AGAMOUS'] },
      { geneIds: ['999'], symbols: ['x'], locusTags: ['AT4G18960'] },
    );
    const ag = gene('AG', '827631', 'AG', { synonyms: ['AGAMOUS'] });
    const tagged = { ...ag, gene: { ...ag.gene, locusTag: 'AT4G18960' } };
    expect(found(table, tagged)).toEqual([
      'AG: row1 by locus_tag, row2 by locus_tag, row3 by alias',
    ]);
    expect(found(annotation({ geneIds: ['999'], locusTags: ['AT4G18960'] }), tagged)).toEqual([
      'AG: row1 by locus_tag',
    ]);
  });

  it('finds what NCBI has no gene for by what the table says', () => {
    const table = annotation(
      { symbols: ['sigA'] },
      { geneIds: ['12'], symbols: ['SigB'], locusTags: ['VC0001'] },
      { ensemblIds: ['ENSG00000000002'] },
    );
    const inputs = ['siga', 'sigB', 'vc0001', '012', 'ENSG00000000002.4', 'sigC'];
    expect(
      [...findGeneRows(table, [], inputs)].map(([input, rows]) => [
        input,
        ...rows.map(({ featureId, via }) => `${featureId} by ${via}`),
      ]),
    ).toEqual([
      ['siga', 'row1 by symbol'],
      ['sigB', 'row2 by symbol'],
      ['vc0001', 'row2 by locus_tag'],
      ['012', 'row2 by gene_id'],
      ['ENSG00000000002.4', 'row3 by ensembl_id'],
      ['sigC'],
    ]);
  });

  it('never reads a row ID as an identifier', () => {
    const table = annotation({ featureId: '7157' }, { featureId: 'TP53' });
    expect(found(table, gene('TP53', '7157', 'TP53'))).toEqual(['TP53: ']);
  });
});

describe('rowIdsNamingGene', () => {
  it('gives the symbol and the Ensembl IDs with and without _at, and never the Gene ID', () => {
    const tp53 = {
      taxId: 9606,
      geneId: '7157',
      symbol: 'TP53',
      synonyms: ['P53'],
      ensemblIds: ['ENSG00000141510'],
    };
    expect(rowIdsNamingGene(tp53)).toEqual(['TP53', 'ENSG00000141510', 'ENSG00000141510_at']);
    expect(rowIdsNamingGene({ taxId: 9606, geneId: '1', synonyms: [], ensemblIds: [] })).toEqual(
      [],
    );
  });

  it('gives a locus tag as NCBI and as tables write it', () => {
    const named = (locusTag: string) =>
      rowIdsNamingGene({ taxId: 1, geneId: '1', locusTag, synonyms: [], ensemblIds: [] });
    expect(named('YFL039C')).toEqual(['YFL039C', 'YFL039C_at']);
    expect(named('AT4G18960')).toEqual(['AT4G18960', 'AT4G18960_at', 'At4g18960', 'At4g18960_at']);
    expect(named('Dmel_CG4027')).toEqual(['CG4027', 'CG4027_at', 'Dmel_CG4027', 'Dmel_CG4027_at']);
  });
});
