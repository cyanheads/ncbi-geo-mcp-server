/**
 * @fileoverview Tests for GEO's search index: searches, record summaries and how long they are kept, the studies of a paper, and platforms by name.
 * @module tests/services/entrez/entrez-service.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import type { Gap } from '@/services/ncbi/types.js';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureJson } from '../../helpers/fixtures.js';
import { found, type SummaryFields, summaries, summary } from '../../helpers/geo-answers.js';
import { stalled, useNcbi } from '../../helpers/ncbi-router.js';
import { paperLinks, paperRecords, searchesSent } from '../../helpers/search-answers.js';
import { useServices } from '../../helpers/services.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

const saved = (name: string) => fixtureJson(`eutils/${name}.json`) as object;

const FIRST_20 = { offset: 0, limit: 20 };
const search = (page = FIRST_20, term = 'gse[ETYP]') =>
  clock.settle(services.entrez.search(term, page, testContext()));
const failedSearch = () =>
  clock.settle(outcome(services.entrez.search('x', FIRST_20, testContext())));

describe('search', () => {
  it('leaves a busy search queue to the primary requests and reports unread mentions', async () => {
    ncbi.eutils('esearch', { db: 'gds' }, found(['200144580']));
    ncbi.eutils('esearch', { db: 'pmc' }, found([]));
    ncbi.eutils('esummary', { db: 'pubmed' }, paperRecords({ '42960311': 'PMC13718877' }));
    ncbi.eutils('efetch', { db: 'pmc' }, [() => new Response('<pmc-articleset/>')]);
    const primary = () => services.entrez.search('gse[ETYP]', FIRST_20, testContext());
    // Fifteen searches fill five one-second windows without a key.
    const first = Array.from({ length: 15 }, primary);
    const gaps: Gap[] = [];
    const pmid = '42960311';
    const pmcid = 'PMC13718877';
    const [articles, paper, text, last] = await clock.settle(
      Promise.all([
        services.entrez.articlesNaming('GSE292137', gaps, testContext()),
        services.entrez.namedStudies({ pmid }, gaps, testContext()),
        services.entrez.namedStudies({ pmid, pmcid }, gaps, testContext()),
        primary(),
        ...first,
      ]),
    );
    expect(last.uids).toEqual(['200144580']);
    expect(articles).toBeUndefined();
    expect(paper).toEqual({});
    expect(text).toEqual({ pmcid });
    expect(gaps.map(({ part }) => part).sort()).toEqual([
      'PubMed Central ID',
      'PubMed Central full text',
      'PubMed Central mentions',
    ]);
    expect(ncbi.requests().map(({ params }) => params.db)).toEqual(Array(16).fill('gds'));
  });

  it('can finish an identified article while new mention lookups yield to searches', async () => {
    ncbi.eutils('esearch', { db: 'gds' }, found(['200144580']));
    ncbi.eutils('esearch', { db: 'pmc' }, found([]));
    ncbi.eutils('efetch', { db: 'pmc' }, [
      () =>
        new Response(
          '<pmc-articleset><article><front><article-meta><article-id pub-id-type="pmcid">PMC13718877</article-id><article-id pub-id-type="pmid">42960311</article-id></article-meta></front><body><p>GSE292137</p></body></article></pmc-articleset>',
        ),
    ]);
    const first = Array.from({ length: 9 }, () =>
      services.entrez.search('gse[ETYP]', FIRST_20, testContext()),
    );
    const paper = { pmid: '42960311', pmcid: 'PMC13718877' };
    const gaps: Gap[] = [];
    const [articles, text] = await clock.settle(
      Promise.all([
        services.entrez.articlesNaming('GSE292137', gaps, testContext()),
        services.entrez.namedStudies(paper, gaps, testContext()),
        ...first,
      ]),
    );
    expect(articles).toBeUndefined();
    expect(text.namedStudies).toEqual(['GSE292137']);
    expect(gaps.map(({ part }) => part)).toEqual(['PubMed Central mentions']);
  });

  it('posts one page of a search and reads what Entrez says of it', async () => {
    ncbi.eutils('esearch', {}, saved('esearch-gds-ranges'));
    const term = 'gse[ETYP] AND ("2020/01/01"[PDAT] : "2020/01/31"[PDAT])';
    expect(await search({ offset: 12_000, limit: 3 }, term)).toEqual({
      total: 899,
      uids: ['200144580', '200144574', '200144573'],
      read: 'gse[ETYP] AND ("2020/01/01"[PDAT] : "2020/01/31"[PDAT]) AND ("10"[n_samples] : "100000"[n_samples])',
      // Entrez counts both ends of a range as 0.
      termCounts: [[{ term: 'gse[ETYP]', count: 304_179 }]],
      notFound: [],
    });
    const [request] = ncbi.requests();
    expect(request).toMatchObject({
      method: 'POST',
      path: 'esearch.fcgi',
      params: { db: 'gds', term, retstart: '12000', retmax: '3', retmode: 'json' },
    });
    expect(request?.url).not.toContain('PDAT');
  });

  it('keeps the counts on both sides of a range, and those of one word together', async () => {
    ncbi.eutils('esearch', {}, saved('esearch-gds-range-zero'));
    expect((await search()).termCounts.map((filter) => filter.map(({ term }) => term))).toEqual([
      ['gse[ETYP]'],
      ['"cornea"[MeSH Terms]', 'cornea[All Fields]'],
      ['"human"[ORGN]'],
    ]);
  });

  it('counts nothing that NOT takes away, and one filter for an OR of several', async () => {
    const counted = (term: string) => ({ term, count: '7' });
    // gse[ETYP] AND ((a AND b) OR c) NOT (d OR e)
    const [type, a, b, c, d, e] = ['gse[ETYP]', 'a', 'b', 'c', 'd', 'e'].map(counted);
    const translationstack = [
      type,
      a,
      b,
      'AND',
      'GROUP',
      c,
      'OR',
      'GROUP',
      'AND',
      d,
      e,
      'OR',
      'GROUP',
      'NOT',
    ];
    ncbi.eutils('esearch', {}, { esearchresult: { count: '0', idlist: [], translationstack } });
    expect((await search()).termCounts.map((filter) => filter.map(({ term }) => term))).toEqual([
      ['gse[ETYP]'],
      ['a', 'b', 'c'],
    ]);
  });

  it.each([
    ['unquoted', 'esearch-gds-phrase-missing', ['zzzqqqxx[TITL]']],
    ['quoted', 'esearch-gds-quoted-missing', ['"tissue: kidneyzzz"[ATTR]']],
  ])(
    'reads the list of %s phrases that were not found, and no counts',
    async (_, name, phrases) => {
      ncbi.eutils('esearch', {}, saved(name));
      expect(await search()).toMatchObject({
        total: 0,
        uids: [],
        termCounts: [],
        notFound: phrases,
      });
    },
  );

  it('reads both lists of one answer', async () => {
    const { esearchresult } = found([], { notFound: ['"a"[SRC]'] })({});
    const errorlist = { phrasesnotfound: ['b[TITL]'], fieldsnotfound: [] };
    ncbi.eutils('esearch', {}, { esearchresult: { ...esearchresult, errorlist } });
    expect((await search()).notFound).toEqual(['b[TITL]', '"a"[SRC]']);
  });

  it('says that a range is upside down, where Entrez finds nothing and gives no error', async () => {
    ncbi.eutils('esearch', {}, saved('esearch-gds-bad-range'));
    const failure = await failedSearch();
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'empty_range' },
    });
    expect((failure as Error).message).toContain('Write the lower value first');
  });

  it('is empty past the last match, and when no records are asked for', async () => {
    ncbi.eutils('esearch', {}, found([], { total: 45 }));
    expect(await search({ offset: 45, limit: 20 })).toMatchObject({ total: 45, uids: [] });
    expect(await search({ offset: 0, limit: 0 })).toMatchObject({ total: 45, uids: [] });
  });

  it.each<[string, object]>([
    ['counts matches and lists none', found([], { total: 45 })({})],
    ['has no count', { esearchresult: { idlist: [] } }],
    ['has a count that is not a number', { esearchresult: { count: '', idlist: [] } }],
    ['reports an error', { esearchresult: { ERROR: 'Search Backend failed: secret detail' } }],
  ])('fails, and is not an empty result, when the answer %s', async (_, answer) => {
    ncbi.eutils('esearch', {}, answer);
    const failure = await failedSearch();
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', host: 'eutils.ncbi.nlm.nih.gov' },
    });
    expect((failure as Error).message).not.toContain('secret');
  });
});

const summariesOf = (uids: string[], ctx = testContext()) =>
  clock.settle(services.entrez.summaries(uids, ctx));

/** The UIDs of each `esummary` request so far. */
const asked = () =>
  ncbi
    .requests()
    .filter(({ path }) => path === 'esummary.fcgi')
    .map(({ params }) => params.id?.split(','));

describe('summaries', () => {
  it('read a study', async () => {
    ncbi.eutils('esummary', {}, saved('esummary-gds'));
    expect((await summariesOf(['200164073'])).get('200164073')).toEqual({
      uid: '200164073',
      accession: 'GSE164073',
      title: 'Response to SARS-CoV-2 infection in cornea, limbus and sclera from human donors',
      summary: expect.stringMatching(/^Here we report the transcriptional response to SARS-CoV-2/),
      organisms: ['Homo sapiens'],
      studyTypes: ['Expression profiling by high throughput sequencing'],
      platforms: ['GPL18573'],
      studies: ['GSE164073'],
      curatedDataSets: [],
      date: '2020-12-31',
      fileTypes: ['CSV'],
      sampleCount: 18,
      pmids: ['34022129'],
      bioproject: 'PRJNA688734',
      // Its SRP is a relation of the same name as a sample's SRX, and no SRX.
      geo2r: true,
    });
  });

  it('read lists, a DataSet, a sample, and a platform', async () => {
    ncbi.eutils('esummary', {}, saved('esummary-gds'));
    const uids = ['200142150', '200001297', '308409790', '100000570'];
    const [superSeries, curated, sample, platform] = [...(await summariesOf(uids)).values()];
    expect(superSeries).toMatchObject({
      platforms: ['GPL20301', 'GPL27921'],
      studyTypes: ['Expression profiling by high throughput sequencing', 'Other'],
      fileTypes: ['RCC', 'TXT'],
      pmids: [],
    });
    expect(curated).toMatchObject({
      curatedDataSets: ['GDS810'],
      fileTypes: ['CEL', 'EXP', 'RPT', 'TXT'],
    });
    expect(sample).toMatchObject({
      accession: 'GSM8409790',
      summary: 'Ambystoma mexicanum (sized 5 cm head to tail, aged 3 months)',
      studies: ['GSE272731'],
      srx: 'SRX25403916',
      geo2r: false,
    });
    // NCBI leaves these empty, which is not a count of 0 and not an empty name.
    expect(sample).not.toHaveProperty('sampleCount');
    expect(sample).not.toHaveProperty('bioproject');
    expect(platform).toMatchObject({
      accession: 'GPL570',
      technology: 'in situ oligonucleotide',
      sampleCount: 177_721,
      curatedDataSets: ['GDS651', 'GDS1237', 'GDS1249'],
    });
  });

  it('read NCBI’s own word on GEO2R, which can be no', async () => {
    ncbi.eutils('esummary', {}, saved('esummary-gds-search'));
    expect((await summariesOf(['200165477'])).get('200165477')?.geo2r).toBe(false);
  });

  it('leave out the records NCBI has none of, and ask for them again', async () => {
    ncbi.eutils('esummary', {}, saved('esummary-gds'));
    const uids = ['308409796', '200164073'];
    expect([...(await summariesOf(uids)).keys()]).toEqual(['200164073']);
    await summariesOf(uids);
    expect(asked()).toEqual([['308409796', '200164073'], ['308409796']]);
  });

  it('keep a count of 0, and a date only when there is one', async () => {
    const empty: SummaryFields = { n_samples: 0, pdat: '' };
    ncbi.eutils('esummary', {}, summaries([summary('GSE1', empty)]));
    const read = (await summariesOf(['200000001'])).get('200000001');
    expect(read?.sampleCount).toBe(0);
    expect(read).not.toHaveProperty('date');
    expect(read).not.toHaveProperty('summary');
  });

  it('replace an email address in the text', async () => {
    const prose = 'Counts on request from jane.doe@example.org.';
    ncbi.eutils('esummary', {}, summaries([summary('GSE1', { summary: prose })]));
    expect((await summariesOf(['200000001'])).get('200000001')?.summary).toBe(
      'Counts on request from [email removed].',
    );
  });

  it('come in the order asked for, whatever was read before', async () => {
    const uids = ['200000003', '200000001', '200000002'];
    ncbi.eutils('esummary', {}, summaries(['GSE1', 'GSE2', 'GSE3'].map((gse) => summary(gse))));
    const ctx = testContext();
    await summariesOf(['200000001'], ctx);
    expect([...(await summariesOf(uids, laterCall(ctx))).keys()]).toEqual(uids);
    expect(asked()).toEqual([['200000001'], ['200000003', '200000002']]);
  });

  it('are kept for 15 minutes', async () => {
    ncbi.eutils('esummary', {}, summaries([summary('GSE1')]));
    await summariesOf(['200000001']);
    await clock.advance(15 * 60_000 - 1);
    await summariesOf(['200000001']);
    expect(asked()).toHaveLength(1);
    await clock.advance(1);
    await summariesOf(['200000001']);
    expect(asked()).toHaveLength(2);
  });

  it('are kept for the 10,000 records read last', async () => {
    const uids = Array.from({ length: 10_001 }, (_, index) => String(300_000_001 + index));
    ncbi.eutils('esummary', {}, ({ id = '' }) => ({
      result: Object.fromEntries(id.split(',').map((uid) => [uid, { accession: uid, title: 't' }])),
    }));
    expect((await summariesOf(uids.slice(0, 10_000))).size).toBe(10_000);
    await summariesOf(uids.slice(10_000));
    const sent = asked().length;
    await summariesOf(uids.slice(1, 3));
    expect(asked()).toHaveLength(sent);
    await summariesOf(uids.slice(0, 1));
    expect(asked().at(-1)).toEqual(['300000001']);
    expect(asked()).toHaveLength(sent + 1);
  });

  it('are asked for 500 at a time, each once', async () => {
    const accessions = Array.from({ length: 1001 }, (_, index) => `GSM${index + 1}`);
    const records = accessions.map((gsm) => summary(gsm));
    ncbi.eutils('esummary', {}, summaries(records));
    const uids = records.map(({ uid }) => uid);
    const read = await summariesOf([...uids, ...uids.slice(0, 5)]);
    expect([...read.keys()]).toEqual(uids);
    expect(asked().map((batch) => batch?.length)).toEqual([500, 500, 1]);
    expect(asked().flat()).toEqual(uids);
  });

  it('need no request for no records', async () => {
    expect((await summariesOf([])).size).toBe(0);
    expect(ncbi.requests()).toEqual([]);
  });

  it.each<[string, object]>([
    ['leaves out a record it was asked for', { result: { uids: [] } }],
    [
      'gives another error for one',
      { result: { '200000001': { uid: '200000001', error: 'Invalid uid' } } },
    ],
    ['has a record without an accession', { result: { '200000001': { title: 'x' } } }],
    ['has no result', { esummaryresult: ['Invalid db name specified'] }],
  ])('fail when the answer %s', async (_, answer) => {
    ncbi.eutils('esummary', {}, answer);
    const read = services.entrez.summaries(['200000001'], testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('stop when the caller cancels', async () => {
    ncbi.eutils('esummary', {}, [stalled]);
    const caller = new AbortController();
    const read = outcome(
      services.entrez.summaries(['200000001'], testContext({ signal: caller.signal })),
    );
    await clock.tick();
    caller.abort(new Error('The caller left.'));
    expect(await read).not.toBeInstanceOf(Map);
    expect(ncbi.requests()[0]?.signal.aborted).toBe(true);
  });
});

const studiesFor = (publication: string) =>
  clock.settle(services.entrez.studiesForPaper(publication, testContext()));

describe('studiesForPaper', () => {
  it.each([
    '34022129',
    ' PMID: 34022129 ',
    'pmid34022129',
    'PMID 34022129',
    '034022129',
    'https://pubmed.ncbi.nlm.nih.gov/34022129/',
    'pubmed.ncbi.nlm.nih.gov/34022129#abstract',
    'https://www.ncbi.nlm.nih.gov/pubmed/34022129?dopt=Abstract',
    'HTTP://ncbi.nlm.nih.gov/pubmed/34022129',
    '(PMID: 34022129)',
    '[34022129]',
    '"34022129".',
  ])('reads %j as a PMID and gives its studies', async (publication) => {
    ncbi.eutils('elink', {}, paperLinks);
    expect(await studiesFor(publication)).toEqual({
      pmid: '34022129',
      accessions: ['GSE165477', 'GSE164073'],
    });
    expect(ncbi.requests()).toHaveLength(1);
    expect(ncbi.requests()[0]?.params).toMatchObject({
      dbfrom: 'pubmed',
      db: 'gds',
      id: '34022129',
    });
  });

  it.each([
    ['10.1016/j.stem.2021.04.028', '10.1016/j.stem.2021.04.028'],
    ['doi:10.1016/j.stem.2021.04.028.', '10.1016/j.stem.2021.04.028'],
    ['DOI: 10.1016/j.stem.2021.04.028', '10.1016/j.stem.2021.04.028'],
    ['https://doi.org/10.1016/j.stem.2021.04.028', '10.1016/j.stem.2021.04.028'],
    ['doi.org/10.1016/j.stem.2021.04.028', '10.1016/j.stem.2021.04.028'],
    ['10.1234/PMC1929138', '10.1234/PMC1929138'],
    ['http://dx.doi.org/10.1016/j.stem.2021.04.028?via=ihub#x', '10.1016/j.stem.2021.04.028'],
    ['10.1016/S0092–8674(00)81683–9', '10.1016/S0092-8674(00)81683-9'],
    ['https://doi.org/10.1016/S0092-8674%2800%2981683-9', '10.1016/S0092-8674(00)81683-9'],
    [
      '10.1002/(SICI)1097-0142(19990101)85:1<1::AID-CNCR1>3.0.CO;2-R',
      '10.1002/(SICI)1097-0142(19990101)85:1<1::AID-CNCR1>3.0.CO;2-R',
    ],
  ])('reads the DOI in %j', async (publication, doi) => {
    ncbi.eutils('esearch', { db: 'pubmed' }, found(['34022129']));
    ncbi.eutils('elink', {}, paperLinks);
    expect(await studiesFor(publication)).toEqual({
      pmid: '34022129',
      doi,
      accessions: ['GSE165477', 'GSE164073'],
    });
    expect(ncbi.requests()[0]?.params.term).toBe(`"${doi}"[doi]`);
  });

  it('reads a doi.org URL with its slash encoded', async () => {
    ncbi.eutils('esearch', { db: 'pubmed' }, found([]));
    const publication = 'https://doi.org/10.1016%2Fj.stem.2021.04.028';
    expect((await studiesFor(publication)).doi).toBe('10.1016/j.stem.2021.04.028');
  });

  it('reads a DOI that holds a quote as one term', async () => {
    ncbi.eutils('esearch', {}, found([]));
    await studiesFor('10.1234/a"[doi]OR"lupus');
    expect(ncbi.requests()[0]?.params.term).toBe('"10.1234/a [doi]OR lupus"[doi]');
  });

  it('asks nothing of GEO for a DOI that PubMed does not have', async () => {
    ncbi.eutils('esearch', { db: 'pubmed' }, found([]));
    const doi = '10.9999/none';
    expect(await studiesFor(doi)).toEqual({ doi, accessions: [] });
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('gives the studies of every record PubMed has for a DOI, each once', async () => {
    ncbi.eutils('esearch', { db: 'pubmed' }, found(['36213965', '34022129']));
    ncbi.eutils('elink', {}, saved('elink-pubmed-gds'));
    expect(await studiesFor('10.1234/twice')).toEqual({
      pmid: '36213965',
      doi: '10.1234/twice',
      accessions: 'GSE196218 GSE196217 GSE196216 GSE196215 GSE165477 GSE164073'.split(' '),
    });
    expect(ncbi.requests().at(-1)?.params.id).toBe('36213965,34022129');
  });

  it('does not say that PubMed lacks a DOI it counted and did not list', async () => {
    ncbi.eutils('esearch', { db: 'pubmed' }, found([], { total: 1 }));
    const read = services.entrez.studiesForPaper('10.1234/unlisted', testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });

  it.each([
    'PMC8126605',
    'pmc8126605',
    ' PMC 8126605 ',
    'PMC08126605',
    'PMCID: PMC8126605',
    'PMC ID PMC8126605.',
    'pmc-id: PMC8126605;',
    'PMCID:8126605',
    'pmc:PMC8126605',
    'PMC8126605.1',
    '(PMCID: PMC8126605.2)',
    '“PMC8126605”',
    'PMC\u00a08126605',
    'https://www.ncbi.nlm.nih.gov/pmc/articles/PMC8126605/',
    'http://ncbi.nlm.nih.gov/pmc/articles/PMC8126605',
    'www.ncbi.nlm.nih.gov/labs/pmc/articles/PMC8126605/#Sec12',
    'https://www.ncbi.nlm.nih.gov/pmc/articles/PMC8126605.1/pdf/main.pdf',
    'https://pmc.ncbi.nlm.nih.gov/articles/PMC8126605/',
    'pmc.ncbi.nlm.nih.gov/articles/pmc8126605?report=classic',
    'https://pmc.ncbi.nlm.nih.gov/articles/PMC8126605/pdf/nihms-1693453.pdf',
    '<https://pmc.ncbi.nlm.nih.gov/articles/PMC8126605.1>.',
    'https://europepmc.org/article/PMC/PMC8126605',
    'https://www.europepmc.org/article/pmc/pmc8126605#abstract',
    'europepmc.org/article/PMC/8126605',
    'https://europepmc.org/articles/PMC8126605?pdf=render',
    'https://europepmc.org/articles/PMC8126605/bin/table1.xlsx',
  ])('reads the PMCID in %j', async (publication) => {
    ncbi.eutils('esearch', { db: 'pubmed' }, found(['34022129']));
    ncbi.eutils('esummary', { db: 'pubmed' }, paperRecords({ '34022129': 'PMC8126605' }));
    ncbi.eutils('elink', {}, paperLinks);
    expect(await studiesFor(publication)).toEqual({
      pmid: '34022129',
      pmcid: 'PMC8126605',
      accessions: ['GSE165477', 'GSE164073'],
    });
    const [search, records, links] = ncbi.requests();
    expect(search?.params.term).toBe('"PMC8126605"[aid]');
    expect(records?.params.id).toBe('34022129');
    expect(links?.params.id).toBe('34022129');
  });

  it.each([
    'PMID: 34022129.',
    '(PMID 34022129)',
    'https://pmc.ncbi.nlm.nih.gov/articles/pmid/34022129/',
    'https://www.ncbi.nlm.nih.gov/pmc/articles/pmid/34022129',
    'https://europepmc.org/article/MED/34022129',
    'https://europepmc.org/abstract/med/34022129?x=1',
  ])('reads the PMID in %j', async (publication) => {
    ncbi.eutils('elink', {}, paperLinks);
    expect(await studiesFor(publication)).toMatchObject({ pmid: '34022129' });
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('takes only the paper whose own PMCID was asked for', async () => {
    ncbi.eutils('esearch', { db: 'pubmed' }, found(['39041813', '34022129', '11111111']));
    const papers = { '39041813': 'PMC11370257', '34022129': 'PMC100', '11111111': undefined };
    ncbi.eutils('esummary', { db: 'pubmed' }, paperRecords(papers));
    ncbi.eutils('elink', {}, paperLinks);
    expect(await studiesFor('PMC100')).toMatchObject({ pmid: '34022129', pmcid: 'PMC100' });
    expect(ncbi.requests().at(-1)?.params.id).toBe('34022129');
  });

  it('takes it although another candidate has no summary', async () => {
    ncbi.eutils('esearch', { db: 'pubmed' }, found(['39041813', '34022129'], { total: 900 }));
    ncbi.eutils('esummary', { db: 'pubmed' }, paperRecords({ '34022129': 'PMC100' }));
    ncbi.eutils('elink', {}, paperLinks);
    expect(await studiesFor('PMC100')).toMatchObject({ pmid: '34022129' });
  });

  it('has no PMID for a PMCID that no candidate has', async () => {
    ncbi.eutils('esearch', { db: 'pubmed' }, found(['39041813']));
    ncbi.eutils('esummary', { db: 'pubmed' }, paperRecords({ '39041813': 'PMC11370257' }));
    expect(await studiesFor('PMC100')).toEqual({ pmcid: 'PMC100', accessions: [] });
    expect(ncbi.requests()).toHaveLength(2);
  });

  it('has no PMID for a PMCID that PubMed does not have, after one request', async () => {
    ncbi.eutils('esearch', { db: 'pubmed' }, found([]));
    expect(await studiesFor('PMC99999999')).toEqual({ pmcid: 'PMC99999999', accessions: [] });
    expect(ncbi.requests()).toHaveLength(1);
  });

  it.each([
    ['a candidate has no summary', found(['39041813']), paperRecords({})],
    [
      'there are more candidates than it read',
      found(['39041813'], { total: 2 }),
      paperRecords({ '39041813': 'PMC11370257' }),
    ],
    ['the candidates are not listed', found([], { total: 1 }), paperRecords({})],
  ])('does not say that PubMed lacks a PMCID when %s', async (_case, candidates, records) => {
    ncbi.eutils('esearch', { db: 'pubmed' }, candidates);
    ncbi.eutils('esummary', { db: 'pubmed' }, records);
    const read = services.entrez.studiesForPaper('PMC100', testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('has none for a paper without links', async () => {
    ncbi.eutils('elink', {}, saved('elink-pubmed-gds-none'));
    expect(await studiesFor('99999999')).toEqual({ pmid: '99999999', accessions: [] });
  });

  it('does not treat a missing link set as a paper without studies', async () => {
    ncbi.eutils('elink', {}, { linksets: [] });
    const read = services.entrez.studiesForPaper('34022129', testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('leaves out linked platforms, samples, and DataSets', async () => {
    const linksetdbs = [
      { links: ['300000005', '200000007', '100000570'] },
      { links: ['810', '200000007', '200000003'] },
    ];
    ncbi.eutils('elink', {}, { linksets: [{ linksetdbs }] });
    expect((await studiesFor('1')).accessions).toEqual(['GSE7', 'GSE3']);
  });

  it.each([
    'PMC',
    'PMC0',
    'PMC1234567890',
    'PMC8126605 and PMC100',
    'PMID: 34022129; PMCID: PMC8126605',
    '8126605.1',
    'NIHMS1693453',
    'https://pmc.ncbi.nlm.nih.gov/articles/',
    'https://pmc.ncbi.nlm.nih.gov/articles/PMC8126605x/',
    'https://example.org/articles/PMC8126605/',
    'https://www.ncbi.nlm.nih.gov/pmc/?term=PMC8126605',
    'https://europepmc.org/article/PPR/PPR123456',
    'GSE164073',
    '0',
    '10.1',
    '10.1016',
    'https://doi.org/10.1016/%zz',
    'https://www.nature.com/articles/s41586-020-2649-2',
    'Smith et al. 2021',
    // A number in brackets is a place in a list of references, or a year.
    '[12]',
    '(2021)',
    '[12].',
    '',
  ])('refuses %j', async (publication) => {
    const read = services.entrez.studiesForPaper(publication, testContext());
    const failure = await clock.settle(outcome(read));
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_publication' },
    });
    expect((failure as Error).message).toBe(
      `"${publication}" is not the PMID, PMCID, or DOI of one paper, alone or in a PubMed, PubMed Central, Europe PMC, or doi.org URL.`,
    );
    expect(ncbi.requests()).toEqual([]);
  });

  it('fails when the links cannot be read, and does not say that there are none', async () => {
    ncbi.eutils('elink', {}, { linksets: [{ ERROR: 'Unable to obtain query' }] });
    const read = services.entrez.studiesForPaper('34022129', testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });
});

type PlatformSpec = [accession: string, title: string, organisms: string, samples?: number];

/** GEO's answers when these platforms match, or when they are the first of `total`. */
function servePlatforms(platforms: PlatformSpec[], total = platforms.length): void {
  const records = platforms.map(([accession, title, taxon, samples]) =>
    summary(accession, { title, taxon, n_samples: samples ?? '' }),
  );
  const uids = records.map(({ uid }) => uid);
  ncbi.eutils('esearch', {}, found(uids, { total }));
  ncbi.eutils('esummary', {}, summaries(records));
}

const platform = (name: string, organism?: string) =>
  clock.settle(services.entrez.platform(name, organism, testContext()));
const failedPlatform = async (name: string, organism?: string) =>
  (await clock.settle(
    outcome(services.entrez.platform(name, organism, testContext())),
  )) as Error & { data: { reason: string; total?: number; candidates?: { accession: string }[] } };

const HUMAN = 'Homo sapiens';
const MOUSE = 'Mus musculus';

describe('platform', () => {
  it.each(['GPL570', ' gpl570 ', 'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GPL570'])(
    'takes the accession in %j without a request',
    async (typed) => {
      expect(await platform(typed)).toBe('GPL570');
      expect(ncbi.requests()).toEqual([]);
    },
  );

  it('looks for an accession of another kind in titles, and finds no platform', async () => {
    ncbi.eutils('esearch', {}, found([], { notFound: ['"GSE164073"[TITL]'] }));
    expect(await failedPlatform('GSE164073')).toMatchObject({
      data: { reason: 'unknown_platform' },
    });
  });

  it('takes the only platform with every word of the name', async () => {
    servePlatforms([['GPL11154', 'Illumina HiSeq 2000 (Homo sapiens)', HUMAN, 5]]);
    expect(await platform('HiSeq 2000')).toBe('GPL11154');
    expect(searchesSent(ncbi)).toEqual([
      { term: 'gpl[ETYP] AND ("HiSeq"[TITL]) AND ("2000"[TITL])', offset: 0, limit: 500 },
    ]);
  });

  const NOVASEQ: PlatformSpec[] = [
    [
      'GPL37570',
      'Illumina NovaSeq 6000 (Homo sapiens; West Nile virus)',
      `${HUMAN}; West Nile virus`,
    ],
    ['GPL37392', 'illumina NovaSeq 6000 (Homo sapiens)', HUMAN, 9],
    [
      'GPL36854',
      'Illumina NovaSeq 6000 (Gallus gallus; Homo sapiens)',
      `Gallus gallus; ${HUMAN}`,
      14,
    ],
    ['GPL24676', 'Illumina NovaSeq 6000 (Homo sapiens)', HUMAN, 400_000],
  ];

  it('takes the platform titled so for one organism, in the letter case typed', async () => {
    servePlatforms(NOVASEQ);
    expect(await platform('Illumina NovaSeq 6000', 'human')).toBe('GPL24676');
    expect(await platform('illumina NovaSeq 6000', 'human')).toBe('GPL37392');
    expect(searchesSent(ncbi)[0]?.term).toBe(
      'gpl[ETYP] AND ("human"[ORGN]) AND ("Illumina"[TITL]) AND ("NovaSeq"[TITL]) AND ("6000"[TITL])',
    );
  });

  it('takes a whole title before all else', async () => {
    servePlatforms(NOVASEQ);
    expect(await platform('Illumina NovaSeq 6000 (Gallus gallus; Homo sapiens)')).toBe('GPL36854');
  });

  it.each([
    ['without the code in brackets', 'Affymetrix Human Genome U133 Plus 2.0 Array'],
    ['with the code', '[HG-U133_Plus_2] Affymetrix Human Genome U133 Plus 2.0 Array'],
    ['in another letter case', 'affymetrix human genome u133 plus 2.0 array'],
    ['pasted', 'Affymetrix\u00a0Human Genome U133 Plus 2.0 Array\u200b'],
  ])('takes an array by its title %s', async (_, name) => {
    const title = '[HG-U133_Plus_2] Affymetrix Human Genome U133 Plus 2.0 Array';
    servePlatforms([
      ['GPL17811', `${title} [Brainarray Version 17.1.0]`, HUMAN, 100],
      ['GPL570', title, HUMAN, 177_721],
      ['GPL9099', `${title} (altered CDF)`, HUMAN, 20],
    ]);
    expect(await platform(name)).toBe('GPL570');
  });

  it.each(['Universite Array 2.0', 'Université Array 2.0'])(
    'takes %j whichever of the two has the accent, the one spelled the same first',
    async (name) => {
      servePlatforms([
        ['GPL10', 'Université Array 2.0 prototype', HUMAN, 90],
        ['GPL11', 'Université Array 2.0 (Homo sapiens)', HUMAN, 3],
      ]);
      expect(await platform(name)).toBe('GPL11');
      servePlatforms([
        ['GPL12', 'Universite Array 2.0', HUMAN, 3],
        ['GPL13', 'Université Array 2.0', HUMAN, 3],
      ]);
      expect(await platform(name)).toBe(name.includes('é') ? 'GPL13' : 'GPL12');
    },
  );

  it('takes the one with samples among platforms of the same title', async () => {
    servePlatforms([
      ['GPL5', 'Mouse array', MOUSE],
      ['GPL6', 'Mouse array', MOUSE, 0],
      ['GPL7', 'Mouse array', MOUSE, 40],
    ]);
    expect(await platform('Mouse array')).toBe('GPL7');
  });

  it('refuses a name that several organisms have, and lists only the ones titled so', async () => {
    servePlatforms([
      ['GPL1', 'Illumina NovaSeq 6000 prototype', HUMAN, 90],
      ['GPL24247', 'Illumina NovaSeq 6000 (Mus musculus)', MOUSE, 30],
      ['GPL24676', 'Illumina NovaSeq 6000 (Homo sapiens)', HUMAN, 40],
    ]);
    const failure = await failedPlatform('Illumina NovaSeq 6000');
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'ambiguous_platform',
        total: 2,
        candidates: [
          { accession: 'GPL24676', title: 'Illumina NovaSeq 6000 (Homo sapiens)', sampleCount: 40 },
          { accession: 'GPL24247', title: 'Illumina NovaSeq 6000 (Mus musculus)', sampleCount: 30 },
        ],
      },
    });
    expect(failure.message).toBe(
      '"Illumina NovaSeq 6000" matches 2 GEO platforms. GPL24676 Illumina NovaSeq 6000 (Homo sapiens), 40 samples; GPL24247 Illumina NovaSeq 6000 (Mus musculus), 30 samples.',
    );
  });

  it('refuses part of a title, and versions of one title', async () => {
    servePlatforms([
      ['GPL6480', 'Agilent-014850 4x44K G4112F (Probe Name version)', HUMAN, 9],
      ['GPL4133', 'Agilent-014850 4x44K G4112F (Feature Number version)', HUMAN, 12],
    ]);
    const failure = await failedPlatform('Agilent-014850 4x44K G4112F');
    expect(failure.data).toMatchObject({ reason: 'ambiguous_platform', total: 2 });
    expect(failure.data.candidates?.map(({ accession }) => accession)).toEqual([
      'GPL4133',
      'GPL6480',
    ]);
  });

  it('refuses a name no title has', async () => {
    ncbi.eutils('esearch', {}, found([], { notFound: ['"NovaSeek"[TITL]'] }));
    expect(await failedPlatform('NovaSeek 6000', 'human')).toMatchObject({
      data: { reason: 'unknown_platform' },
      message: 'No GEO platform for human has every word of "NovaSeek 6000" in its title.',
    });
  });

  it('says so when it is the organism that Entrez does not know', async () => {
    ncbi.eutils('esearch', {}, found([], { notFound: ['"humn"[ORGN]'] }));
    expect(await failedPlatform('NovaSeq', 'humn')).toMatchObject({
      data: { reason: 'unknown_platform' },
      message: 'Entrez knows no organism "humn", so platform "NovaSeq" was not found.',
    });
  });

  it('refuses a name without a word before any request', async () => {
    expect(await failedPlatform('--')).toMatchObject({ data: { reason: 'unsearchable_text' } });
    expect(ncbi.requests()).toEqual([]);
  });

  describe('when more than 500 match', () => {
    /** Platforms GPL1001 on, with 1,000 samples and up. */
    const large = (count: number): PlatformSpec[] =>
      Array.from({ length: count }, (_, index) => [
        `GPL${1001 + index}`,
        `Array ${index}`,
        HUMAN,
        1000 + index,
      ]);
    const withAtLeast = (samples: number) =>
      `gpl[ETYP] AND ("Array"[TITL]) AND ("${samples}"[NSAM] : "999999999"[NSAM])`;

    it('lists the 20 with the most samples', async () => {
      const first = Array.from({ length: 500 }, (_, index) => String(100_100_000 - index));
      ncbi.eutils('esearch', {}, found(first, { total: 7000 }));
      ncbi.eutils('esearch', { term: withAtLeast(10_000) }, found(['100000570']));
      const records = large(25).map(([accession, title, taxon, samples = 0]) =>
        summary(accession, { title, taxon, n_samples: samples }),
      );
      ncbi.eutils('esearch', { term: withAtLeast(1000) }, found(records.map(({ uid }) => uid)));
      ncbi.eutils('esummary', {}, summaries(records));

      const failure = await failedPlatform('Array');
      expect(failure.data).toMatchObject({ reason: 'ambiguous_platform', total: 7000 });
      const listed = failure.data.candidates?.map(({ accession }) => accession);
      expect(listed).toHaveLength(20);
      expect([listed?.[0], listed?.at(-1)]).toEqual(['GPL1025', 'GPL1006']);
      expect(failure.message).toContain(
        '"Array" matches 7000 GEO platforms. The 20 with the most samples: GPL1025 Array 24, 1024 samples;',
      );
      // Only the platforms that can be listed are read.
      expect(asked()).toEqual([records.map(({ uid }) => uid)]);
    });

    it('takes a whole title among those read, and no other form of it', async () => {
      const records: PlatformSpec[] = [['GPL9', 'Mouse Array (Mus musculus)', MOUSE, 50_000]];
      servePlatforms([...records, ...large(20)], 7000);
      expect(await platform('Mouse Array (Mus musculus)')).toBe('GPL9');
      // Another platform titled so can be among the ones that were not read.
      expect((await failedPlatform('Mouse Array')).data).toMatchObject({
        reason: 'ambiguous_platform',
        total: 7000,
      });
    });
  });
});
