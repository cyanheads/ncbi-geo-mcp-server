/**
 * @fileoverview Tests for the queries built from search filters, the study list of a search by type, and what an answer says about each filter.
 * @module tests/services/entrez/query-builder.test
 */

import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  buildPlatformQuery,
  buildSampleQuery,
  buildStudyQuery,
  type EntrezQuery,
  isStudyUid,
  type Misses,
  queryAsRead,
  readMisses,
  resolveStudyScope,
  type SampleFilters,
  type StudyFilters,
  type StudyScope,
  studyOfUid,
} from '@/services/entrez/query-builder.js';
import { resolveStudyTypes } from '@/services/entrez/study-types.js';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureJson } from '../../helpers/fixtures.js';
import { found, summaries, summary } from '../../helpers/geo-answers.js';
import { useNcbi } from '../../helpers/ncbi-router.js';
import { searchesSent } from '../../helpers/search-answers.js';
import { useServices } from '../../helpers/services.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

/** What a study query adds to `gse[ETYP] AND `. */
function sent(filters: StudyFilters): string {
  const { term } = buildStudyQuery(filters);
  expect(term.startsWith('gse[ETYP] AND ')).toBe(true);
  return term.slice('gse[ETYP] AND '.length);
}

function refusal(filters: StudyFilters): McpError {
  try {
    buildStudyQuery(filters);
  } catch (error) {
    return error as McpError;
  }
  throw new Error('The query was built.');
}

describe('a study query', () => {
  it('asks for studies that meet every filter', () => {
    const { term } = buildStudyQuery({
      query: 'lupus OR SLE',
      organism: 'human',
      attributes: [
        { names: ['tissue'], values: ['kidney'] },
        { names: ['Sex'], values: [] },
      ],
      source: 'renal cortex',
      platform: 'GPL570',
      studies: ['GSE1', 'GSE2'],
      fileTypes: ['CEL', 'txt'],
      releasedFrom: '2020-01-01',
      releasedTo: '2020-12-31',
      studyTypes: ['expression profiling by array', 'other'],
      author: 'Smith J',
      institute: 'NIH',
      data: 'ncbi_counts',
      minSamples: 10,
      maxSamples: 50,
    });
    expect(term.split(' AND ')).toEqual([
      'gse[ETYP]',
      '(lupus OR SLE)',
      '("human"[ORGN])',
      '("tissue: kidney"[ATTR])',
      '("Sex"[ATNM])',
      '("renal"[SRC])',
      '("cortex"[SRC])',
      '("GPL570"[ACCN])',
      '("GSE1"[ACCN] OR "GSE2"[ACCN])',
      '("CEL"[SFIL] OR "txt"[SFIL])',
      '("2020/01/01"[PDAT] : "2020/12/31"[PDAT])',
      '("expression profiling by array"[GTYP] OR "other"[GTYP])',
      '(Smith J[AUTH])',
      '("NIH"[INST])',
      '"rnaseq counts"[FILT]',
      '("10"[NSAM] : "50"[NSAM])',
    ]);
  });

  it('leaves out what is not asked for', () => {
    expect(buildStudyQuery({})).toEqual({
      term: 'gse[ETYP]',
      conditions: [],
      authorReadings: [],
      signsIgnored: [],
    });
    expect(buildStudyQuery({ data: 'any', query: undefined, attributes: [] }).term).toBe(
      'gse[ETYP]',
    );
  });

  it('finds the studies with values by either of the marks GEO gives them', () => {
    expect(sent({ data: 'standard_matrix' })).toBe('("geo2r"[FILT] OR "rnaseq counts"[FILT])');
  });

  it.each<[string, StudyFilters]>([
    ['("2020/01/05"[PDAT] : "3000/12/31"[PDAT])', { releasedFrom: '2020-01-05' }],
    ['("0001/01/01"[PDAT] : "2020/01/05"[PDAT])', { releasedTo: '2020-01-05' }],
    [
      '("2020/01/05"[PDAT] : "2020/01/05"[PDAT])',
      { releasedFrom: '2020-01-05', releasedTo: '2020-01-05' },
    ],
    ['("5"[NSAM] : "999999999"[NSAM])', { minSamples: 5 }],
    ['("0"[NSAM] : "5"[NSAM])', { maxSamples: 5 }],
    ['("5"[NSAM] : "5"[NSAM])', { minSamples: 5, maxSamples: 5 }],
  ])('sends the range %s', (range, filters) => {
    expect(sent(filters)).toBe(range);
  });

  it.each(['2020–01–05', ' 2020/01/05', '2020-01-05T00:00:00Z', 'Jan 5, 2020', '5 January 2020'])(
    'reads the date %j',
    (releasedFrom) => {
      expect(sent({ releasedFrom })).toBe('("2020/01/05"[PDAT] : "3000/12/31"[PDAT])');
    },
  );

  it.each<[string, string, StudyFilters]>([
    [
      'empty_range',
      'released_from 2020-02-01 is after released_to 2020-01-31',
      { releasedFrom: '2020-02-01', releasedTo: '2020-01-31' },
    ],
    ['empty_range', 'min_samples 5 is more than max_samples 4', { minSamples: 5, maxSamples: 4 }],
    ['invalid_date', '"2021-02-29" is not a date', { releasedFrom: '2021-02-29' }],
    ['invalid_date', '"last week" is not a date', { releasedTo: 'last week' }],
    ['invalid_date', '"before 2020-01-01" is not a date', { releasedFrom: 'before 2020-01-01' }],
    [
      'invalid_date',
      '"2020-01-01 to 2021-06-30" is not a date',
      { releasedFrom: '2020-01-01 to 2021-06-30' },
    ],
    // March in one country, and April in another.
    ['invalid_date', '"03/04/2020" is not a date', { releasedTo: '03/04/2020' }],
    [
      'missing_attribute_name',
      'has the values kidney, liver and no names',
      { attributes: [{ names: [], values: ['kidney', 'liver'] }] },
    ],
    ['unsearchable_text', '"肝" in organism', { organism: '肝' }],
    ['unsearchable_text', '"肝" in source', { source: 'liver 肝' }],
    ['unsearchable_text', '"肝" in attributes', { attributes: [{ names: ['肝'], values: [] }] }],
    [
      'unsearchable_text',
      '"肝" in attributes',
      { attributes: [{ names: ['tissue'], values: ['liver', '肝'] }] },
    ],
    ['unsearchable_text', '"伟" in author', { author: 'Zhang 伟' }],
    ['unsearchable_text', '"復旦大学" in institute', { institute: '復旦大学' }],
    ['unsearchable_text', '"-" in file_types', { fileTypes: ['CEL', '-'] }],
  ])('refuses with %s: %s', (reason, message, filters) => {
    const failure = refusal(filters);
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason },
    });
    expect(failure.message).toContain(message);
  });

  it.each<StudyFilters>([{ studies: [] }, { fileTypes: [] }])(
    'never widens a search to everything for an empty list, %j',
    (filters) => {
      expect(() => buildStudyQuery(filters)).toThrow('at least one term');
    },
  );
});

describe('values', () => {
  it.each([
    ['liver" OR "kidney', '"liver OR kidney"'],
    ['liver” OR “kidney', '"liver OR kidney"'],
    ['liver"[ORGN]) OR ("x', '"liver [ORGN]) OR ( x"'],
    ['liver AND kidney', '"liver AND kidney"'],
    ['NOT liver', '"NOT liver"'],
    ['liver[TITL]', '"liver[TITL]"'],
    ['liver) OR (kidney', '"liver) OR (kidney"'],
    ['liver*', '"liver*"'],
    ['liver\\', '"liver\\"'],
    ['liver\\"', '"liver\\"'],
  ])('are one quoted term each, whatever is in them: %j', (typed, term) => {
    expect(sent({ institute: typed })).toBe(`(${term}[INST])`);
    expect(sent({ organism: typed })).toBe(`(${term}[ORGN])`);
    expect(sent({ attributes: [{ names: ['tissue'], values: [typed] }] })).toBe(
      `("tissue: ${term.slice(1)}[ATTR])`,
    );
    expect(sent({ attributes: [{ names: [typed], values: [] }] })).toBe(`(${term}[ATNM])`);
  });

  it.each<[string, StudyFilters, string]>([
    ['organism', { organism: '\u00a0Homo\u00a0sapiens ' }, '("Homo sapiens"[ORGN])'],
    [
      'institute',
      { institute: 'St. Jude Children’s Research Hospital' },
      '("St. Jude Children\'s Research Hospital"[INST])',
    ],
    ['source', { source: 'Barrett’s esophagus' }, '("Barrett\'s"[SRC]) AND ("esophagus"[SRC])'],
    [
      'attributes',
      { attributes: [{ names: ['cell‑line'], values: ['MDA–MB–231', '“HeLa”'] }] },
      '("cell-line: MDA-MB-231"[ATTR] OR "cell-line: HeLa"[ATTR])',
    ],
    ['author', { author: 'O’Brien‐Smith K' }, "(O'Brien-Smith K[AUTH])"],
    ['fileTypes', { fileTypes: ['.ｃｓｖ'] }, '(".csv"[SFIL])'],
  ])('pasted into %s are sent in plain characters', (_, filters, term) => {
    expect(sent(filters)).toBe(term);
  });

  it('are the same in either Unicode form of an accent', () => {
    const filters = (form: 'NFC' | 'NFD'): StudyFilters => {
      const text = 'Université de Montréal'.normalize(form);
      return {
        attributes: [{ names: [text], values: [text] }],
        author: 'García M'.normalize(form),
        institute: text,
        organism: text,
        query: text,
        source: text,
      };
    };
    expect('García'.normalize('NFD')).not.toBe('García'.normalize('NFC'));
    expect(sent(filters('NFD'))).toBe(sent(filters('NFC')));
    expect(sent(filters('NFD'))).toContain('"Université de Montréal"[INST]');
  });
});

describe('organism', () => {
  it.each([
    ['9606', '"txid9606"'],
    [' 10090 ', '"txid10090"'],
    ['txid9606', '"txid9606"'],
    ['C. elegans', '"C. elegans"'],
  ])('reads %j', (typed, term) => {
    expect(sent({ organism: typed })).toBe(`(${term}[ORGN])`);
  });

  it.each(['9606\u200b', '９６０６'])('reads the pasted taxonomy ID %j', (typed) => {
    expect(sent({ organism: typed })).toBe('("txid9606"[ORGN])');
  });
});

describe('attributes', () => {
  it('search every name with every value, and any of them is enough', () => {
    const attributes = [{ names: ['Sex', 'gender'], values: ['female', 'F'] }];
    expect(sent({ attributes })).toBe(
      '("Sex: female"[ATTR] OR "Sex: F"[ATTR] OR "gender: female"[ATTR] OR "gender: F"[ATTR])',
    );
  });

  it('must all hold when there are several', () => {
    const attributes = [
      { names: ['Sex'], values: ['F'] },
      { names: ['age', 'Age'], values: [] },
    ];
    expect(sent({ attributes })).toBe('("Sex: F"[ATTR]) AND ("age"[ATNM] OR "Age"[ATNM])');
  });

  it.each([
    ['Trp53-/-', true],
    ['Il10 -/-, WT', true],
    ['flox/-;cre', true],
    ['CD4+ T cells', true],
    ['CD8– T cells', true],
    ['−', true],
    ['>65', true],
    ['<0.05', true],
    ['-80', true],
    ['stored at −80 °C', true],
    ['log2 (-1.5)', true],
    ['6*', true],
    ['DRB1*04:01', true],
    ['IL-6', false],
    ['65-70', false],
    ['T-cell', false],
    ['10%', false],
  ])('say whether Entrez ignores a sign in %j: %s', (value, isIgnored) => {
    const attributes = [{ names: ['x1', 'x2'], values: [value, 'plain'] }];
    expect(buildStudyQuery({ attributes }).signsIgnored).toEqual(isIgnored ? [value] : []);
  });
});

describe('source', () => {
  it.each([
    ['whole blood', ['whole', 'blood']],
    ['Liver from mice, treated with DMSO', ['Liver', 'mice', 'treated', 'DMSO']],
    ['liver liver', ['liver']],
    ['peripheral blood; PBMC', ['peripheral', 'blood', 'PBMC']],
    ['liver (left lobe)', ['liver', 'left', 'lobe']],
    ['CD4+ T cells', ['CD4', 'T', 'cells']],
    // Numbers, `A`, `I`, `no`, and `without` are in the index only beside another word.
    ['HCT 116 cells', ['HCT 116', 'cells']],
    ['day 7 blood', ['day 7', 'blood']],
    ['24 h', ['24 h']],
    ['influenza A virus', ['influenza A', 'virus']],
    ['collagen type I and II', ['collagen', 'type I', 'II']],
    ['no treatment', ['no treatment']],
    ['cells without serum', ['cells', 'without serum']],
    ['kidney, 3', ['kidney', '3']],
    ['kidney AND liver', ['kidney', 'liver']],
    ['kidney"[SRC] OR "liver', ['kidney [SRC', 'OR', 'liver']],
    // Function words alone are looked up all the same, so that the answer can say what was not found.
    ['the', ['the']],
  ])('looks up the words of %j', (source, words) => {
    expect(sent({ source }).split(' AND ')).toEqual(words.map((word) => `("${word}"[SRC])`));
  });
});

describe('author', () => {
  it.each([
    ['Smith', 'Smith'],
    ['Smith J', 'Smith J'],
    ['Smith JA', 'Smith JA'],
    ['Smith J A', 'Smith JA'],
    ['Smith J.A.', 'Smith JA'],
    ['smith j', 'smith j'],
    ['Smith, J.A.', 'Smith JA'],
    ['Smith, Jane', 'Smith J'],
    ['Smith, Jane A', 'Smith JA'],
    ['Smith, Jane A.', 'Smith JA'],
    ['Smith, J. Anna', 'Smith J'],
    ['Wang, Xiao Ming', 'Wang X'],

    ['Jane A. Smith', 'Smith JA'],
    ['Vincent J van der Berg', 'van der Berg VJ'],
    ['J. Smith', 'Smith J'],
    ['J.A. Smith', 'Smith JA'],
    ['J.-P. Dupont', 'Dupont JP'],
    ['van der Berg, Vincent', 'van der Berg V'],
    ['de la Cruz MJ', 'de la Cruz MJ'],
    ["O'Brien K", "O'Brien K"],
    ['García-López M', 'García-López M'],
    ['XU J', 'XU J'],
  ])('reads %j in one way', (author, reading) => {
    const query = buildStudyQuery({ author });
    expect(query.term).toBe(`gse[ETYP] AND (${reading}[AUTH])`);
    expect(query.authorReadings).toEqual([]);
  });

  it.each([
    ['Jane Smith', ['Jane Smith', 'Smith J', 'Jane S']],
    ['Zhang Wei', ['Zhang Wei', 'Wei Z', 'Zhang W']],
    ['Jean‐Pierre Dupont', ['Jean-Pierre Dupont', 'Dupont J', 'Jean-Pierre D']],
    [
      'Ludwig van der Berg',
      ['Ludwig van der Berg', 'van der Berg L', 'der Berg L', 'Berg L', 'Ludwig v'],
    ],
  ])('searches every reading of %j and names them', (author, readings) => {
    const query = buildStudyQuery({ author });
    expect(query.authorReadings).toEqual(readings);
    expect(query.term).toBe(
      `gse[ETYP] AND (${readings.map((reading) => `${reading}[AUTH]`).join(' OR ')})`,
    );
  });

  it('quotes a family name that Entrez would read as an operator', () => {
    expect(sent({ author: 'Or D' })).toBe('("Or D"[AUTH])');
    expect(sent({ author: 'Not, Anna' })).toBe('("Not A"[AUTH])');
  });

  it.each(['Smith OR Jones', 'Smith"[AUTH] OR liver', 'Smith) OR (liver', 'Smith*'])(
    'finds no syntax in %j',
    (author) => {
      const term = sent({ author });
      expect(term).toMatch(/^\([^()"*[]+\[AUTH\](?: OR [^()"*[]+\[AUTH\])*\)$/);
      expect(term).not.toMatch(/Smith OR|\) OR/);
    },
  );

  // Two capitals can be a family name or initials.
  it.each([
    ['LI Wei', ['Wei LI', 'LI W']],
    ['WU Wei Min', ['Wei Min WU', 'WU W']],
    ['JA Smith', ['Smith JA', 'JA S']],
  ])('searches both orders of %j', (author, readings) => {
    expect(buildStudyQuery({ author }).authorReadings).toEqual(readings);
  });

  it.each(['J.A. Smith', 'J A Smith', 'J Smith', 'Smith JA', 'Smith, JA'])(
    'searches %j one way',
    (author) => {
      expect(buildStudyQuery({ author }).authorReadings).toEqual([]);
    },
  );
});

describe('file types', () => {
  it('drop what GEO does not index, the compression', () => {
    expect(sent({ fileTypes: ['.csv.gz', 'H5AD', 'CEL.GZ', 'bed.bz2'] })).toBe(
      '(".csv"[SFIL] OR "H5AD"[SFIL] OR "CEL"[SFIL] OR "bed"[SFIL])',
    );
  });
});

const RNA_SEQ = resolveStudyTypes('RNA-seq');

/** The scope a sample query is built with. */
function scopeOf(accessions: string[], studyTypes = RNA_SEQ): StudyScope {
  const query = buildStudyQuery({ studyTypes });
  const answer = { total: accessions.length, uids: [], read: '', termCounts: [], notFound: [] };
  const studiesMatched = accessions.length;
  return { accessions, complete: true, search: { query, answer }, studiesMatched, studyTypes };
}

describe('a sample query', () => {
  it.each([
    ['sequencing', '"SRA"[STYP]'],
    ['rna_array', '"rna"[STYP]'],
    ['genomic_array', '"genomic"[STYP]'],
  ] as const)('limits samples to %s', (sampleType, term) => {
    expect(buildSampleQuery({ sampleType, source: 'liver' }).term).toBe(
      `gsm[ETYP] AND ("liver"[SRC]) AND ${term}`,
    );
  });

  // A study of several types also has samples of the other ones.
  it.each([
    ['RNA-seq', ' AND "high throughput sequencing"[PTYP]'],
    ['microarray', ' NOT "high throughput sequencing"[PTYP]'],
    ['proteomics', ''],
    ['other', ''],
  ])('stays within the studies of %s and the samples of its technology', (type, technology) => {
    const scope = scopeOf(['GSE9', 'GSE8'], resolveStudyTypes(type));
    expect(buildSampleQuery({ query: 'lupus' }, scope).term).toBe(
      `gsm[ETYP] AND (lupus) AND (GSE9[ACCN] OR GSE8[ACCN])${technology}`,
    );
  });

  it('is never built over a scope without studies, which would search every sample', () => {
    expect(() => buildSampleQuery({}, scopeOf([]))).toThrow('at least one term');
  });
});

describe('a platform query', () => {
  it.each([
    ['Illumina NovaSeq 6000', ['Illumina', 'NovaSeq', '6000']],
    ['NovaSeq 6000 (Homo sapiens)', ['NovaSeq', '6000', 'Homo', 'sapiens']],
    ['HiSeq 2500 (Mus musculus;Homo sapiens)', 'HiSeq 2500 Mus musculus Homo sapiens'.split(' ')],
    ['[HG-U133A] Affymetrix Array', ['HG-U133A', 'Affymetrix', 'Array']],
    ['Agilent–014850 “4x44K”', ['Agilent-014850', '4x44K']],
    ['array for the human', ['array', 'human']],
    ['Human Gene 1.0, Human', ['Human', 'Gene', '1.0']],
  ])('looks up the words of %j in titles', (name, words) => {
    const terms = words.map((word) => ` AND ("${word}"[TITL])`).join('');
    expect(buildPlatformQuery(name, undefined).term).toBe(`gpl[ETYP]${terms}`);
  });

  it('can be for one organism and for platforms with many samples', () => {
    expect(buildPlatformQuery('NovaSeq', '9606', 1000).term).toBe(
      'gpl[ETYP] AND ("txid9606"[ORGN]) AND ("NovaSeq"[TITL]) AND ("1000"[NSAM] : "999999999"[NSAM])',
    );
  });

  it('needs a word', () => {
    expect(() => buildPlatformQuery('--', undefined)).toThrow('"--" in platform');
  });
});

describe('study UIDs', () => {
  it('are told from those of platforms, samples, and DataSets', () => {
    expect(['200000001', '200164073', '299999999'].map(isStudyUid)).toEqual([true, true, true]);
    expect(['810', '100000570', '300000001'].map(isStudyUid)).toEqual([false, false, false]);
    expect(studyOfUid('200164073')).toBe('GSE164073');
  });
});

describe('the studies of a type', () => {
  // A list is kept by the process, so each test asks about an organism of its own.
  const scope = (filters: SampleFilters, types = RNA_SEQ, ctx = testContext()) =>
    clock.settle(resolveStudyScope(filters, types, ctx));

  /** UIDs of `count` studies, newest first, down to GSE1001. */
  const uids = (count: number) =>
    Array.from({ length: count }, (_, index) => String(200_001_000 + count - index));

  it('are searched with the filters GEO has for studies', async () => {
    ncbi.eutils('esearch', {}, found(['200000009', '200000007']));
    const { accessions, complete, oldestStudyReleased, studiesMatched, studyTypes } = await scope({
      organism: 'all filters',
      attributes: [{ names: ['tissue'], values: ['liver'] }],
      source: 'liver',
      platform: 'GPL570',
      studies: ['GSE9', 'GSE7'],
      releasedFrom: '2020-01-01',
      query: 'lupus',
      fileTypes: ['CEL'],
      sampleType: 'sequencing',
    });
    expect(accessions).toEqual(['GSE9', 'GSE7']);
    expect({ complete, oldestStudyReleased, studiesMatched, studyTypes }).toEqual({
      complete: true,
      oldestStudyReleased: undefined,
      studiesMatched: 2,
      studyTypes: ['expression profiling by high throughput sequencing'],
    });
    expect(searchesSent(ncbi)).toEqual([
      {
        term: 'gse[ETYP] AND ("all filters"[ORGN]) AND ("tissue: liver"[ATTR]) AND ("liver"[SRC]) AND ("GPL570"[ACCN]) AND ("GSE9"[ACCN] OR "GSE7"[ACCN]) AND ("2020/01/01"[PDAT] : "3000/12/31"[PDAT]) AND ("expression profiling by high throughput sequencing"[GTYP])',
        offset: 0,
        limit: 10_000,
      },
    ]);
  });

  it('are the newest 10,000 when more match, with the date they go back to', async () => {
    ncbi.eutils('esearch', {}, found(uids(10_000), { total: 151_199 }));
    ncbi.eutils('esummary', {}, summaries([summary('GSE1001', { pdat: '2017/03/09' })]));
    const found10k = await scope({ organism: 'over the limit' });
    expect(found10k).toMatchObject({
      complete: false,
      oldestStudyReleased: '2017-03-09',
      studiesMatched: 151_199,
    });
    expect(found10k.accessions).toHaveLength(10_000);
    expect([found10k.accessions[0], found10k.accessions.at(-1)]).toEqual(['GSE11000', 'GSE1001']);
    expect(ncbi.requests('eutils').at(-1)?.params.id).toBe('200001001');
  });

  it('are complete at exactly 10,000', async () => {
    ncbi.eutils('esearch', {}, found(uids(10_000)));
    const { complete, accessions } = await scope({ organism: 'at the limit' });
    expect([complete, accessions.length]).toEqual([true, 10_000]);
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('are still incomplete when NCBI has no summary of the oldest', async () => {
    ncbi.eutils('esearch', {}, found(uids(10_000), { total: 10_001 }));
    ncbi.eutils('esummary', {}, summaries([]));
    const cut = await scope({ organism: 'no summary' });
    expect(cut.complete).toBe(false);
    expect(cut).not.toHaveProperty('oldestStudyReleased');
  });

  it('are kept for 15 minutes', async () => {
    ncbi.eutils('esearch', {}, found(['200000009']));
    const ctx = testContext();
    const filters = { organism: 'kept' };
    await scope(filters, RNA_SEQ, ctx);
    await clock.advance(15 * 60_000 - 1);
    // What the study search does not use makes no difference.
    const { accessions } = await scope({ ...filters, query: 'lupus' }, RNA_SEQ, laterCall(ctx));
    expect(accessions).toEqual(['GSE9']);
    expect(ncbi.requests()).toHaveLength(1);
    await scope(filters, resolveStudyTypes('microarray'));
    expect(ncbi.requests()).toHaveLength(2);
    await clock.advance(1);
    await scope(filters);
    expect(ncbi.requests()).toHaveLength(3);
  });

  it('are asked for again when none was found or the search failed', async () => {
    const filters = { organism: 'none yet' };
    ncbi.eutils('esearch', {}, found([]));
    expect(await scope(filters)).toMatchObject({ accessions: [], complete: true });
    ncbi.eutils('esearch', {}, { esearchresult: { ERROR: 'Search Backend failed' } });
    const failed = resolveStudyScope(filters, RNA_SEQ, testContext());
    expect(await clock.settle(outcome(failed))).toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
    ncbi.eutils('esearch', {}, found(['200000009']));
    expect(await scope(filters)).toMatchObject({ accessions: ['GSE9'] });
  });
});

/** What a real or made-up answer of `esearch` says about a query. */
async function missesOf(query: EntrezQuery, answer: object): Promise<Misses> {
  ncbi.eutils('esearch', {}, answer);
  const page = { offset: 0, limit: 0 };
  const read = await clock.settle(services.entrez.search(query.term, page, testContext()));
  return readMisses(query, read);
}

const saved = (name: string) => fixtureJson(`eutils/esearch-gds-${name}.json`) as object;

describe('misses', () => {
  it('name a word of the query that no record has, when nothing was counted', async () => {
    const query = buildStudyQuery({ query: 'lupus AND zzzqqqxx[TITL]' });
    expect(await missesOf(query, saved('phrase-missing'))).toEqual({
      attributes: [],
      counts: [],
      phrases: ['zzzqqqxx[TITL]'],
    });
  });

  it('name an attribute that no record has', async () => {
    const attributes = [{ names: ['tissue'], values: ['kidneyzzz'] }];
    const query = buildSampleQuery({ attributes, organism: 'human' });
    expect(await missesOf(query, saved('quoted-missing'))).toEqual({
      attributes: [['tissue: kidneyzzz']],
      counts: [],
      phrases: [],
    });
  });

  it('leave out a spelling when another one matched', async () => {
    const attributes = [{ names: ['tissue'], values: ['kidney', 'kidneyzzz'] }];
    const query = buildSampleQuery({ attributes });
    expect(await missesOf(query, saved('quoted-missing-in-or'))).toEqual({
      attributes: [],
      counts: [[{ term: '"tissue: kidney"[ATTR]', count: 61_736 }]],
      phrases: [],
    });
  });

  it('give the count of each term when every one matches alone', async () => {
    const attributes = [
      { names: ['Sex'], values: ['female'] },
      { names: ['tissue'], values: ['kidney'] },
    ];
    const query = buildSampleQuery({ attributes, organism: 'axolotl' });
    expect(await missesOf(query, saved('zero'))).toEqual({
      attributes: [],
      counts: [
        [{ term: '"Sex: female"[ATTR]', count: 409_413 }],
        [{ term: '"tissue: kidney"[ATTR]', count: 61_736 }],
        [{ term: '"Ambystoma mexicanum"[Organism]', count: 5831 }],
      ],
      phrases: [],
    });
  });

  it('leave out both ends of a range, which Entrez counts as 0', async () => {
    const query = buildStudyQuery({
      query: 'cornea',
      organism: 'human',
      releasedFrom: '2031-01-01',
    });
    expect(await missesOf(query, saved('range-zero'))).toEqual({
      attributes: [],
      counts: [
        [
          { term: '"cornea"[MeSH Terms]', count: 6330 },
          { term: 'cornea[All Fields]', count: 5722 },
        ],
        [{ term: '"human"[ORGN]', count: 4_825_649 }],
      ],
      phrases: [],
    });
  });

  it('count a term that matches no record at all', async () => {
    const attributes = [{ names: ['Sex', 'gender'], values: ['f3male'] }];
    const query = buildSampleQuery({ attributes });
    const counts = { '"Sex: f3male"[ATTR]': 0, '"gender: f3male"[ATTR]': 0 };
    expect(await missesOf(query, found([], { counts }))).toMatchObject({
      attributes: [['Sex: f3male', 'gender: f3male']],
      phrases: [],
    });
  });

  it('name each value that stands for itself, though another one matched', async () => {
    const query = buildStudyQuery({
      studies: ['GSE1', 'GSE999999'],
      fileTypes: ['.csv.gz', 'zzz'],
      source: 'liver zzqx',
      institute: 'NIHH',
    });
    const notFound = [
      '"GSE999999"[ACCN]',
      '"zzz"[SFIL]',
      '".csv"[SFIL]',
      '"zzqx"[SRC]',
      '"NIHH"[INST]',
    ];
    expect((await missesOf(query, found([], { notFound }))).phrases).toEqual([
      'zzqx',
      'GSE999999',
      '.csv.gz',
      'zzz',
      'NIHH',
    ]);
  });

  it('name an author once, and only when no reading matched', async () => {
    const query = buildStudyQuery({ author: 'Jane Smith' });
    const readings = ['Jane Smith[AUTH]', 'Smith J[AUTH]', 'Jane S[AUTH]'];
    const two = found(['200000009'], { notFound: readings.slice(0, 2) });
    expect((await missesOf(query, two)).phrases).toEqual([]);
    const all = found([], { notFound: readings });
    expect((await missesOf(query, all)).phrases).toEqual(['Jane Smith']);
  });

  it.each([
    ['ø', 'o'],
    ['ł', 'l'],
    ['æ', 'ae'],
    ['ß', 'ss'],
    ['đ', 'd'],
    ['ð', 'eth'],
    ['þ', 'thorn'],
    ['œ', 'oe'],
    ['ı', 'i'],
    ['ɨ', 'i'],
    ['å', 'a'],
    ['ŋ', ' eng'],
    ['ħ', 'h'],
    ['ŧ', 't'],
    ['ƶ', 'z'],
    ['ə', ''],
  ])('say %s as the caller typed it, where Entrez writes "%s"', async (letter, written) => {
    const author = `zq${letter}xv`;
    const { phrases } = await missesOf(buildStudyQuery({ author }), saved('letters'));
    expect(phrases[0]).toBe(author);
    expect(phrases).not.toContain(`zq${written}xv[AUTH]`);
  });

  it('say Greek letters and the micro sign as the caller typed them', async () => {
    const values = ['TGF-β zzqx', '10 µM zzqx'];
    const query = buildSampleQuery({ attributes: [{ names: ['treatment'], values }] });
    const notFound = ['"treatment: TGF-beta zzqx"[ATTR]', '"treatment: 10 microM zzqx"[ATTR]'];
    expect(await missesOf(query, found([], { notFound }))).toMatchObject({
      attributes: [['treatment: TGF-β zzqx', 'treatment: 10 µM zzqx']],
      phrases: [],
    });
  });

  it('say an accent as the caller typed it, in either Unicode form', async () => {
    for (const form of ['NFC', 'NFD'] as const) {
      const institute = 'Zürich Zzqx'.normalize(form);
      const answer = found([], { notFound: ['"Zurich Zzqx"[INST]'] });
      expect((await missesOf(buildStudyQuery({ institute }), answer)).phrases).toEqual([institute]);
    }
  });
});

describe('a query over the studies of a type, as Entrez read it', () => {
  // The studies of the saved answer, as the search for them found them.
  const STUDIES =
    `166916 201446 182746 200423 196098 184948 192477 183645 182296 157716 165901 136546 151535 132325 132317 122939
    111213 95355 121737 106269 116788 116777 108493 103087 92429 78034 74372 34394`
      .split(/\s+/)
      .map((number) => `GSE${number}`);
  const filters = { query: 'cornea', organism: 'axolotl', releasedTo: '2023-01-01' };

  it('names the list and does not spell it out, nor count its studies one by one', async () => {
    const query = buildSampleQuery(filters, scopeOf(STUDIES));
    ncbi.eutils('esearch', {}, saved('scope-zero'));
    const page = { offset: 0, limit: 20 };
    const answer = await clock.settle(services.entrez.search(query.term, page, testContext()));
    expect(queryAsRead(query, answer)).toBe(
      'gsm[ETYP] AND ("cornea"[MeSH Terms] OR cornea[All Fields]) AND "axolotl"[ORGN] AND ("0001/01/01"[PDAT] : "2023/01/01"[PDAT]) AND (28 studies of type expression profiling by high throughput sequencing) AND "high throughput sequencing"[PTYP]',
    );
    expect(readMisses(query, answer)).toEqual({
      attributes: [],
      counts: [
        [
          { term: '"cornea"[MeSH Terms]', count: 6330 },
          { term: 'cornea[All Fields]', count: 5722 },
        ],
        [{ term: '"axolotl"[ORGN]', count: 5831 }],
      ],
      phrases: [],
    });
  });

  it('is left as it is when the list is short, and when there is none', () => {
    const answer = { total: 0, uids: [], termCounts: [], notFound: [] };
    const short = buildSampleQuery({}, scopeOf(['GSE9', 'GSE8']));
    expect(queryAsRead(short, { ...answer, read: short.term })).toBe(short.term);
    expect(queryAsRead(buildSampleQuery({}), { ...answer, read: 'gsm[ETYP]' })).toBe('gsm[ETYP]');
  });

  it('counts a study the caller asked about when there is no list', async () => {
    const query = buildSampleQuery({ query: 'GSE164073[ACCN]' });
    const answer = found([], { counts: { 'gsm[ETYP]': 8_918_159, 'GSE164073[ACCN]': 19 } });
    expect((await missesOf(query, answer)).counts).toEqual([
      [{ term: 'GSE164073[ACCN]', count: 19 }],
    ]);
  });
});
