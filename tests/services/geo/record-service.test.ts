/**
 * @fileoverview Tests for the state and the record of an accession, from the record viewer and from the file server in its place.
 * @module tests/services/geo/record-service.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText, gz } from '../../helpers/fixtures.js';
import { crlf, matrixFolder, seriesMatrix, softStudy } from '../../helpers/geo-records.js';
import { brokenOff, stalled, status, useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

const study = (gse: string, ctx = testContext()) => clock.settle(services.records.study(gse, ctx));
const failedStudy = (gse: string) =>
  clock.settle(outcome(services.records.study(gse, testContext())));
const state = (kind: 'GSE' | 'GSM' | 'GPL' | 'GDS', id: string) =>
  clock.settle(services.records.state({ kind, id }, testContext()));

/** A study folder on the file server with one matrix file. */
function serveMatrix(gse: string, text: string): void {
  const name = `${gse}_series_matrix.txt.gz`;
  ncbi.directory(matrixFolder(gse), [{ name }]);
  ncbi.file(`${matrixFolder(gse)}${name}`, gz(text));
}

describe('study', () => {
  it('reads the record from the viewer', async () => {
    ncbi.viewer({}, crlf(fixtureText('viewer/GSE1297.self.txt')));
    const { study: record, gaps } = await study('GSE1297');
    expect(gaps).toEqual([]);
    expect(record).toMatchObject({
      accession: 'GSE1297',
      title: "Incipient Alzheimer's Disease: Microarray Correlation Analyses",
      releaseDate: '2004-07-16',
      sampleIds: ['GSM21203', 'GSM21204', 'GSM21205'],
    });
    expect(ncbi.requests()[0]?.params).toEqual({
      acc: 'GSE1297',
      targ: 'self',
      view: 'brief',
      form: 'text',
    });
  });

  it('asks once an hour for the same study', async () => {
    ncbi.viewer({}, softStudy('GSE1', ['GSM1']));
    const ctx = testContext();
    const first = await study('GSE1', ctx);
    first.study.sampleIds.push('GSM9');
    expect((await study('GSE1', laterCall(ctx))).study.sampleIds).toEqual(['GSM1']);
    expect((await state('GSE', 'GSE1')).state).toBe('found');
    expect(ncbi.requests()).toHaveLength(1);
    await clock.advance(60 * 60_000);
    await study('GSE1');
    expect(ncbi.requests()).toHaveLength(2);
  });

  it.each([
    [
      'private',
      'accession_private',
      'Accession "GSE300001" is currently private and is scheduled to be released on Jun 17, 2029.',
      { releaseDate: '2029-06-17' },
    ],
    [
      'deleted',
      'accession_deleted',
      'Accession "GSM8409797" was deleted by the GEO staff on Jul 22, 2024.',
      { deletedOn: '2024-07-22' },
    ],
    [
      'not-found',
      'accession_not_found',
      'Could not find a public or private accession "GSE5000".',
      {},
    ],
  ])(
    'says when a study is %s, in GEO’s words and with its date',
    async (page, reason, message, dates) => {
      ncbi.viewer({}, fixtureText(`viewer/${page}.html`));
      const error = await failedStudy('GSE5000');
      expect(error).toMatchObject({ code: JsonRpcErrorCode.NotFound, message });
      expect(error).toHaveProperty('data', { reason, ...dates });
    },
  );

  it('asks again for a study that was not there', async () => {
    ncbi.viewer({}, [fixtureText('viewer/not-found.html'), softStudy('GSE5000', ['GSM1'])]);
    expect(await failedStudy('GSE5000')).toMatchObject({ data: { reason: 'accession_not_found' } });
    expect((await study('GSE5000')).study.title).toBe('Study GSE5000');
  });

  it('reads an answer again that broke off', async () => {
    const text = softStudy('GSE1', ['GSM1', 'GSM2']);
    ncbi.viewer({}, [brokenOff(text.slice(0, 60)), text]);
    expect((await study('GSE1')).study.sampleIds).toHaveLength(2);
  });
});

describe('a study while the viewer is down', () => {
  it('comes from the matrix file, with a gap that says so and gives its date', async () => {
    ncbi.viewer({}, [status(503)]);
    serveMatrix('GSE1297', fixtureText('matrix/GSE1297_series_matrix.txt'));
    const { study: record, gaps } = await study('GSE1297');
    expect(gaps).toEqual([
      { part: 'study record', reason: 'record read from the matrix file dated 2026-10-03' },
    ]);
    expect(record).toMatchObject({
      title: "Incipient Alzheimer's Disease: Microarray Correlation Analyses",
      organisms: ['Homo sapiens'],
      taxIds: [9606],
      institute: 'Example University',
      contributors: ['Ada B Example', 'Grace Sample'],
      sampleIds: ['GSM21203', 'GSM21204', 'GSM21205'],
      bioproject: 'PRJNA90219',
    });
  });

  it('is not kept, so the viewer is asked again next time', async () => {
    ncbi.viewer({}, [status(503), status(503), status(503), softStudy('GSE9', ['GSM1'])]);
    serveMatrix('GSE9', seriesMatrix('GSE9', [{ gsm: 'GSM1' }]));
    expect((await study('GSE9')).gaps).toHaveLength(1);
    expect((await study('GSE9')).gaps).toEqual([]);
  });

  it('names the organisms of every platform’s file', async () => {
    ncbi.viewer({}, [status(503)]);
    const names = ['GSE9-GPL1_series_matrix.txt.gz', 'GSE9-GPL2_series_matrix.txt.gz'];
    ncbi.directory(
      matrixFolder('GSE9'),
      names.map((name) => ({ name })),
    );
    const organisms = ['Homo sapiens', 'Mus musculus'];
    for (const [index, name] of names.entries()) {
      const samples = [{ gsm: `GSM${index}`, organism: organisms[index] as string }];
      ncbi.file(`${matrixFolder('GSE9')}${name}`, gz(seriesMatrix('GSE9', samples)));
    }
    expect((await study('GSE9')).study.organisms).toEqual(organisms);
  });

  it('is the viewer’s failure when the study has a folder and no matrix file', async () => {
    ncbi.viewer({}, [status(503)]);
    ncbi.missing(matrixFolder('GSE9'));
    ncbi.directory('series/GSEnnn/GSE9/', []);
    expect(await failedStudy('GSE9')).toMatchObject({
      message: "NCBI's record viewer answered with HTTP status 503.",
      data: { reason: 'upstream_unavailable', part: 'record viewer' },
    });
  });

  it('is the viewer’s failure, and never a missing study, when the file server has no folder', async () => {
    ncbi.viewer({}, [status(503)]);
    ncbi.missing(matrixFolder('GSE9'));
    ncbi.missing('series/GSEnnn/GSE9/');
    expect(await failedStudy('GSE9')).toMatchObject({
      data: { reason: 'upstream_unavailable', part: 'record viewer' },
    });
  });

  it('is the viewer’s failure when both hosts are down', async () => {
    ncbi.viewer({}, [status(503)]);
    ncbi.file(matrixFolder('GSE9'), [status(500)]);
    expect(await failedStudy('GSE9')).toMatchObject({ data: { part: 'record viewer' } });
  });

  it.each([
    ['a page it does not know', '<html><body>Scheduled maintenance</body></html>'],
    ['a red sentence it does not know', '<html><font color="red">Try later.</font></html>'],
    ['nothing', ''],
    ['the record of another study', softStudy('GSE8', ['GSM1'])],
  ])('counts %s as an outage, not as a missing study', async (_case, page) => {
    ncbi.viewer({}, page);
    ncbi.missing(matrixFolder('GSE9'));
    ncbi.missing('series/GSEnnn/GSE9/');
    expect(await failedStudy('GSE9')).toMatchObject({
      message: "NCBI's record viewer sent an answer this server does not recognize.",
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('gives the viewer 20 seconds before the file server is asked', async () => {
    ncbi.viewer({}, [stalled]);
    serveMatrix('GSE9', seriesMatrix('GSE9', [{ gsm: 'GSM1' }]));
    const read = services.records.study('GSE9', testContext());
    await clock.advance(19_999);
    expect(ncbi.requests('static')).toEqual([]);
    await clock.advance(1);
    expect(await clock.settle(read)).toMatchObject({
      study: { title: 'Study GSE9' },
      gaps: [{ part: 'study record' }],
    });
  });

  it('says that the viewer was too slow when the file server has nothing either', async () => {
    ncbi.viewer({}, [stalled]);
    ncbi.missing(matrixFolder('GSE9'));
    ncbi.missing('series/GSEnnn/GSE9/');
    const read = outcome(services.records.study('GSE9', testContext()));
    await clock.advance(20_000);
    expect(await clock.settle(read)).toMatchObject({
      message: "NCBI's record viewer did not answer in time.",
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('ends with the caller’s cancellation, without asking the file server', async () => {
    ncbi.viewer({}, [stalled]);
    const caller = new AbortController();
    const ctx = testContext({ signal: caller.signal });
    const read = outcome(services.records.study('GSE9', ctx));
    await clock.tick();
    caller.abort(new DOMException('stopped', 'AbortError'));
    expect(await read).not.toHaveProperty('data.reason');
    expect(ncbi.requests('static')).toEqual([]);
  });
});

describe('state', () => {
  it('gives the kept fields of a found record, without its contacts', async () => {
    ncbi.viewer({}, crlf(fixtureText('viewer/GSM21203.quick.txt')));
    const found = await state('GSM', 'GSM21203');
    expect(found.state).toBe('found');
    const { record } = found as { record: string };
    expect(record.split('\n').slice(0, 2)).toEqual([
      '^SAMPLE = GSM21203',
      '!Sample_title = Severe 701',
    ]);
    expect(record).toContain('!Sample_series_id = GSE1297');
    expect(record).not.toMatch(/contact_|example\.org|555-/);
  });

  it('reads a private, a deleted, and a missing record', async () => {
    ncbi.viewer({ acc: 'GSE300001' }, fixtureText('viewer/private.html'));
    ncbi.viewer({ acc: 'GSM8409797' }, fixtureText('viewer/deleted.html'));
    ncbi.viewer({ acc: 'GSE5000' }, fixtureText('viewer/not-found.html'));
    expect(await state('GSE', 'GSE300001')).toMatchObject({
      state: 'private',
      releaseDate: '2029-06-17',
    });
    expect(await state('GSM', 'GSM8409797')).toMatchObject({
      state: 'deleted',
      deletedOn: '2024-07-22',
    });
    expect(await state('GSE', 'GSE5000')).toMatchObject({ state: 'not_found' });
  });

  it.each([
    ['GSM', 'GSM21203', 'samples/GSM21nnn/GSM21203/', '^SAMPLE = GSM21203'],
    ['GPL', 'GPL96', 'platforms/GPLnnn/GPL96/', '^PLATFORM = GPL96'],
    ['GDS', 'GDS810', 'datasets/GDSnnn/GDS810/', '^DATASET = GDS810'],
  ] as const)(
    'finds a %s by its folder while the viewer is down',
    async (kind, id, folder, record) => {
      ncbi.viewer({}, [status(503)]);
      ncbi.directory(folder, []);
      expect(await state(kind, id)).toEqual({ state: 'found', record });
    },
  );

  it('knows nothing of a record without a folder while the viewer is down', async () => {
    ncbi.viewer({}, [status(503)]);
    ncbi.missing('samples/GSMnnn/GSM9/');
    const read = outcome(services.records.state({ kind: 'GSM', id: 'GSM9' }, testContext()));
    expect(await clock.settle(read)).toMatchObject({
      data: { reason: 'upstream_unavailable', part: 'record viewer' },
    });
  });
});

describe('columnDefinitions', () => {
  const definitions = (gsm: string) =>
    clock.settle(outcome(services.records.columnDefinitions(gsm, testContext())));

  it('reads what a sample’s columns mean', async () => {
    ncbi.viewer({ view: 'quick' }, crlf(fixtureText('viewer/GSM21203.quick.txt')));
    expect(await definitions('GSM21203')).toMatchObject({
      gsm: 'GSM21203',
      columns: [
        { name: 'ID_REF', definition: 'Affymetrix gene ID' },
        { name: 'VALUE', definition: "'signal' a measure of the abundance of a transcript" },
        { name: 'ABS_CALL' },
        { name: 'DETECTION P-VALUE' },
      ],
    });
  });

  it('has none for a sample that defines none, as a sequenced one', async () => {
    ncbi.viewer({}, crlf('^SAMPLE = GSM1\n!Sample_title = x\n'));
    expect(await definitions('GSM1')).toEqual({ gsm: 'GSM1', columns: [] });
  });

  it('says when the sample is gone', async () => {
    ncbi.viewer({}, fixtureText('viewer/deleted.html'));
    expect(await definitions('GSM8409797')).toMatchObject({
      data: { reason: 'accession_deleted', deletedOn: '2024-07-22' },
    });
  });

  it('fails on a page it does not know', async () => {
    ncbi.viewer({}, '<html>Maintenance</html>');
    expect(await definitions('GSM1')).toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });
});
