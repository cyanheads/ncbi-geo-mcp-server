/**
 * @fileoverview Tests for building sample sheets: from matrix files, from the record viewer, and from a list of samples, with whatever could not be read named.
 * @module tests/services/geo/sample-sheet-service.test
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText, gz } from '../../helpers/fixtures.js';
import {
  crlf,
  matrixFolder,
  type SampleSpec,
  seriesMatrix,
  softSamples,
  softStudy,
} from '../../helpers/geo-records.js';
import { type Reply, stalled, status, useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

/** What Entrez knows, by UID. It has no summary of anything else. */
let summaries: Record<string, { gds?: string; gse?: string }> = {};
beforeEach(() => {
  summaries = {};
  ncbi.eutils('esummary', { db: 'gds' }, ({ id = '' }) => {
    const entries = id.split(',').map((uid) => {
      const known = summaries[uid];
      const none = { uid, error: 'cannot get document summary' };
      return [uid, known ? { uid, accession: uid, title: 't', ...known } : none] as const;
    });
    return { result: { uids: id.split(','), ...Object.fromEntries(entries) } };
  });
});

const S = (n: number, ...characteristics: string[]): SampleSpec => ({
  gsm: `GSM${n}`,
  characteristics: characteristics.length > 0 ? characteristics : ['x: 1'],
});

/** A study's matrix folder with the given files. */
function serveMatrices(gse: string, files: Record<string, string | Reply>): void {
  const folder = matrixFolder(gse);
  ncbi.directory(
    folder,
    Object.keys(files).map((name) => ({ name })),
  );
  for (const [name, file] of Object.entries(files)) {
    ncbi.file(`${folder}${name}`, typeof file === 'string' ? gz(file) : [file]);
  }
}
const serveMatrix = (gse: string, ...samples: SampleSpec[]) =>
  serveMatrices(gse, { [`${gse}_series_matrix.txt.gz`]: seriesMatrix(gse, samples) });

/**
 * GSE1 and on, each with the sample of its number, which Entrez places there. Returns the samples. The files are not
 * gzipped, since unpacking takes most of the time when there are hundreds.
 */
function serveNumbered(count: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    const n = index + 1;
    const name = `GSE${n}_series_matrix.txt.gz`;
    summaries[String(300_000_000 + n)] = { gse: String(n) };
    ncbi.directory(matrixFolder(`GSE${n}`), [{ name }]);
    ncbi.file(`${matrixFolder(`GSE${n}`)}${name}`, seriesMatrix(`GSE${n}`, [S(n)]));
    return `GSM${n}`;
  });
}

const sheet = (gse: string, ctx = testContext()) => clock.settle(services.sheets.sheet(gse, ctx));
const listed = (...gsms: string[]) =>
  clock.settle(services.sheets.sheetForSamples(gsms, testContext()));
const gsmsOf = ({ samples }: { samples: { gsm: string }[] }) => samples.map(({ gsm }) => gsm);

const PLATFORM_1 = 'GSE9-GPL1_series_matrix.txt.gz';
const PLATFORM_2 = 'GSE9-GPL2_series_matrix.txt.gz';
const ALL = ['GSM1', 'GSM2', 'GSM3'];

describe('sheet', () => {
  it('has a study’s attributes and the groups GEO’s curators assigned', async () => {
    summaries['200001297'] = { gds: '810' };
    serveMatrices('GSE1297', {
      'GSE1297_series_matrix.txt.gz': fixtureText('matrix/GSE1297_series_matrix.txt'),
    });
    ncbi.file(
      'datasets/GDSnnn/GDS810/soft/GDS810.soft.gz',
      gz(fixtureText('curated/GDS810.soft.txt')),
    );
    const result = await sheet('GSE1297');
    expect(result).toMatchObject({
      studies: ['GSE1297'],
      platforms: ['GPL96'],
      organisms: ['Homo sapiens'],
      twoChannel: false,
      sources: [{ study: 'GSE1297', from: 'series_matrix', fileDate: '2026-10-03' }],
      gaps: [],
    });
    expect(result.attributes.map(({ key }) => key)).toEqual([
      'ref #',
      'group',
      'nft',
      'braak',
      'age',
      'mmse',
      'Sex',
      'pmi',
      'curated:disease state',
    ]);
    expect(result.samples.map(({ attributes }) => attributes['curated:disease state'])).toEqual([
      'severe AD',
      'incipient AD',
      'incipient AD',
    ]);
    expect(JSON.stringify(result)).not.toMatch(/example\.org|555-01|Example Street|Exampleton|Ada/);
  });

  it('joins the files of several platforms, and lists the platform as what separates them', async () => {
    serveMatrices('GSE9', {
      [PLATFORM_1]: seriesMatrix('GSE9', [S(1), S(2)], { listed: ALL }),
      [PLATFORM_2]: seriesMatrix('GSE9', [S(3)], { listed: ALL, platform: 'GPL2' }),
    });
    const result = await sheet('GSE9');
    expect(gsmsOf(result)).toEqual(ALL);
    expect(result.platforms).toEqual(['GPL1', 'GPL2']);
    expect(result.attributes.map(({ key }) => key)).toEqual(['x', 'platform']);
    expect(result.sources).toHaveLength(1);
  });

  it('comes from the record viewer for a study without matrix files', async () => {
    ncbi.missing(matrixFolder('GSE178748'));
    const gsms = ['GSM5396860', 'GSM5396861'];
    ncbi.viewer({ targ: 'self' }, softStudy('GSE178748', gsms));
    ncbi.viewer({ targ: 'gsm' }, crlf(fixtureText('viewer/GSE178748.gsm.txt')), { chunkBytes: 77 });
    const result = await sheet('GSE178748');
    expect(result).toMatchObject({
      twoChannel: true,
      sources: [{ study: 'GSE178748', from: 'record_viewer' }],
      gaps: [],
    });
    expect(gsmsOf(result)).toEqual(gsms);
    expect({ ...result.samples[0]?.attributes }).toEqual({
      'ch1:original tissue': 'Breast cancer',
      'ch1:cell line': 'MDA-MB-231',
      'ch1:treatment': 'shCtBP2',
      'ch2:original tissue': 'Breast cancer',
      'ch2:cell line': 'MDA-MB-231',
      'ch2:treatment': 'untreated',
    });
    expect(JSON.stringify(result)).not.toMatch(/Example Street|Exampleton|Ada/);
  });

  it.each([
    ['private', 'accession_private'],
    ['not-found', 'accession_not_found'],
  ])('asks the viewer before it calls a study without files %s', async (page, reason) => {
    ncbi.missing(matrixFolder('GSE9'));
    ncbi.viewer({}, fixtureText(`viewer/${page}.html`));
    const read = outcome(services.sheets.sheet('GSE9', testContext()));
    expect(await clock.settle(read)).toMatchObject({ data: { reason } });
  });

  describe('of a study whose record lists no samples', () => {
    const lists = (...gsms: string[]) =>
      ncbi.viewer(
        { acc: 'GSE9', targ: 'self' },
        softStudy('GSE9', gsms, ['!Series_sample_organism = Rattus norvegicus']),
      );
    /** What the viewer sends for the samples of such a study: status 200 and nothing. */
    const sendsNoSamples = () => ncbi.viewer({ acc: 'GSE9', targ: 'gsm' }, '');

    it('is empty without a gap, has the organisms of the record, and is asked for once', async () => {
      ncbi.missing(matrixFolder('GSE9'));
      lists();
      const ctx = testContext();
      expect(await sheet('GSE9', ctx)).toEqual({
        studies: ['GSE9'],
        platforms: [],
        organisms: ['Rattus norvegicus'],
        twoChannel: false,
        attributes: [],
        samples: [],
        sources: [],
        gaps: [],
      });
      expect(ncbi.requests('viewer').map(({ params }) => params.targ)).toEqual(['self']);
      const sent = ncbi.requests().length;
      await sheet('GSE9', laterCall(ctx));
      expect(ncbi.requests()).toHaveLength(sent);
    });

    it('is no less complete while the file server or the search index is down', async () => {
      ncbi.file(matrixFolder('GSE9'), [status(503)]);
      ncbi.eutils('esummary', {}, [status(503)]);
      lists();
      expect(await sheet('GSE9')).toMatchObject({ samples: [], gaps: [] });
    });

    it('is still a failure to read when the record lists samples and the viewer sends none', async () => {
      ncbi.missing(matrixFolder('GSE9'));
      lists('GSM1');
      sendsNoSamples();
      const read = await clock.settle(outcome(services.sheets.sheet('GSE9', testContext())));
      expect(read).toMatchObject({
        message: "NCBI's record viewer sent an answer this server does not recognize.",
        data: { reason: 'upstream_unavailable' },
      });
    });

    it('is still a failure to read when the record cannot be read', async () => {
      ncbi.missing(matrixFolder('GSE9'));
      ncbi.missing(matrixFolder('GSE9').replace('matrix/', ''));
      ncbi.viewer({ acc: 'GSE9', targ: 'self' }, [status(503)]);
      sendsNoSamples();
      const read = await clock.settle(outcome(services.sheets.sheet('GSE9', testContext())));
      expect(read).toMatchObject({ data: { reason: 'upstream_unavailable' } });
      expect(ncbi.requests('viewer').some(({ params }) => params.targ === 'gsm')).toBe(false);
    });
  });

  it('comes from the viewer when one of the files cannot be read, and then lacks nothing', async () => {
    serveMatrices('GSE9', {
      [PLATFORM_1]: seriesMatrix('GSE9', [S(1), S(2)], { listed: ALL }),
      [PLATFORM_2]: status(503),
    });
    ncbi.viewer({ targ: 'gsm' }, softSamples('GSE9', [S(1), S(2), S(3)]));
    const result = await sheet('GSE9');
    expect(gsmsOf(result)).toEqual(ALL);
    expect(result.sources).toEqual([{ study: 'GSE9', from: 'record_viewer' }]);
    expect(result.gaps).toEqual([]);
  });

  it('names what is missing when the viewer is down too, and is read again next time', async () => {
    serveMatrices('GSE9', {
      [PLATFORM_1]: seriesMatrix('GSE9', [S(1), S(2)], { listed: ALL }),
      [PLATFORM_2]: status(503),
    });
    ncbi.viewer({}, [status(500)]);
    const result = await sheet('GSE9');
    expect(gsmsOf(result)).toEqual(['GSM1', 'GSM2']);
    expect(result.gaps).toEqual([
      { part: PLATFORM_2, reason: "NCBI's file server answered with HTTP status 503." },
      {
        part: 'all samples of GSE9',
        reason: "NCBI's record viewer answered with HTTP status 500.",
      },
      { part: 'samples of GSE9', reason: "1 of the study's 3 samples were not read." },
    ]);
    ncbi.viewer({ targ: 'gsm' }, softSamples('GSE9', [S(1), S(2), S(3)]));
    expect((await sheet('GSE9')).gaps).toEqual([]);
  });

  // The stalled read lasts until second 45, where the viewer's share of the call ends too: it is never asked.
  it('comes from the viewer when the file server stalls, before the call ends', async () => {
    ncbi.file(matrixFolder('GSE9'), [stalled]);
    ncbi.viewer({ targ: 'self' }, softStudy('GSE9', ['GSM1']));
    ncbi.viewer({ targ: 'gsm' }, softSamples('GSE9', [S(1)]));
    const read = outcome(services.sheets.sheet('GSE9', testContext()));
    await clock.advance(45_000);
    const result = await clock.settle(read, 1000);
    expect(result).toMatchObject({ samples: [{ gsm: 'GSM1' }] });
  });

  it('fails when neither host can be read', async () => {
    ncbi.file(matrixFolder('GSE9'), [status(503)]);
    ncbi.viewer({}, [status(503)]);
    const read = outcome(services.sheets.sheet('GSE9', testContext()));
    expect(await clock.settle(read)).toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });

  it('merges the groups of two DataSets, each group once', async () => {
    summaries['200000009'] = { gds: '1;2' };
    serveMatrix('GSE9', S(1), S(2));
    const block = (value: string, ...gsms: string[]) =>
      `^SUBSET = x\n!subset_description = ${value}\n!subset_sample_id = ${gsms.join(',')}\n!subset_type = age\n`;
    const serve = (gds: string, text: string) =>
      ncbi.file(
        `datasets/GDSnnn/${gds}/soft/${gds}.soft.gz`,
        gz(`^DATABASE = Geo\n${text}!dataset_table_begin\n`),
      );
    serve('GDS1', block('young', 'GSM1', 'GSM2'));
    serve('GDS2', block('young', 'GSM2') + block('5 d', 'GSM2'));
    expect((await sheet('GSE9')).samples.map(({ attributes }) => ({ ...attributes }))).toEqual([
      { x: '1', 'curated:age': 'young' },
      { x: '1', 'curated:age': 'young', 'curated:age [2]': '5 d' },
    ]);
  });

  it('has a gap when curated groups cannot be read, since their keys are missing then', async () => {
    summaries['200000009'] = { gds: '7' };
    serveMatrix('GSE9', S(1));
    ncbi.missing('datasets/GDSnnn/GDS7/soft/GDS7.soft.gz');
    expect((await sheet('GSE9')).gaps).toEqual([
      { part: 'curated groups of GSE9', reason: "NCBI's file server has no file for GDS7." },
    ]);
  });

  it('is read once an hour, and what a caller does to it reaches no one else', async () => {
    serveMatrix('GSE9', S(1), S(2));
    const ctx = testContext();
    const first = await sheet('GSE9', ctx);
    const sent = ncbi.requests().length;
    first.samples.length = 0;
    first.attributes.length = 0;
    expect(gsmsOf(await sheet('GSE9', laterCall(ctx)))).toEqual(['GSM1', 'GSM2']);
    expect(ncbi.requests()).toHaveLength(sent);
    await clock.advance(60 * 60_000);
    await sheet('GSE9');
    expect(ncbi.requests().length).toBeGreaterThan(sent);
  });

  it('is kept for the 200 studies read last', async () => {
    const gsms = serveNumbered(201);
    /** Requests that reading a part of a study takes now. */
    const requestsFor = async (gse: string, part: 'sheet' | 'headers') => {
      const sent = ncbi.requests().length;
      await clock.settle<unknown>(services.sheets[part](gse, testContext()));
      return ncbi.requests().length - sent;
    };
    // One by one where the order matters, and the rest in lists a call has time for.
    for (const gse of ['GSE1', 'GSE2']) await sheet(gse);
    for (const list of [gsms.slice(2, 70), gsms.slice(70, 135), gsms.slice(135, 200)]) {
      expect((await listed(...list)).sheet.samples).toHaveLength(list.length);
    }
    await sheet('GSE201');
    // Matrix files and finished sheets are kept apart, 200 studies of each.
    expect(await requestsFor('GSE2', 'headers')).toBe(0);
    expect(await requestsFor('GSE2', 'sheet')).toBe(0);
    // Its folder's listing is still there, so the one request is for the matrix file.
    expect(await requestsFor('GSE1', 'headers')).toBe(1);
    expect(ncbi.requests().at(-1)?.path).toContain('/GSE1_series_matrix.txt.gz');
    // With the file back, the sheet still has to ask for the study's curated groups.
    expect(await requestsFor('GSE1', 'sheet')).toBe(1);
    expect(ncbi.requests().at(-1)?.host).toBe('eutils');
  });

  it('ends with the caller’s cancellation, and not with gaps', async () => {
    ncbi.file(matrixFolder('GSE9'), [stalled]);
    const caller = new AbortController();
    const read = outcome(services.sheets.sheet('GSE9', testContext({ signal: caller.signal })));
    await clock.tick();
    caller.abort(new DOMException('stopped', 'AbortError'));
    const error = await clock.settle(read);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toHaveProperty('data.reason');
  });
});

describe('headers', () => {
  it('gives the files that could be read, and a gap for each other', async () => {
    serveMatrices('GSE9', {
      [PLATFORM_1]: seriesMatrix('GSE9', [S(1)]),
      [PLATFORM_2]: status(503),
    });
    const { headers, gaps } = await clock.settle(services.sheets.headers('GSE9', testContext()));
    expect(headers.map(({ platform }) => platform)).toEqual(['GPL1']);
    expect(gaps.map(({ part }) => part)).toEqual([PLATFORM_2]);
  });

  it('has neither for a study without matrix files', async () => {
    ncbi.missing(matrixFolder('GSE9'));
    const read = services.sheets.headers('GSE9', testContext());
    expect(await clock.settle(read)).toEqual({ headers: [], gaps: [] });
  });
});

describe('sheetForSamples', () => {
  it('reads the fewest studies that hold the samples, in the order asked for', async () => {
    summaries['300000001'] = { gse: '1;9' };
    summaries['300000002'] = { gse: '2;9' };
    summaries['300000003'] = { gse: '3' };
    serveMatrix('GSE9', S(1), S(2), S(7));
    serveMatrix('GSE3', S(3));
    const result = await listed('gsm3', 'GSM2', ' GSM1 ', 'GSM3');
    expect(result.sheet.samples.map(({ gsm, studies }) => [gsm, studies])).toEqual([
      ['GSM3', ['GSE3']],
      ['GSM2', ['GSE2', 'GSE9']],
      ['GSM1', ['GSE1', 'GSE9']],
    ]);
    expect(result.sheet.studies).toEqual(['GSE9', 'GSE3']);
    expect([result.unavailable, result.deferred]).toEqual([[], []]);
  });

  it('says why a sample is not there: private, deleted, or unknown to GEO', async () => {
    ncbi.viewer({ acc: 'GSM1' }, fixtureText('viewer/private.html'));
    ncbi.viewer({ acc: 'GSM2' }, fixtureText('viewer/deleted.html'));
    ncbi.viewer({ acc: 'GSM3' }, fixtureText('viewer/not-found.html'));
    const { sheet: empty, unavailable } = await listed(...ALL);
    expect(empty.samples).toEqual([]);
    expect(unavailable).toEqual([
      { gsm: 'GSM1', state: 'private', date: '2029-06-17' },
      { gsm: 'GSM2', state: 'deleted', date: '2024-07-22' },
      { gsm: 'GSM3', state: 'not_found' },
    ]);
  });

  it('places a sample by its own record when the index lacks it', async () => {
    ncbi.viewer({ acc: 'GSM1' }, softSamples('GSE9', [S(1)]));
    serveMatrix('GSE9', S(1));
    expect(gsmsOf((await listed('GSM1')).sheet)).toEqual(['GSM1']);
  });

  it('goes on when the index is down, with a gap', async () => {
    ncbi.eutils('esummary', {}, [status(503)]);
    ncbi.viewer({ acc: 'GSM1' }, softSamples('GSE9', [S(1)]));
    serveMatrix('GSE9', S(1));
    const { sheet: result } = await listed('GSM1');
    expect(gsmsOf(result)).toEqual(['GSM1']);
    expect(result.gaps.map(({ part }) => part)).toEqual(['sample index', 'curated groups of GSE9']);
  });

  it('keeps the other studies when one is gone, and does not guess its samples’ state', async () => {
    summaries['300000001'] = { gse: '1' };
    summaries['300000002'] = { gse: '2' };
    serveMatrix('GSE1', S(1));
    ncbi.missing(matrixFolder('GSE2'));
    ncbi.viewer({ acc: 'GSE2' }, fixtureText('viewer/not-found.html'));
    const { sheet: result, unavailable } = await listed('GSM1', 'GSM2');
    expect(gsmsOf(result)).toEqual(['GSM1']);
    expect(unavailable).toEqual([{ gsm: 'GSM2', state: 'unknown' }]);
    expect(result.gaps).toMatchObject([{ part: 'samples of GSE2' }]);
  });

  it('puts off what one call cannot hold: over 500 samples', async () => {
    const samples = Array.from({ length: 503 }, (_, index) => S(1000 + index));
    for (const { gsm } of samples) summaries[`30000${gsm.slice(3)}`] = { gse: '9' };
    serveMatrix('GSE9', ...samples);
    const result = await listed(...samples.map(({ gsm }) => gsm));
    expect(result.sheet.samples).toHaveLength(500);
    expect(result.deferred).toEqual(['GSM1500', 'GSM1501', 'GSM1502']);
  });

  it('puts off the samples of all studies past the first 100', async () => {
    const gsms = serveNumbered(102);
    // 100 studies take most of a call at five requests a second. Half of them are known here, so time is no matter.
    await listed(...gsms.slice(0, 50));
    const result = await listed(...gsms);
    expect(result.sheet.studies).toHaveLength(100);
    expect(result.sheet.samples).toHaveLength(100);
    expect(result.deferred).toEqual(['GSM101', 'GSM102']);
    expect([result.unavailable, result.sheet.gaps]).toEqual([[], []]);
    // A folder and a file for each study read, and none for the two put off.
    expect(ncbi.requests('static')).toHaveLength(200);
  });

  it('puts off the samples of a study the call has no time for', async () => {
    serveNumbered(2);
    await sheet('GSE1');
    const ctx = testContext();
    // Where a list of 100 studies is when its last ones have their turn.
    await clock.advance(41_000);
    const read = await clock.settle(services.sheets.sheetForSamples(['GSM1', 'GSM2'], ctx));
    expect([read.deferred, read.unavailable, read.sheet.gaps]).toEqual([['GSM2'], [], []]);
  });

  it('looks up the state of 20 samples without a summary, and says unknown of the rest', async () => {
    ncbi.viewer({}, fixtureText('viewer/deleted.html'));
    const { unavailable, deferred } = await listed(
      ...Array.from({ length: 22 }, (_, index) => `GSM${index + 1}`),
    );
    expect(ncbi.requests('viewer')).toHaveLength(20);
    expect(unavailable).toHaveLength(22);
    expect(unavailable.slice(0, 20).every(({ state }) => state === 'deleted')).toBe(true);
    expect(unavailable.slice(20)).toEqual([
      { gsm: 'GSM21', state: 'unknown' },
      { gsm: 'GSM22', state: 'unknown' },
    ]);
    expect(deferred).toEqual([]);
  });

  it('refuses anything that is no sample, before a request', async () => {
    const read = outcome(services.sheets.sheetForSamples(['GSM1', 'GSE9'], testContext()));
    expect(await read).toMatchObject({ data: { reason: 'invalid_accession' } });
    expect(ncbi.requests()).toEqual([]);
  });
});

describe('processing', () => {
  it('gives each distinct note once, the most common first', async () => {
    serveMatrix(
      'GSE9',
      { ...S(1), processing: ['log2\tof "ratio"', 'filtered'] },
      { ...S(2), processing: ['RMA'] },
      { ...S(3), processing: ['RMA'] },
      S(4),
    );
    const { samples } = await sheet('GSE9');
    expect(services.sheets.processing(samples)).toEqual([
      { lines: ['RMA'], sampleCount: 2 },
      { lines: ['log2\tof "ratio"', 'filtered'], sampleCount: 1 },
    ]);
  });
});
