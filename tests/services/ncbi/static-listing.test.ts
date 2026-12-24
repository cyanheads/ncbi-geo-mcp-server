/**
 * @fileoverview Tests for directory pages of the static host, `filelist.txt`, and NCBI's count files.
 * @module tests/services/ncbi/static-listing.test
 */

import { describe, expect, it } from 'vitest';
import { fileType } from '@/services/ncbi/static-listing.js';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText } from '../../helpers/fixtures.js';
import { status, useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

const FOLDER = 'series/GSE1nnn/GSE1234/suppl/';
const ROOT = 'https://ftp.ncbi.nlm.nih.gov/geo/';
const directory = (path = FOLDER) => clock.settle(services.listing.directory(path, testContext()));

describe('directory', () => {
  it('reads the files of a real page: name, type, rounded size, date, and address', async () => {
    const folder = 'series/GSE3nnn/GSE3165/matrix/';
    ncbi.file(folder, fixtureText('static/GSE3165-matrix.html'));
    const files = await directory(folder);
    expect(files).toHaveLength(4);
    expect(files?.slice(0, 2)).toEqual([
      {
        name: 'GSE3165-GPL1390_series_matrix.txt.gz',
        type: 'TXT',
        level: 'study',
        origin: 'ncbi',
        sizeBytes: 5_557_453,
        sizeIsRounded: true,
        date: '2026-10-03',
        url: `${ROOT}${folder}GSE3165-GPL1390_series_matrix.txt.gz`,
      },
      {
        name: 'GSE3165-GPL885_series_matrix.txt.gz',
        type: 'TXT',
        level: 'study',
        origin: 'ncbi',
        sizeBytes: 896_000,
        sizeIsRounded: true,
        date: '2026-10-03',
        url: `${ROOT}${folder}GSE3165-GPL885_series_matrix.txt.gz`,
      },
    ]);
  });

  it('leaves out folders, so a folder of folders exists and has no files', async () => {
    ncbi.file('series/GSE1nnn/GSE1297/', fixtureText('static/GSE1297-study.html'));
    expect(await directory('series/GSE1nnn/GSE1297/')).toEqual([]);
  });

  it('reads each way a size is printed', async () => {
    ncbi.directory(FOLDER, [
      { name: 'a.txt', size: '0' },
      { name: 'b.txt', size: '230' },
      { name: 'c.txt', size: '7.9K' },
      { name: 'd.txt', size: '1.5G' },
      { name: 'e.txt', size: '2T' },
      { name: 'f.txt', size: '-' },
    ]);
    const sizes = (await directory())?.map(({ sizeBytes, sizeIsRounded }) => [
      sizeBytes,
      sizeIsRounded,
    ]);
    expect(sizes).toEqual([
      [0, undefined],
      [230, undefined],
      [8090, true],
      [1_610_612_736, true],
      [2_199_023_255_552, true],
      [undefined, undefined],
    ]);
  });

  it('gives a name as its submitter wrote it, and an address that leads to it', async () => {
    const names = ['GSE1 counts & "TPM" (v2).txt.gz', '100% β.csv', 'a+b.txt', 'c#1.txt'];
    ncbi.directory(
      FOLDER,
      names.map((name) => ({ name })),
    );
    const files = await directory();
    expect(files?.map(({ name }) => name)).toEqual(names);
    for (const { name, url = '' } of files ?? []) {
      expect(decodeURIComponent(new URL(url).pathname)).toBe(`/geo/${FOLDER}${name}`);
      expect(new URL(url).hash).toBe('');
    }
  });

  it('tells a sample’s files from a study’s, and the submitter’s from NCBI’s', async () => {
    const sample = 'samples/GSM1nnn/GSM1234/suppl/';
    ncbi.directory(sample, [{ name: 'GSM1234.cel.gz' }]);
    ncbi.directory(FOLDER, [{ name: 'GSE1234_RAW.tar' }, { name: 'filelist.txt' }]);
    expect(await directory(sample)).toMatchObject([
      { level: 'sample', gsm: 'GSM1234', origin: 'submitter' },
    ]);
    const files = await directory();
    expect(files).toMatchObject([
      { level: 'study', origin: 'submitter' },
      { level: 'study', origin: 'ncbi' },
    ]);
    expect(files?.[0]).not.toHaveProperty('gsm');
  });

  it('is undefined for a folder that does not exist, and asks for it again next time', async () => {
    ncbi.missing(FOLDER);
    expect(await directory()).toBeUndefined();
    ncbi.directory(FOLDER, [{ name: 'a.txt' }]);
    expect(await directory()).toHaveLength(1);
  });

  it('takes a path without its closing slash as the same folder', async () => {
    ncbi.directory(FOLDER, [{ name: 'a.txt' }]);
    await directory(FOLDER.slice(0, -1));
    await directory();
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('keeps a page for an hour, and hands out copies', async () => {
    ncbi.directory(FOLDER, [{ name: 'a.txt' }]);
    const ctx = testContext();
    const first = await clock.settle(services.listing.directory(FOLDER, ctx));
    first?.pop();
    await clock.advance(59 * 60_000);
    const second = await clock.settle(services.listing.directory(FOLDER, laterCall(ctx)));
    expect(second).toHaveLength(1);
    second?.pop();
    expect(await directory()).toHaveLength(1);
    expect(ncbi.requests()).toHaveLength(1);
    await clock.advance(60_000);
    await directory();
    expect(ncbi.requests()).toHaveLength(2);
  });

  it('keeps the 500 folders read last', async () => {
    const folder = (n: number) => `series/GSEnnn/GSE${n}/suppl/`;
    const requestsFor = async (...folders: number[]) => {
      const sent = ncbi.requests().length;
      await clock.settle(
        Promise.all(folders.map((n) => services.listing.directory(folder(n), testContext()))),
      );
      return ncbi.requests().length - sent;
    };
    const all = Array.from({ length: 501 }, (_, index) => index + 1);
    for (const n of all) ncbi.directory(folder(n), [{ name: 'a.txt' }]);
    // One by one where the order matters. More than 90 at once would be too many for the queue.
    for (const n of [1, 2]) await requestsFor(n);
    for (let at = 2; at < 500; at += 83) await requestsFor(...all.slice(at, at + 83));
    expect(ncbi.requests()).toHaveLength(500);
    await requestsFor(501);
    expect(await requestsFor(2)).toBe(0);
    expect(await requestsFor(1)).toBe(1);
  });

  it('reads a page that ended early again', async () => {
    const page = fixtureText('static/GSE3165-matrix.html');
    ncbi.file(FOLDER, [page.slice(0, page.indexOf('GSE3165-GPL887')), page]);
    expect(await directory()).toHaveLength(4);
    expect(ncbi.requests()).toHaveLength(2);
  });

  it.each([
    ['a page of another kind', '<html><title>Maintenance</title><pre></pre></html>'],
    [
      'a row in another shape',
      fixtureText('static/GSE3165-matrix.html').replace('2026-10-03 20:36  4.2M', 'Oct 3 4.2M'),
    ],
  ])('fails on %s, and never as a shorter list', async (_case, page) => {
    ncbi.file(FOLDER, page);
    expect(
      await clock.settle(outcome(services.listing.directory(FOLDER, testContext()))),
    ).toMatchObject({
      message: "NCBI's file server sent an answer this server does not recognize.",
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('fails when the host does, since that says nothing about the folder', async () => {
    ncbi.file(FOLDER, [status(503)]);
    expect(
      await clock.settle(outcome(services.listing.directory(FOLDER, testContext()))),
    ).toMatchObject({
      data: { reason: 'upstream_unavailable', status: 503 },
    });
  });
});

describe('fileList', () => {
  const PATH = 'series/GSE64nnn/GSE64469/suppl/filelist.txt';
  const fileList = () => clock.settle(services.listing.fileList('GSE64469', testContext()));

  it('reads the archive and its members, each with its exact size and its own address', async () => {
    ncbi.file(PATH, fixtureText('static/GSE64469-filelist.txt'));
    const files = await fileList();
    expect(files).toHaveLength(4);
    expect(files?.slice(0, 2)).toEqual([
      {
        name: 'GSE64469_RAW.tar',
        type: 'TAR',
        level: 'study',
        origin: 'submitter',
        sizeBytes: 491_520,
        date: '2014-12-24',
        url: `${ROOT}series/GSE64nnn/GSE64469/suppl/GSE64469_RAW.tar`,
      },
      {
        name: 'GSM1571887_MGA3_LogRPKM.xls.gz',
        type: 'XLS',
        level: 'sample',
        origin: 'submitter',
        gsm: 'GSM1571887',
        sizeBytes: 217_034,
        date: '2014-12-23',
        url: `${ROOT}samples/GSM1571nnn/GSM1571887/suppl/GSM1571887_MGA3_LogRPKM.xls.gz`,
      },
    ]);
  });

  it('says which archive holds a member without a sample', async () => {
    const list = `${fixtureText('static/GSE64469-filelist.txt')}File\tGPL1_design.txt\t12/23/2014 10:34:54\t12\tTXT\n`;
    ncbi.file(PATH, list);
    const file = (await fileList())?.at(-1);
    expect(file).toMatchObject({ level: 'study', inArchive: 'GSE64469_RAW.tar' });
    expect(file).not.toHaveProperty('url');
  });

  it('leaves out a size and a date it cannot read', async () => {
    ncbi.file(PATH, '#Archive/File\tName\tTime\tSize\tType\nFile\tGSM5_a b.txt\t\t?\tTXT\n');
    expect(await fileList()).toEqual([
      {
        name: 'GSM5_a b.txt',
        type: 'TXT',
        level: 'sample',
        origin: 'submitter',
        gsm: 'GSM5',
        url: `${ROOT}samples/GSMnnn/GSM5/suppl/GSM5_a%20b.txt`,
      },
    ]);
  });

  it('is undefined for a study without an archive', async () => {
    ncbi.missing(PATH);
    expect(await fileList()).toBeUndefined();
  });

  it('fails on a page in the place of the list', async () => {
    ncbi.file(PATH, '<html>Maintenance</html>');
    const read = outcome(services.listing.fileList('GSE64469', testContext()));
    expect(await clock.settle(read)).toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });
});

describe('ncbiCounts', () => {
  const COUNTS = 'rnaseq_counts/GSE164nnn/';
  const RAW = 'GSE164073_raw_counts_GRCh38.p13_NCBI.tsv.gz';
  const TPM = 'GSE164073_norm_counts_TPM_GRCh38.p13_NCBI.tsv.gz';
  const FPKM = 'GSE164073_norm_counts_FPKM_GRCh38.p13_NCBI.tsv.gz';
  const counts = () => clock.settle(services.listing.ncbiCounts('GSE164073', testContext()));
  const asked = () => ncbi.requests().map(({ method, path }) => `${method} ${path}`);

  // The router fails a test that reads the folder, whose page can take NCBI longer than a call has.
  it('asks for the three files by name, and gives the exact size and the date of each', async () => {
    for (const [name, content] of [
      [RAW, 'a'.repeat(2_000_001)],
      [TPM, 'tpm'],
      [FPKM, 'fpkm'],
    ] as const) {
      // Late on the 16th in US Eastern time, by which GEO dates its files.
      ncbi.file(`${COUNTS}${name}`, content, { modified: 'Sat, 17 Dec 2022 03:42:11 GMT' });
    }
    const file = (name: string, sizeBytes: number) => ({
      name,
      type: 'TSV',
      level: 'study',
      origin: 'ncbi',
      sizeBytes,
      date: '2022-12-16',
      url: `${ROOT}${COUNTS}${name}`,
    });
    const files = [file(FPKM, 4), file(TPM, 3), file(RAW, 2_000_001)];
    expect(await counts()).toEqual(files);
    expect(asked().toSorted()).toEqual(
      [FPKM, TPM, RAW].map((name) => `HEAD ${COUNTS}${name}`).toSorted(),
    );

    // Found files are kept for an hour.
    expect(await counts()).toEqual(files);
    expect(asked()).toHaveLength(3);
  });

  it('is empty after one request for a study without counts, and asks again the next time', async () => {
    ncbi.missing(`${COUNTS}${RAW}`);
    expect(await counts()).toEqual([]);
    expect(asked()).toEqual([`HEAD ${COUNTS}${RAW}`]);
    expect(await counts()).toEqual([]);
    expect(asked()).toHaveLength(2);
  });

  it('leaves out one of the files that is not there', async () => {
    ncbi.file(`${COUNTS}${RAW}`, 'raw');
    ncbi.file(`${COUNTS}${TPM}`, 'tpm');
    ncbi.missing(`${COUNTS}${FPKM}`);
    expect((await counts()).map(({ name }) => name)).toEqual([TPM, RAW]);
  });

  it('leaves the size and date out when the answer does not say them', async () => {
    const headers = { 'content-length': '', 'last-modified': '' };
    for (const name of [RAW, TPM, FPKM]) ncbi.file(`${COUNTS}${name}`, 'x', { headers });
    const [file] = await counts();
    expect(file).toEqual({
      name: FPKM,
      type: 'TSV',
      level: 'study',
      origin: 'ncbi',
      url: `${ROOT}${COUNTS}${FPKM}`,
    });
  });

  it('fails when NCBI does not answer, so that a study is not taken for one without counts', async () => {
    ncbi.file(`${COUNTS}${RAW}`, status(500));
    const read = outcome(services.listing.ncbiCounts('GSE164073', testContext()));
    expect(await clock.settle(read)).toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });
});

describe('fileType', () => {
  it.each([
    ['counts.csv.gz', 'CSV'],
    ['counts.CSV', 'CSV'],
    ['table.xlsx', 'XLSX'],
    ['peaks.bed.bz2', 'BED'],
    ['cells.h5ad', 'H5AD'],
    ['a.b.v2', 'V2'],
    ['reads.7z', '7Z'],
    ['matrix.gz', 'GZ'],
    ['counts.1', 'OTHER'],
    ['README', 'OTHER'],
    ['', 'OTHER'],
  ])('reads %j as %s', (name, type) => {
    expect(fileType(name)).toBe(type);
  });
});
