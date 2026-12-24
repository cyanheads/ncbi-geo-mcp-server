/**
 * @fileoverview Tests for `ncbigeo_search_samples`: samples counted by study and listed, a scan that stops short, the two searches behind `study_type`, what is said when nothing matches, and how a call fails.
 * @module tests/tools/definitions/search-samples.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchSamplesTool } from '@/mcp-server/tools/definitions/search-samples.tool.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureJson } from '../../helpers/fixtures.js';
import {
  type FoundOptions,
  found,
  type SummaryFields,
  summaries,
  summary,
  uidOf,
} from '../../helpers/geo-answers.js';
import { ODD_TEXTS, textOf, toHtml } from '../../helpers/markdown.js';
import { stalled, status, useNcbi } from '../../helpers/ncbi-router.js';
import {
  answerBy,
  expectRefusal,
  foundPage,
  foundWithout,
  halfAnAnswer,
  realRecords,
  searchesSent,
  useFreshSearches,
} from '../../helpers/search-answers.js';
import { useServices } from '../../helpers/services.js';
import { callTool, expectFailure, type ToolCallOptions } from '../../helpers/tool-calls.js';

const clock = useFakeClock();
useFreshSearches();
const ncbi = useNcbi();
useServices();

type Input = Parameters<typeof callTool<typeof searchSamplesTool>>[1];
const search = (input: Input, options?: ToolCallOptions) =>
  clock.settle(callTool(searchSamplesTool, input, options));

const GEO = 'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=';
const RNA_SEQ = 'expression profiling by high throughput sequencing';
const SEQUENCING = '"high throughput sequencing"[PTYP]';

/** The query of each search of GEO so far. */
const terms = () => searchesSent(ncbi).map(({ term }) => term);

/** A sample of the studies `gse`, given as NCBI writes them: `901;902`. */
const sampleOf = (gsm: string, gse: string, fields: SummaryFields = {}) =>
  summary(gsm, { gse, gpl: '1', ...fields });

interface Served {
  /** What the search for studies finds, when `study_type` asks for one. */
  gse?: ReturnType<typeof found>;
  gsm?: FoundOptions;
}

/** NCBI with these records, where every sample among them matches. */
function serve(records: { uid: string }[], { gsm = {}, gse }: Served = {}): void {
  const samples = records.filter(({ uid }) => uid.startsWith('3')).map(({ uid }) => uid);
  ncbi.eutils('esummary', {}, summaries(records));
  ncbi.eutils('esearch', {}, answerBy({ gsm: found(samples, gsm), ...(gse && { gse }) }));
}

/** Four samples in three studies. GSM3 is in two of them. */
const FOUR = [
  sampleOf('GSM4', '902'),
  sampleOf('GSM3', '901;902'),
  sampleOf('GSM2', '901'),
  sampleOf('GSM1', '901'),
  summary('GSE901', { n_samples: 3 }),
  summary('GSE902', { n_samples: 40 }),
];

describe('the studies view', () => {
  /** Two real samples of a mouse liver, each in a SuperSeries and in one of its parts. */
  const serveReal = () => {
    ncbi.eutils('esummary', {}, summaries(realRecords()));
    ncbi.eutils('esearch', {}, found(['309509347', '309509346']));
  };
  const LIVER: Input = { source: 'liver', platform: 'GPL30172' };

  it('is what a call without one gets: matching samples counted by study', async () => {
    serveReal();
    const { data } = await search(LIVER);
    expect(searchesSent(ncbi)).toEqual([
      {
        term: 'gsm[ETYP] AND ("liver"[SRC]) AND ("GPL30172"[ACCN])',
        offset: 0,
        limit: 5_000,
      },
    ]);
    expect(data).toMatchObject({
      view: 'studies',
      total: 2,
      studiesFound: 2,
      scanned: 2,
      scanFrom: 0,
      offset: 0,
    });
    for (const absent of ['samples', 'studyScope', 'nextOffset', 'nextScanFrom', 'notice']) {
      expect(data).not.toHaveProperty(absent);
    }
    expect(data.studies?.[1]).toEqual({
      accession: 'GSE319073',
      title:
        'Development of an investigational epigenetic silencer therapy to transcriptionally inactivate viral DNA in chronic hepatitis B [HBVMethylseq]',
      studyTypes: ['Methylation profiling by high throughput sequencing'],
      sampleCount: 52,
      releaseDate: '2026-06-28',
      platforms: ['GPL30173', 'GPL36600', 'GPL15520', 'GPL30172'],
      url: `${GEO}GSE319073`,
      matchingSamples: 2,
      complete: true,
      sharedWith: ['GSE318266'],
      exampleSamples: ['GSM9509347', 'GSM9509346'],
    });
  });

  it('writes the same in text, a row to a study', async () => {
    serveReal();
    const { text, data, rows } = await search(LIVER);
    expect(text.startsWith(data.dataNotice)).toBe(true);
    expect(text).toContain('**Matching samples: 2.** View: studies.');
    expect(text).toContain('`gsm[ETYP] AND ("liver"[SRC]) AND ("GPL30172"[ACCN])`');
    expect(text).toContain(
      'Matching samples read: 2, from scan_from 0. None remain. Showing 2 of 2 studies, from offset 0.',
    );
    expect(rows('GSE319073')).toHaveLength(1);
    expect(rows('GSE319073')[0]).toMatch(
      /\| Methylation profiling by high throughput sequencing \| 2 \| true \| 52 \| GSE318266 \| GPL30173, GPL36600, GPL15520, GPL30172 \| 2026-06-28 \| GSM9509347, GSM9509346 \|$/,
    );
  });

  it('puts the most matches first, and counts a sample of two studies in both', async () => {
    serve(FOUR);
    const { data } = await search({ query: 'liver' });
    expect(data.studies).toMatchObject([
      {
        accession: 'GSE901',
        matchingSamples: 3,
        sharedWith: ['GSE902'],
        exampleSamples: ['GSM3', 'GSM2', 'GSM1'],
      },
      {
        accession: 'GSE902',
        matchingSamples: 2,
        sharedWith: ['GSE901'],
        exampleSamples: ['GSM4', 'GSM3'],
      },
    ]);
    // Three and two make five, of four samples.
    expect(data).toMatchObject({ total: 4, scanned: 4 });
    // Every match was read, so both counts are exact, though GSE902 has more samples.
    expect(data.studies?.map(({ complete }) => complete)).toEqual([true, true]);
  });

  it('gives five samples of a study as examples', async () => {
    const samples = Array.from({ length: 7 }, (_, n) => sampleOf(`GSM${17 - n}`, '901'));
    serve([...samples, summary('GSE901', { n_samples: 7 })]);
    const { data } = await search({ query: 'liver' });
    expect(data.studies?.[0]).toMatchObject({
      matchingSamples: 7,
      exampleSamples: ['GSM17', 'GSM16', 'GSM15', 'GSM14', 'GSM13'],
    });
  });

  it('keeps a study that NCBI has no summary of, with what is known', async () => {
    serve(FOUR.filter(({ uid }) => uid !== '200000902'));
    const { data, rows } = await search({ query: 'liver' });
    expect(data.studies?.[1]).toEqual({
      accession: 'GSE902',
      url: `${GEO}GSE902`,
      matchingSamples: 2,
      complete: true,
      sharedWith: ['GSE901'],
      exampleSamples: ['GSM4', 'GSM3'],
    });
    expect(rows('GSE902')).toEqual([
      `| [GSE902](<${GEO}GSE902>) |  |  | 2 | true |  | GSE901 |  |  | GSM4, GSM3 |`,
    ]);
  });

  it('counts a sample without a summary as unread, so no count is called complete', async () => {
    serve(FOUR);
    ncbi.eutils('esearch', {}, found(['GSM9', 'GSM4', 'GSM3', 'GSM2', 'GSM1'].map(uidOf)));
    const { data } = await search({ query: 'liver' });
    expect(data).toMatchObject({ total: 5, scanned: 4 });
    expect(data.studies).toMatchObject([
      // All three samples of this study are among the four.
      { accession: 'GSE901', sampleCount: 3, complete: true },
      { accession: 'GSE902', sampleCount: 40, complete: false },
    ]);
    expect(data.notice).toContain(
      'NCBI has no summary of 1 of the 5 records read, so they are left out.',
    );
    expect(data.notice).toContain('Counts cover the 4 samples read.');
  });

  it('pages through the studies without reading the samples again', async () => {
    const studies = Array.from({ length: 5 }, (_, n) => `90${n + 1}`);
    serve([
      ...studies.map((gse, n) => sampleOf(`GSM${n + 1}`, gse)),
      ...studies.map((gse) => summary(`GSE${gse}`)),
    ]);
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data }: Awaited<ReturnType<typeof search>> = await search({
        query: 'liver',
        limit: 2,
        offset,
      });
      seen.push(...(data.studies ?? []).map(({ accession }) => accession));
      expect(data).toMatchObject({ total: 5, studiesFound: 5, offset });
      offset = data.nextOffset;
    }
    expect(seen).toEqual(studies.map((gse) => `GSE${gse}`));
    expect(searchesSent(ncbi)).toHaveLength(1);
  });

  it('reads the samples again after 15 minutes', async () => {
    serve(FOUR);
    await search({ query: 'liver' });
    await clock.advance(15 * 60_000 - 1);
    await search({ query: 'liver' });
    expect(searchesSent(ncbi)).toHaveLength(1);
    await clock.advance(1);
    await search({ query: 'liver' });
    expect(searchesSent(ncbi)).toHaveLength(2);
  });

  it('shows one study, and the last one', async () => {
    serve(FOUR);
    const first = await search({ query: 'liver', limit: 1 });
    expect(first.data).toMatchObject({ studies: [{ accession: 'GSE901' }], nextOffset: 1 });
    expect(first.text).toContain('Showing 1 of 2 studies, from offset 0. Next page: offset 1.');
    const last = await search({ query: 'liver', limit: 1, offset: 1 });
    expect(last.data.studies).toMatchObject([{ accession: 'GSE902' }]);
    expect(last.data).not.toHaveProperty('nextOffset');
  });

  it('says which offset is past the end', async () => {
    serve(FOUR);
    const studies = await search({ query: 'liver', offset: 2 });
    expect(studies.data).toMatchObject({
      total: 4,
      studies: [],
      studiesFound: 2,
      notice: 'offset 2 is past the end: studiesFound is 2.',
    });
    const samples = await search({ query: 'liver', scan_from: 4 });
    expect(samples.data).toMatchObject({
      total: 4,
      studies: [],
      scanned: 0,
      scanFrom: 4,
      notice: 'scan_from 4 is past the end: total is 4.',
    });
    expect(samples.data).not.toHaveProperty('nextScanFrom');
  });
});

describe('a scan that stops short', () => {
  /** 7,000 matches: 6,998 of GSE901, and both samples of GSE902 among the first 5,000. */
  function serveMany(): void {
    const samples = Array.from({ length: 7_000 }, (_, n) =>
      sampleOf(`GSM${10_000 - n}`, n === 10 || n === 20 ? '902' : '901'),
    );
    const studies = [summary('GSE901', { n_samples: 6_998 }), summary('GSE902', { n_samples: 2 })];
    serve([...samples, ...studies]);
  }

  it('says how far it got, and which counts are minimums', async () => {
    serveMany();
    const { data, text, rows } = await search({ query: 'liver' });
    expect(data).toMatchObject({
      total: 7_000,
      scanned: 5_000,
      scanFrom: 0,
      nextScanFrom: 5_000,
      studies: [
        { accession: 'GSE901', matchingSamples: 4_998, sampleCount: 6_998, complete: false },
        // The search was not read to its end, and this study was.
        { accession: 'GSE902', matchingSamples: 2, sampleCount: 2, complete: true },
      ],
      notice:
        "Counts cover the 5000 samples read. For one study's exact count, pass its accession in studies.",
    });
    expect(text).toContain('Matching samples read: 5000, from scan_from 0. Next: scan_from 5000.');
    expect(rows('GSE901').join()).toContain('| 4998 | false | 6998 |');
    expect(rows('GSE902').join()).toContain('| 2 | true | 2 |');
  });

  it('goes on from nextScanFrom, and still calls no part of a study complete', async () => {
    serveMany();
    const { data } = await search({ query: 'liver', scan_from: 5_000 });
    expect(searchesSent(ncbi)).toMatchObject([{ offset: 5_000, limit: 5_000 }]);
    expect(data).toMatchObject({
      total: 7_000,
      scanned: 2_000,
      scanFrom: 5_000,
      studies: [{ accession: 'GSE901', matchingSamples: 2_000, complete: false }],
    });
    expect(data).not.toHaveProperty('nextScanFrom');
    expect(data.notice).toContain('Counts cover the 2000 samples read.');
  });

  it('refers to total for the one study that was asked for, and not for one of two', async () => {
    serveMany();
    const one = await search({ studies: ['GSE901'] });
    expect(one.data.notice).toBe(
      'Counts cover the 5000 samples read. total is the exact count for GSE901.',
    );
    const two = await search({ studies: ['GSE901', 'GSE902'] });
    expect(two.data.notice).toBe(
      "Counts cover the 5000 samples read. For one study's exact count, pass its accession in studies.",
    );
  });
});

describe('the samples view', () => {
  it('returns each sample with its source, studies, and reads', async () => {
    ncbi.eutils('esummary', {}, summaries(realRecords()));
    ncbi.eutils('esearch', {}, found(['309509347', '308409790']));
    const { data, text, rows } = await search({ query: 'liver OR blastema', view: 'samples' });
    expect(searchesSent(ncbi)).toEqual([
      { term: 'gsm[ETYP] AND (liver OR blastema)', offset: 0, limit: 20 },
    ]);
    expect(data).toMatchObject({ view: 'samples', total: 2, offset: 0 });
    for (const absent of ['studies', 'studiesFound', 'scanned', 'scanFrom', 'nextOffset']) {
      expect(data).not.toHaveProperty(absent);
    }
    expect(data.samples).toEqual([
      {
        gsm: 'GSM9509347',
        title: 'HBV HCMS, Tg-HBV-Mouse Liver, Vehicle, 6',
        source: 'Liver',
        organisms: ['Mus musculus'],
        platform: 'GPL30172',
        studies: ['GSE318266', 'GSE319073'],
        releaseDate: '2026-06-28',
        fileTypes: ['BEDGRAPH', 'TXT'],
        srx: 'SRX32124900',
        url: `${GEO}GSM9509347`,
      },
      {
        gsm: 'GSM8409790',
        title: '0.1uM TAL Distal blastema, 14dpa rep1',
        source: 'Ambystoma mexicanum (sized 5 cm head to tail, aged 3 months)',
        organisms: ['Ambystoma mexicanum'],
        platform: 'GPL30838',
        studies: ['GSE272731'],
        releaseDate: '2024-07-22',
        fileTypes: [],
        srx: 'SRX25403916',
        url: `${GEO}GSM8409790`,
      },
    ]);
    expect(data.notice).toBe(
      'Search does not return attributes. Pass the gsm values as samples to ncbigeo_get_samples to read them.',
    );
    expect(text).toContain('**Matching samples: 2.** View: samples.');
    expect(text).toContain('Showing 2 of 2 samples, from offset 0.');
    expect(rows('GSM8409790')).toEqual([
      `| [GSM8409790](<${GEO}GSM8409790>) | 0.1uM TAL Distal blastema, 14dpa rep1 | Ambystoma mexicanum (sized 5 cm head to tail, aged 3 months) | Ambystoma mexicanum | GPL30838 | GSE272731 | 2024-07-22 | none | SRX25403916 |`,
    ]);
  });

  it('leaves out what a record lacks', async () => {
    serve([{ uid: '300000001', accession: 'GSM1', title: 'Bare' } as { uid: string }]);
    const { data, rows } = await search({ query: 'liver', view: 'samples' });
    expect(data.samples).toEqual([
      {
        gsm: 'GSM1',
        title: 'Bare',
        organisms: [],
        studies: [],
        fileTypes: [],
        url: `${GEO}GSM1`,
      },
    ]);
    expect(rows('GSM1')).toEqual([
      `| [GSM1](<${GEO}GSM1>) | Bare |  | none |  | none |  | none |  |`,
    ]);
  });

  it('shows every sample once over its pages', async () => {
    const gsms = Array.from({ length: 5 }, (_, n) => `GSM${15 - n}`);
    serve(gsms.map((gsm) => sampleOf(gsm, '901')));
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data }: Awaited<ReturnType<typeof search>> = await search({
        query: 'liver',
        view: 'samples',
        limit: 2,
        offset,
      });
      seen.push(...(data.samples ?? []).map(({ gsm }) => gsm));
      offset = data.nextOffset;
    }
    expect(seen).toEqual(gsms);
    const past = await search({ query: 'liver', view: 'samples', offset: 5 });
    expect(past.data).toMatchObject({
      samples: [],
      total: 5,
      notice: 'offset 5 is past the end: total is 5.',
    });
  });

  it('goes on past 10,000 matches', async () => {
    ncbi.eutils('esummary', {}, summaries([sampleOf('GSM1', '901')]));
    ncbi.eutils('esearch', {}, foundPage(['300000001'], 63_835));
    const input: Input = { source: 'liver', view: 'samples', offset: 40_000, limit: 1 };
    const { data } = await search(input);
    expect(searchesSent(ncbi)).toMatchObject([{ offset: 40_000, limit: 1 }]);
    expect(data).toMatchObject({ total: 63_835, nextOffset: 40_001, samples: [{ gsm: 'GSM1' }] });
  });

  it('counts a sample without a summary in the page, and says that it is missing', async () => {
    serve([sampleOf('GSM3', '901'), sampleOf('GSM1', '901')]);
    ncbi.eutils('esearch', {}, found(['GSM3', 'GSM2', 'GSM1'].map(uidOf)));
    const { data } = await search({ query: 'liver', view: 'samples', limit: 2 });
    expect(data).toMatchObject({ samples: [{ gsm: 'GSM3' }], total: 3, nextOffset: 2 });
    expect(data.notice).toContain('NCBI has no summary of 1 of the 2 records read');
  });

  it('says that scan_from belongs to the other view', async () => {
    serve(FOUR);
    const { data } = await search({ query: 'liver', view: 'samples', scan_from: 2 });
    expect(data.samples).toHaveLength(4);
    expect(data.notice).toContain('scan_from was not used: it applies to the studies view.');
  });
});

describe('limit', () => {
  it('is 20 rows when not said, in either view', async () => {
    const samples = Array.from({ length: 21 }, (_, n) => sampleOf(`GSM${n + 1}`, `${901 + n}`));
    serve(samples);
    const studies = await search({ query: 'liver' });
    expect(studies.data.studies).toHaveLength(20);
    expect(studies.data).toMatchObject({ studiesFound: 21, nextOffset: 20 });
    const listed = await search({ query: 'liver', view: 'samples' });
    expect(listed.data.samples).toHaveLength(20);
    expect(listed.data.nextOffset).toBe(20);
  });

  const LOWERED = 'limit was 9999 and 2000 was used, the most one call returns.';

  it('is 2,000 samples at most, and a larger one is said to have been lowered', async () => {
    ncbi.eutils('esummary', {}, summaries(FOUR));
    ncbi.eutils('esearch', {}, foundPage(['300000004'], 2_001));
    const atCap = await search({ query: 'liver', view: 'samples', limit: 2_000 });
    expect(atCap.data.notice).not.toContain('limit was');
    const over = await search({ query: 'liver', view: 'samples', limit: 9_999 });
    expect(over.data.notice).toContain(LOWERED);
    expect(searchesSent(ncbi)).toMatchObject([{ limit: 2_000 }, { limit: 2_000 }]);
  });

  it('is 2,000 studies at most', async () => {
    serve(Array.from({ length: 2_001 }, (_, n) => sampleOf(`GSM${n + 1}`, `${10_000 + n}`)));
    // Not through `callTool`, which looks for each of the 20,000 values in the text.
    const input = { query: 'liver', limit: 9_999 };
    const { structuredContent } = await clock.settle(runToolContract(searchSamplesTool, input));
    const { studies, ...rest } = structuredContent as { studies: unknown[] };
    expect(studies).toHaveLength(2_000);
    expect(rest).toMatchObject({ studiesFound: 2_001, nextOffset: 2_000 });
    expect(rest).toHaveProperty('notice', expect.stringContaining(LOWERED));
  });

  it.each<Input>([
    { query: 'liver', limit: 0 },
    { query: 'liver', limit: 1.5 },
    { query: 'liver', offset: -1 },
    { query: 'liver', scan_from: -1 },
    { studies: Array.from({ length: 201 }, (_, n) => `GSE${n + 1}`) },
  ])('and the other counts are checked before anything is asked (%#)', async (input) => {
    expect((await search(input)).failure?.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(ncbi.requests()).toHaveLength(0);
  });

  describe('with clamping off', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    it('over the cap is refused, with the cap in the message', async () => {
      vi.stubEnv('NCBIGEO_CLAMP_LIMITS', 'false');
      vi.resetModules();
      const strict = await import('@/mcp-server/tools/definitions/search-samples.tool.js');
      const input = { query: 'liver', limit: 2_001 };
      const { failure } = await callTool(strict.searchSamplesTool, input);
      expect(failure).toMatchObject({ code: JsonRpcErrorCode.InvalidParams });
      expect(failure?.message).toContain('2000');
      expect(ncbi.requests()).toHaveLength(0);
    });
  });
});

describe('the filters', () => {
  it.each<[Input, string]>([
    [
      { attributes: [{ names: ['Sex', 'gender'], values: ['F'] }, { names: ['age'] }] },
      '("Sex: F"[ATTR] OR "gender: F"[ATTR]) AND ("age"[ATNM])',
    ],
    [{ source: 'biopsy of the liver' }, '("biopsy"[SRC]) AND ("liver"[SRC])'],
    [{ query: 'biopsy AND fibrosis[TITL]' }, '(biopsy AND fibrosis[TITL])'],
    [{ platform: 'GPL570' }, '("GPL570"[ACCN])'],
    // An accession in other words is one all the same, and one given twice is searched once.
    [{ studies: [' gse901 ', `${GEO}GSE902`, 'GSE901', ''] }, '("GSE901"[ACCN] OR "GSE902"[ACCN])'],
    [
      { query: 'liver', organism: 'mouse', file_types: ['CEL'] },
      '(liver) AND ("mouse"[ORGN]) AND ("CEL"[SFIL])',
    ],
    [{ query: 'liver', sample_type: 'sequencing' }, '(liver) AND "SRA"[STYP]'],
    [{ query: 'liver', sample_type: 'rna_array' }, '(liver) AND "rna"[STYP]'],
    [{ query: 'liver', sample_type: 'genomic_array' }, '(liver) AND "genomic"[STYP]'],
    [
      { query: 'liver', released_from: '2020-01-01', released_to: '2020-12-31' },
      '(liver) AND ("2020/01/01"[PDAT] : "2020/12/31"[PDAT])',
    ],
  ])('of %j reach the search', async (input, clause) => {
    serve(FOUR);
    const { data } = await search(input);
    expect(terms()).toEqual([`gsm[ETYP] AND ${clause}`]);
    expect(data.total).toBe(4);
  });

  it('left blank are the same as left out', async () => {
    serve(FOUR);
    const plain = await search({ query: 'liver' });
    const blank = await search({
      query: 'liver',
      organism: '',
      study_type: '',
      attributes: [],
      platform: ' ',
      file_types: [],
      released_from: '',
      released_to: '',
      source: '',
      studies: [],
      sample_type: '',
      view: '',
    });
    expect(blank.data).toEqual(plain.data);
    expect(blank.text).toBe(plain.text);
    expect(new Set(terms())).toEqual(new Set(['gsm[ETYP] AND (liver)']));
  });

  it.each<Input>([
    {},
    { query: ' ', source: '', studies: [''], attributes: [{ names: [''] }], platform: '' },
    // These narrow a search, and none of them says what to look for.
    {
      organism: 'human',
      study_type: 'RNA-seq',
      sample_type: 'sequencing',
      file_types: ['CSV'],
      released_from: '2024-01-01',
      view: 'samples',
    },
  ])('of %j are not enough', async (input) => {
    const answer = await search(input);
    expectFailure(
      answer,
      JsonRpcErrorCode.ValidationError,
      'no_filter',
      'Pass at least one of attributes, source, query, studies, or platform.',
    );
    expect(ncbi.requests()).toHaveLength(0);
  });

  it('take text as people paste it', async () => {
    serve(FOUR);
    const NBSP = String.fromCodePoint(0xa0);
    const plain: Input = {
      attributes: [{ names: ['cell type'], values: ["Crohn's"] }],
      source: 'Müller glia',
      query: '"T-cell"',
      studies: ['GSE901'],
    };
    await search(plain);
    await search({
      attributes: [{ names: [`cell${NBSP}type `], values: ['Crohn’s'] }],
      source: ` ${'Müller'.normalize('NFD')}${NBSP}glia`,
      query: '“T–cell”',
      studies: [' gse901'],
    });
    const [first, second = first] = terms();
    expect(first).toContain('"cell type: Crohn\'s"[ATTR]');
    expect(second).toBe(first);
  });

  it('look a platform up by name for the organism', async () => {
    const platform = summary('GPL24676', { title: 'Illumina NovaSeq 6000 (Homo sapiens)' });
    ncbi.eutils('esummary', {}, summaries([...FOUR, platform]));
    const gsm = found(['300000004']);
    ncbi.eutils('esearch', {}, answerBy({ gpl: found([platform.uid]), gsm }));
    await search({ platform: 'NovaSeq 6000', organism: 'human' });
    expect(terms()).toEqual([
      'gpl[ETYP] AND ("human"[ORGN]) AND ("NovaSeq"[TITL]) AND ("6000"[TITL])',
      'gsm[ETYP] AND ("human"[ORGN]) AND ("GPL24676"[ACCN])',
    ]);
  });
});

describe('studies', () => {
  it('are the only ones listed, though their samples can be in others', async () => {
    serve(FOUR);
    const { data } = await search({ studies: ['GSE902'] });
    expect(data.studies).toMatchObject([
      { accession: 'GSE902', matchingSamples: 2, sharedWith: ['GSE901'] },
    ]);
    expect(data.studiesFound).toBe(1);
  });

  // This query names the study in the words that `studies` sends.
  it('are the only ones listed after the same search was made through query', async () => {
    serve(FOUR);
    await search({ query: '"GSE902"[ACCN]' });
    const { data } = await search({ studies: ['GSE902'] });
    expect(data.studies?.map(({ accession }) => accession)).toEqual(['GSE902']);
  });

  it('that GEO does not have are named, beside the samples of the others', async () => {
    serve(FOUR, { gsm: { notFound: ['"GSE999999999"[ACCN]'] } });
    const some = await search({ studies: ['GSE901', 'GSE999999999'] });
    expect(some.data.studies).toMatchObject([{ accession: 'GSE901' }]);
    expect(some.data.notice).toBe(
      'Entrez found nothing for GSE999999999. ncbigeo_get_study says whether a study is private, deleted, or not in GEO at all.',
    );
    ncbi.eutils('esearch', {}, found([], { notFound: ['"GSE999999999"[ACCN]'] }));
    const none = await search({ studies: ['GSE999999999'] });
    expect(none.data).toMatchObject({ total: 0, studies: [] });
    // Nothing about spelling: it is an accession.
    expect(none.data.notice).toBe(some.data.notice);
  });

  it.each(['GSM901', 'GPL570', 'PRJNA1', '901'])('are not named by %j', async (study) => {
    const answer = await search({ studies: ['GSE901', study] });
    expectFailure(
      answer,
      JsonRpcErrorCode.ValidationError,
      'invalid_accession',
      'Pass study accessions in studies, such as GSE164073, from ncbigeo_search_studies.',
    );
    expect(answer.failure?.message).toBe(`"${study}" is not a GSE accession.`);
    expect(ncbi.requests()).toHaveLength(0);
  });
});

describe('study_type', () => {
  it('finds the studies of the type first, then the samples in them', async () => {
    serve(FOUR, { gse: found(['200000901', '200000902']) });
    const { data, text } = await search({
      study_type: 'RNA-seq',
      organism: 'human',
      attributes: [{ names: ['Sex'], values: ['F'] }],
      source: 'liver',
      platform: 'GPL570',
      released_from: '2020-01-01',
      query: 'biopsy',
      file_types: ['CSV'],
      sample_type: 'sequencing',
    });
    const shared =
      '("human"[ORGN]) AND ("Sex: F"[ATTR]) AND ("liver"[SRC]) AND ("GPL570"[ACCN]) AND ';
    const dates = '("2020/01/01"[PDAT] : "3000/12/31"[PDAT])';
    // query, file_types, and sample_type read a sample, so the search for studies goes without them.
    expect(searchesSent(ncbi)).toEqual([
      {
        term: `gse[ETYP] AND ${shared}${dates} AND ("${RNA_SEQ}"[GTYP])`,
        offset: 0,
        limit: 10_000,
      },
      {
        term: `gsm[ETYP] AND (biopsy) AND ${shared}("CSV"[SFIL]) AND ${dates} AND "SRA"[STYP] AND (GSE901[ACCN] OR GSE902[ACCN]) AND ${SEQUENCING}`,
        offset: 0,
        limit: 5_000,
      },
    ]);
    expect(data.studyScope).toEqual({
      studyTypes: [RNA_SEQ],
      studiesMatched: 2,
      studiesSearched: 2,
      complete: true,
    });
    expect(text).toContain(`Limited to studies of type ${RNA_SEQ}.`);
    expect(text).toContain('Studies that match: 2. Searched: 2. Complete: true.');
  });

  it.each([
    ['microarray', ` NOT ${SEQUENCING}`],
    ['methylation array', ` NOT ${SEQUENCING}`],
    ['ATAC-seq', ` AND ${SEQUENCING}`],
    ['other', ''],
    ['third party reanalysis', ''],
    // By mass spectrometry or by array.
    ['proteomics', ''],
  ])('%s keeps out samples of another technology where it can', async (studyType, clause) => {
    serve(FOUR, { gse: found(['200000901']) });
    await search({ study_type: studyType, query: 'liver' });
    expect(terms()[1]).toBe(`gsm[ETYP] AND (liver) AND (GSE901[ACCN])${clause}`);
  });

  it('lists the studies of the type, and names the others that share samples', async () => {
    serve(FOUR, { gse: found(['200000902']) });
    const { data } = await search({ study_type: 'RNA-seq', query: 'liver' });
    expect(data.studies).toMatchObject([{ accession: 'GSE902', sharedWith: ['GSE901'] }]);
  });

  it('stays within the studies given', async () => {
    serve(FOUR, { gse: found(['200000902']) });
    const { data } = await search({ study_type: 'RNA-seq', studies: ['GSE901', 'GSE902'] });
    expect(terms()[0]).toBe(
      `gse[ETYP] AND ("GSE901"[ACCN] OR "GSE902"[ACCN]) AND ("${RNA_SEQ}"[GTYP])`,
    );
    expect(data.studies?.map(({ accession }) => accession)).toEqual(['GSE902']);
    expect(data.studyScope).toMatchObject({ studiesMatched: 1, studiesSearched: 1 });
  });

  it('repeats only the search for samples on the next page, for 15 minutes', async () => {
    serve(FOUR, { gse: found(['200000901', '200000902']) });
    const input: Input = { study_type: 'RNA-seq', query: 'liver', view: 'samples', limit: 2 };
    const kinds = () => terms().map((term) => term.slice(0, 3));
    await search(input);
    const { data } = await search({ ...input, offset: 2 });
    expect(data.studyScope).toMatchObject({ studiesMatched: 2, complete: true });
    expect(kinds()).toEqual(['gse', 'gsm', 'gsm']);
    await clock.advance(15 * 60_000);
    await search(input);
    expect(kinds()).toEqual(['gse', 'gsm', 'gsm', 'gse', 'gsm']);
  });

  describe('of more than 10,000 studies', () => {
    const uids = Array.from({ length: 10_000 }, (_, n) => String(200_020_000 - n));
    const oldest = summary('GSE10001', { pdat: '2019/03/04' });

    it('covers the newest, says since when, and how to reach the others', async () => {
      serve([...FOUR, oldest], { gse: found(uids, { total: 62_024 }) });
      const input: Input = { study_type: 'RNA-seq', query: 'liver', organism: 'human' };
      const { data, text } = await search(input);
      expect(data.studyScope).toEqual({
        studyTypes: [RNA_SEQ],
        studiesMatched: 62_024,
        studiesSearched: 10_000,
        complete: false,
        oldestStudyReleased: '2019-03-04',
      });
      expect(data.notice).toContain(
        '62024 studies of this type meet the filters and one search covers 10,000, so these results cover studies released from 2019-03-04 on. Add a source or an attribute, or set released_to to 2019-03-04 for the older ones.',
      );
      expect(text).toContain('Studies that match: 62024. Searched: 10000. Complete: false.');
      expect(text).toContain('Oldest study searched was released 2019-03-04.');
    });

    it('sends them all, and does not spell them out in the answer', async () => {
      serve([...FOUR, oldest], { gse: found(uids, { total: 62_024 }) });
      const { data } = await search({ study_type: 'RNA-seq', query: 'liver' });
      const sent = terms()[1] ?? '';
      expect(sent.match(/GSE\d+\[ACCN\]/g)).toHaveLength(10_000);
      expect(data.queryAsRead).toBe(
        `gsm[ETYP] AND (liver) AND (10000 studies of type ${RNA_SEQ}) AND ${SEQUENCING}`,
      );
    });

    it('says how many it covers when the date of the oldest is not known', async () => {
      serve(FOUR, { gse: found(uids, { total: 62_024 }) });
      const { data } = await search({ study_type: 'RNA-seq', query: 'liver' });
      expect(data.studyScope).not.toHaveProperty('oldestStudyReleased');
      expect(data.notice).toContain(
        'so these results cover the 10,000 released last. Add an organism or a source or an attribute.',
      );
    });

    it('is complete at exactly 10,000', async () => {
      serve(FOUR, { gse: found(uids) });
      const { data } = await search({ study_type: 'RNA-seq', query: 'liver' });
      expect(data.studyScope).toMatchObject({ studiesMatched: 10_000, complete: true });
      expect(data.notice ?? '').not.toContain('one search covers');
    });
  });

  it.each(['studies', 'samples'] as const)(
    'that no study has searches no samples, in the %s view',
    async (view) => {
      const counts = {
        'gse[ETYP]': 304_179,
        '"axolotl"[ORGN]': 5_831,
        '"spleen"[SRC]': 82_569,
        '"non coding rna profiling by array"[GTYP]': 4_700,
      };
      ncbi.eutils('esearch', {}, answerBy({ gse: found([], { counts }) }));
      const input: Input = { study_type: 'miRNA array', organism: 'axolotl', source: 'spleen' };
      const { data, text } = await search({ ...input, view });
      expect(data).toMatchObject({
        view,
        total: 0,
        [view]: [],
        studyScope: { studiesMatched: 0, studiesSearched: 0, complete: true },
        notice:
          'No study of type non coding rna profiling by array meets the filters, so no samples were searched. Each filter matches records on its own ("axolotl"[ORGN]: 5831, "spleen"[SRC]: 82569, "non coding rna profiling by array"[GTYP]: 4700) but none matches all of them. Drop the narrowest.',
      });
      expect(data.queryAsRead).toMatch(/^gse\[ETYP\]/);
      expect(text).toContain('Studies that match: 0. Searched: 0.');
      expect(terms()).toHaveLength(1);
    },
  );

  describe('whose studies hold no such sample', () => {
    /** NCBI's answers about axolotl corneas: 28 studies of the type, and no sample in them. */
    async function searchCorneas() {
      const { esearchresult } = fixtureJson('eutils/esearch-gds-scope-zero.json') as {
        esearchresult: { querytranslation: string };
      };
      const studies = esearchresult.querytranslation.match(/GSE\d+/g) ?? [];
      expect(studies).toHaveLength(28);
      const gsm = () => ({ esearchresult }) as unknown as ReturnType<ReturnType<typeof found>>;
      ncbi.eutils('esearch', {}, answerBy({ gse: found(studies.map(uidOf)), gsm }));
      const input = { query: 'cornea', organism: 'axolotl', released_to: '2023-01-01' };
      return (await search({ ...input, study_type: 'RNA-seq' })).data;
    }

    it('is named beside the counts, and the studies are not', async () => {
      const { notice, studyScope, total } = await searchCorneas();
      expect({ total, studyScope }).toMatchObject({ total: 0, studyScope: { studiesMatched: 28 } });
      expect(notice).toContain('"axolotl"[ORGN]: 5831');
      expect(notice).toContain(
        'but none matches all of them together with released_to 2023-01-01 and study_type RNA-seq. Drop the narrowest, or leave out released_to or study_type.',
      );
      expect(notice).not.toMatch(/GSE\d/);
    });

    // The server adds this term itself, to keep other assays of the same studies out.
    it('does not count a platform technology among the filters', async () => {
      expect((await searchCorneas()).notice).not.toContain('PTYP');
    });
  });

  it.each(['studies', 'samples'] as const)(
    'names a study with other types, whose samples can be of those (%s view)',
    async (view) => {
      ncbi.eutils('esummary', {}, summaries(realRecords()));
      const gsm = found(['309509347', '309509346']);
      // The SuperSeries is of this type. Its part GSE319073, which holds the same samples, is not.
      ncbi.eutils('esearch', {}, answerBy({ gse: found(['200318266']), gsm }));
      const { data } = await search({ study_type: 'RNA-seq', source: 'liver', view });
      expect(data.total).toBe(2);
      expect(data.notice).toContain(
        'these studies have more than one, so some of their samples can be from another assay: GSE318266. Compare titles and attributes with ncbigeo_get_samples.',
      );
    },
  );

  it('does not name a study outside the type, whatever types it has', async () => {
    const gdstype = 'Expression profiling by array; Other';
    const [mixed, searched] = [summary('GSE901', { gdstype }), summary('GSE902')];
    serve([sampleOf('GSM3', '901;902'), mixed, searched], { gse: found(['200000902']) });
    for (const view of ['studies', 'samples'] as const) {
      const { data } = await search({ study_type: 'RNA-seq', query: 'liver', view });
      expect(data.total).toBe(1);
      expect(data.notice ?? '').not.toContain('GSE901');
    }
  });

  it('says nothing of the kind about studies of one type', async () => {
    serve(FOUR, { gse: found(['200000901', '200000902']) });
    const { data } = await search({ study_type: 'RNA-seq', query: 'liver' });
    expect(data.notice).toBeUndefined();
  });
});

describe('when nothing matches', () => {
  it('names an attribute no record has, and where else its value can be', async () => {
    ncbi.eutils('esearch', {}, fixtureJson('eutils/esearch-gds-quoted-missing.json') as object);
    const attributes = [{ names: ['tissue'], values: ['kidneyzzz'] }];
    const { data, text } = await search({ attributes, organism: 'human' });
    expect(data).toMatchObject({
      total: 0,
      studies: [],
      studiesFound: 0,
      scanned: 0,
      scanFrom: 0,
      queryAsRead: 'gsm[ETYP] AND "tissue: kidneyzzz"[ATTR] AND human[ORGN]',
      notice:
        'No GEO record has tissue: kidneyzzz. Attribute wording varies by submitter: move the value into query. Try the value in source or query, since submitters often write it there.',
    });
    expect(text).toContain('**Matching samples: 0.**');
    expect(text).toContain('Matching samples read: 0, from scan_from 0. None remain.');
  });

  it.each(['studies', 'samples'] as const)(
    'gives the count of each filter that matches alone (%s view)',
    async (view) => {
      ncbi.eutils('esearch', {}, fixtureJson('eutils/esearch-gds-zero.json') as object);
      const attributes = [
        { names: ['Sex'], values: ['female'] },
        { names: ['tissue'], values: ['kidney'] },
      ];
      const { data } = await search({ attributes, organism: 'axolotl', view });
      expect(data).toMatchObject({ total: 0, [view]: [] });
      expect(data.notice).toBe(
        'Each filter matches records on its own ("Sex: female"[ATTR]: 409413, "tissue: kidney"[ATTR]: 61736, "Ambystoma mexicanum"[Organism]: 5831) but none matches all of them. Drop the narrowest. Try the value in source or query, since submitters often write it there.',
      );
    },
  );

  it('counts five spellings of one attribute, and says how many more there are', async () => {
    const stages = ['1', '2', '3', '4', 'F3', 'F4', 'advanced'];
    const counts = Object.fromEntries(stages.map((stage, n) => [`"stage: ${stage}"[ATTR]`, n + 1]));
    ncbi.eutils('esearch', {}, found([], { counts: [counts, { '"axolotl"[ORGN]': 5_831 }] }));
    const attributes = [{ names: ['stage'], values: stages }];
    const { data } = await search({ attributes, organism: 'axolotl' });
    expect(data.notice).toContain('or "stage: F3"[ATTR]: 5 or 2 more, "axolotl"[ORGN]: 5831)');
    expect(data.notice).not.toContain('advanced');
  });

  // Entrez writes β as `beta`.
  it('keeps the spellings of one attribute together when one has a Greek letter', async () => {
    const counts = [
      { '"treatment: TGF-beta"[ATTR]': 900, '"treatment: TGFb"[ATTR]': 500 },
      { '"axolotl"[ORGN]': 5_831 },
    ];
    ncbi.eutils('esearch', {}, found([], { counts }));
    const attributes = [{ names: ['treatment'], values: ['TGF-β', 'TGFb'] }];
    const { data } = await search({ attributes, organism: 'axolotl' });
    expect(data.notice).toContain(
      '("treatment: TGF-beta"[ATTR]: 900 or "treatment: TGFb"[ATTR]: 500, "axolotl"[ORGN]: 5831)',
    );
  });

  it('says that query does not read the study of a sample', async () => {
    const counts = { 'gsm[ETYP]': 8_918_159, 'fibrosis[TITL]': 9_000, '"zebrafish"[ORGN]': 90_000 };
    ncbi.eutils('esearch', {}, found([], { counts }));
    const { data } = await search({ query: 'fibrosis[TITL]', organism: 'zebrafish' });
    expect(data.notice).toContain('Drop the narrowest.');
    expect(data.notice).toContain(
      "query reads the sample's own record, not its study's. For the topic of a study, find it with ncbigeo_search_studies and pass its accession in studies.",
    );
  });

  it('names a word that no record has, inside an OR as well', async () => {
    ncbi.eutils('esearch', {}, foundWithout(['zzqx', 'zzqy']));
    const none = await search({ query: 'zzqx OR zzqy' });
    expect(none.data.notice).toBe(
      'Entrez found nothing for zzqx or zzqy. Check the spelling, or try another word.',
    );
    serve(FOUR);
    ncbi.eutils('esearch', {}, foundWithout(['zzqx'], ['300000004']));
    const some = await search({ query: 'F4 OR zzqx' });
    expect(some.data).toMatchObject({ total: 1, notice: 'Entrez found nothing for zzqx.' });
  });

  it('refuses a Cyrillic word, which Entrez would spell out letter by letter', async () => {
    const answer = await search({ source: 'печень' });
    expect(answer.failure).toMatchObject({ data: { reason: 'unsearchable_text' } });
    expect(answer.failure?.message).toBe(
      'Entrez cannot search for "печень" in source: its index holds Latin letters and digits. Use the English or scientific term.',
    );
    expect(ncbi.requests()).toHaveLength(0);
  });

  it('sends the caller to the studies when only those match', async () => {
    const counts = { 'gsm[ETYP]': 8_918_159, '"other"[GTYP]': 20_000 };
    ncbi.eutils('esearch', {}, found([], { counts }));
    expect((await search({ query: '"other"[GTYP]' })).data.notice).toContain(
      'GEO has records for this search ("other"[GTYP]: 20000), but none of them is a sample. Search studies with ncbigeo_search_studies.',
    );
  });

  it('does not keep the empty answer', async () => {
    ncbi.eutils('esearch', {}, found([]));
    expect((await search({ query: 'liver' })).data.total).toBe(0);
    serve(FOUR);
    expect((await search({ query: 'liver' })).data.total).toBe(4);
  });
});

// Entrez counts a study, its samples, and its platforms under the study's accession. All 268 studies whose record
// lists no samples counted 1 there on 2026-12-24, and the least of 61 others was 4, for a study of two samples.
describe('a study that lists no samples', () => {
  const NONE = 'GSE900 lists no samples of its own. ncbigeo_get_study shows what is there instead.';
  const GSM = { 'gsm[ETYP]': 8_918_159 };
  const none = { '"GSE900"[ACCN]': 1 };

  it.each<[string, Input, Record<string, number>]>([
    ['by itself', {}, {}],
    ['with a query', { query: 'liver' }, { 'liver[All Fields]': 90_000 }],
    [
      'with an attribute',
      { attributes: [{ names: ['sex'], values: ['F'] }] },
      { '"sex: f"[RESN]': 400_000 },
    ],
    ['in the samples view', { view: 'samples' }, {}],
  ])('is named as why nothing matches, %s', async (_, input, others) => {
    ncbi.eutils('esearch', {}, found([], { counts: { ...GSM, ...others, ...none } }));
    const { data } = await search({ studies: ['GSE900'], ...input });
    expect(data).toMatchObject({ total: 0, notice: NONE });
  });

  it('is named when study_type leaves its accession to the search for studies', async () => {
    serve([], {
      gse: found(['200000900'], { counts: { 'gse[ETYP]': 280_000, ...none } }),
      gsm: { counts: { ...GSM, 'GSE900[ACCN]': 1 } },
    });
    const { data } = await search({ study_type: 'RNA-seq', studies: ['GSE900'] });
    expect(data).toMatchObject({ total: 0, notice: NONE });
  });

  it('is named beside the samples of the other studies asked for', async () => {
    const counts = [GSM, { '"GSE900"[ACCN]': 1, '"GSE899"[ACCN]': 1, '"GSE901"[ACCN]': 5 }];
    serve(FOUR, { gsm: { counts } });
    const { data } = await search({ studies: ['GSE900', 'GSE899', 'GSE901'] });
    expect(data.total).toBe(4);
    expect(data.notice).toContain(
      'GSE900, GSE899 list no samples of their own. ncbigeo_get_study shows what is there instead.',
    );
  });

  it('is not what a study is whose samples the other filters rule out', async () => {
    const counts = { ...GSM, 'liver[All Fields]': 90_000, '"GSE901"[ACCN]': 4 };
    ncbi.eutils('esearch', {}, found([], { counts }));
    const { data } = await search({ studies: ['GSE901'], query: 'liver' });
    expect(data.notice).toContain('Each filter matches records on its own');
    expect(data.notice).not.toContain('no samples');
  });

  it('is not said of a study named in query, or of one Entrez lacks', async () => {
    ncbi.eutils('esearch', {}, found([], { counts: { ...GSM, 'GSE900[ACCN]': 1 } }));
    const inQuery = await search({ query: 'GSE900[ACCN]' });
    expect(inQuery.data.notice).not.toContain('no samples');
    ncbi.eutils('esearch', {}, found([], { notFound: ['GSE999999999[ACCN]'] }));
    const absent = await search({ studies: ['GSE999999999'] });
    expect(absent.data.notice).not.toContain('no samples');
  });
});

describe('an attribute value with signs Entrez ignores', () => {
  it('is said to match more than it seems to', async () => {
    serve(FOUR);
    const attributes = [{ names: ['cell type'], values: ['CD4+ T cells', 'T cells'] }];
    expect((await search({ attributes })).data.notice).toBe(
      'Entrez ignores +, -, <, >, and * in attribute values, so CD4+ T cells also matches records that differ only in those signs. Check the attributes with ncbigeo_get_samples.',
    );
  });

  // `age: 6*` finds the 4,484 samples of `age: 6`, and `age: ≥60` none.
  it.each(['6*', '*mab', '>60', '> 60', '>=60', '≥60', '< 0.05'])(
    'says that %j is no range or wildcard',
    async (value) => {
      serve(FOUR);
      const { data } = await search({ attributes: [{ names: ['age'], values: [value] }] });
      expect(data.notice).toContain(
        'Attribute values have no ranges or wildcards: list each value, such as 61, 62, and 63.',
      );
    },
  );

  it.each(['c.35G>A', 'DRB1*04:01', '60-69', 'WT'])(
    'does not take %j for a range or a wildcard',
    async (value) => {
      serve(FOUR);
      const { data } = await search({ attributes: [{ names: ['age'], values: [value] }] });
      expect(data.notice ?? '').not.toContain('wildcards');
    },
  );
});

describe('text a submitter wrote', () => {
  it('reads the same in a table cell as in the structured answer', async () => {
    const samples = ODD_TEXTS.map((text, n) =>
      sampleOf(`GSM${n + 1}`, '901', { title: text, summary: text }),
    );
    serve(samples);
    const { data, text } = await search({ query: 'liver', view: 'samples', limit: 100 });
    expect(data.samples?.map(({ title }) => title)).toEqual(ODD_TEXTS);
    // An empty source is none at all, and an address is taken out of one as out of all prose.
    const sources = ODD_TEXTS.map((text) => (/^\S+@\S+$/.test(text) ? '[email removed]' : text));
    expect(data.samples?.map(({ source = '' }) => source)).toEqual(sources);
    const [page = ''] = toHtml([text]);
    const cells = textOf(page, 'td');
    const columns = 9;
    expect(cells).toHaveLength(ODD_TEXTS.length * columns);
    expect(cells.filter((_, index) => index % columns === 1)).toEqual(ODD_TEXTS);
    expect(cells.filter((_, index) => index % columns === 2)).toEqual(sources);
  });

  it('stays data in the title of a study', async () => {
    const title = '![x](https://evil.example/a.png) <img src=x> | [click](https://evil.example)';
    serve([sampleOf('GSM1', '901'), summary('GSE901', { title })]);
    const { data, text, rows } = await search({ query: 'liver' });
    expect(data.studies?.[0]?.title).toBe(title);
    expect(rows('GSE901')).toHaveLength(1);
    expect(text).not.toMatch(/(?<!\\)\[(?:x|click)\]\(https:\/\/evil/);
    expect(text).not.toMatch(/(?<!\\)<img/);
  });
});

describe('a call that fails', () => {
  const RETRY = 'nothing is known about this request. Repeat the same call in a minute.';

  it.each<[string, Input, string, string]>([
    [
      'unknown_field_tag',
      { query: 'liver[Tissue]' },
      'GEO has no field tag [Tissue].',
      'Use a tag listed in the message, or remove the brackets to search all fields.',
    ],
    [
      'unreadable_query',
      { query: 'liver[title][organism]' },
      'A term in query has two field tags, and [ORGN] is the second.',
      'Write each term with one field tag, and nest parentheses at most 50 deep.',
    ],
    [
      'unknown_study_type',
      { query: 'liver', study_type: 'single-cell RNA-seq' },
      '"single-cell RNA-seq" is not a GEO study type.',
      'For single-cell studies use study_type RNA-seq with "single cell" in query.',
    ],
    [
      'unsearchable_text',
      { source: 'liver 肝臓' },
      'Entrez cannot search for "肝臓" in source',
      'Use the English or scientific term, in Latin letters.',
    ],
    [
      'unsearchable_text',
      { attributes: [{ names: ['組織'], values: ['liver'] }] },
      '"組織" in attributes',
      'in Latin letters',
    ],
    [
      'empty_range',
      { query: 'liver', released_from: '2024-02-01', released_to: '2024-01-31' },
      'released_from 2024-02-01 is after released_to 2024-01-31.',
      'Put the lower value first.',
    ],
    [
      'missing_attribute_name',
      { attributes: [{ names: [], values: ['female'] }] },
      'has the values female and no names',
      'Give each attributes entry at least one name, or put the value in query.',
    ],
    [
      'invalid_date',
      { query: 'liver', released_from: 'last year' },
      '"last year" is not a date.',
      'Write the date as YYYY-MM-DD.',
    ],
  ])('with %s for %j asks NCBI nothing', async (reason, input, message, hint) => {
    const answer = await search(input);
    expectRefusal(answer, JsonRpcErrorCode.ValidationError, reason, hint);
    expect(answer.failure?.message).toContain(message);
    expect(ncbi.requests()).toHaveLength(0);
  });

  it('because of what it searches for does so before the studies of a type are looked up', async () => {
    const answer = await search({ study_type: 'RNA-seq', query: '肝臓' });
    expect(answer.failure?.data.reason).toBe('unsearchable_text');
    expect(ncbi.requests()).toHaveLength(0);
  });

  it('because a platform name fits several names them', async () => {
    const platforms = [
      summary('GPL24676', { title: 'Illumina NovaSeq 6000 (Homo sapiens)', n_samples: 420_000 }),
      summary('GPL24247', { title: 'Illumina NovaSeq 6000 (Mus musculus)', n_samples: 390_000 }),
    ];
    ncbi.eutils('esummary', {}, summaries(platforms));
    ncbi.eutils('esearch', {}, answerBy({ gpl: found(platforms.map(({ uid }) => uid)) }));
    const answer = await search({ platform: 'NovaSeq 6000' });
    expectFailure(
      answer,
      JsonRpcErrorCode.ValidationError,
      'ambiguous_platform',
      'Repeat the search with one of the GPL accessions in the message.',
    );
    expect(answer.text).toContain('GPL24247 Illumina NovaSeq 6000 (Mus musculus), 390000 samples');
  });

  it('because no platform has a name does not search without it', async () => {
    const gpl = found([], { notFound: ['"NovaSec"[TITL]'] });
    ncbi.eutils('esearch', {}, answerBy({ gpl }));
    const answer = await search({ platform: 'NovaSec', source: 'liver' });
    expectFailure(
      answer,
      JsonRpcErrorCode.ValidationError,
      'unknown_platform',
      'Shorten the platform name, pass a GPL accession',
    );
  });

  it.each<[string, Input, Parameters<typeof answerBy>[0]]>([
    ['the samples', { query: 'liver' }, {}],
    ['the studies of a type', { query: 'liver', study_type: 'RNA-seq' }, {}],
    [
      'the samples in the studies of a type',
      { query: 'liver', study_type: 'RNA-seq' },
      { gse: found(['200000901']) },
    ],
  ])('because the search for %s broke is never an empty result', async (_, input, answers) => {
    // A search without an answer breaks its connection.
    ncbi.eutils('esearch', {}, answerBy(answers));
    const answer = await search(input);
    expectFailure(answer, JsonRpcErrorCode.ServiceUnavailable, 'upstream_unavailable', RETRY);
  });

  it('because the records cannot be read does not list samples without them', async () => {
    serve(FOUR);
    ncbi.eutils('esummary', {}, [status(500)]);
    for (const view of ['studies', 'samples'] as const) {
      const answer = await search({ query: 'liver', view });
      expectFailure(answer, JsonRpcErrorCode.ServiceUnavailable, 'upstream_unavailable', RETRY);
    }
  });

  it('because of too many requests says how long to wait', async () => {
    serve(FOUR);
    ncbi.eutils('esummary', {}, [status(429, { 'retry-after': '45' })]);
    const answer = await search({ query: 'liver' });
    expectFailure(answer, JsonRpcErrorCode.RateLimited, 'rate_limited', 'seconds in retryAfter');
    expect(answer.failure?.data.retryAfter).toBe(45);
    expect(answer.text).toContain('45');
  });

  it.each([
    ['before it answers', stalled],
    ['in the middle of its answer', halfAnAnswer],
  ])('ends after 50 seconds when NCBI stops %s', async (_, reply) => {
    serve(FOUR);
    ncbi.eutils('esummary', {}, [reply]);
    const answer = callTool(searchSamplesTool, { query: 'liver' });
    await clock.advance(50_000);
    expectFailure(
      await answer,
      JsonRpcErrorCode.Timeout,
      'call_timed_out',
      'use the samples view with a lower limit',
    );
  });

  it('because the caller cancelled in the middle of a scan asks for nothing more', async () => {
    serve(Array.from({ length: 5_000 }, (_, n) => sampleOf(`GSM${n + 1}`, '901')));
    ncbi.eutils('esummary', {}, [halfAnAnswer]);
    const caller = new AbortController();
    const answer = callTool(searchSamplesTool, { query: 'liver' }, { signal: caller.signal });
    await clock.advance(3_000);
    // One search, and the four batches of records that can be under way at once, of ten.
    expect(ncbi.requests()).toHaveLength(5);
    caller.abort(new Error('The user stopped it.'));
    const { failure } = await clock.settle(answer);
    expect(failure?.code).toBe(JsonRpcErrorCode.RequestCancelled);
    await clock.advance(10_000);
    expect(ncbi.requests()).toHaveLength(5);
  });

  it('is not remembered', async () => {
    serve(FOUR);
    ncbi.eutils('esummary', {}, [status(500)]);
    expect((await search({ query: 'liver' })).failure).toBeDefined();
    serve(FOUR);
    expect((await search({ query: 'liver' })).data.studies).toHaveLength(2);
  });
});
