/**
 * @fileoverview Tests for finding a study's matrices and reading their rows, over a cut Series Matrix and count file.
 * @module tests/services/matrix/matrix-service.test
 */

import { describe, expect, it } from 'vitest';
import type { MatrixRef } from '@/services/ncbi/types.js';
import { laterCall, outcome, take, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText, gz, lines } from '../../helpers/fixtures.js';
import { summaries, summary } from '../../helpers/geo-answers.js';
import { brokenOff, status, useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

const FOLDER = 'series/GSE1nnn/GSE1297/matrix/';
const FILE = `${FOLDER}GSE1297_series_matrix.txt.gz`;
const matrix = fixtureText('matrix/GSE1297_series_matrix.txt');

const ref: MatrixRef = {
  source: 'series_matrix',
  study: 'GSE1297',
  platform: 'GPL96',
  organisms: ['Homo sapiens'],
  valueType: 'submitter',
  url: `https://ftp.ncbi.nlm.nih.gov/geo/${FILE}`,
  sampleIds: ['GSM21203', 'GSM21204', 'GSM21205'],
};

describe('extract', () => {
  it('returns the asked rows, with the range and sums of the whole file', async () => {
    ncbi.file(FILE, gz(matrix), { chunkBytes: 97 });
    const read = await clock.settle(
      services.matrices.extract(ref, new Set(['201746_at', 'not_there']), testContext()),
    );
    expect([...read.rows]).toEqual([['201746_at', [343.9, 231.5, 317.4]]]);
    expect(read.range).toEqual({ min: 4.9, max: 6608, missing: 0 });
    expect(read.totals.map((total) => total.toFixed(1))).toEqual(['7834.3', '6753.5', '9864.4']);
  });

  it('reads missing-value tokens and infinite values as null, never as zero', async () => {
    const row = '"201746_at"\t343.9\t231.5\t317.4';
    ncbi.file(FILE, gz(matrix.replace(row, '"201746_at"\tNA\tInf\t0')));
    const read = await clock.settle(
      services.matrices.extract(ref, new Set(['201746_at']), testContext()),
    );
    expect(read.rows.get('201746_at')).toEqual([null, null, 0]);
    expect(read.range).toMatchObject({ min: 0, missing: 2 });
  });

  it('asks NCBI once for the same rows, and hands out copies', async () => {
    ncbi.file(FILE, gz(matrix));
    const ctx = testContext();
    const ids = new Set(['117_at']);
    const first = await clock.settle(services.matrices.extract(ref, ids, ctx));
    first.rows.get('117_at')?.fill(-1);
    const second = await clock.settle(services.matrices.extract(ref, ids, laterCall(ctx)));
    expect(second.rows.get('117_at')).toEqual([92, 114.2, 363.4]);
    expect(ncbi.requests()).toHaveLength(1);
  });

  /** Reads one row, and says how many requests that took. */
  const requestsFor = async (id: string) => {
    const sent = ncbi.requests().length;
    await clock.settle(services.matrices.extract(ref, new Set([id]), testContext()));
    return ncbi.requests().length - sent;
  };

  it('keeps rows for an hour', async () => {
    ncbi.file(FILE, gz(matrix));
    expect(await requestsFor('117_at')).toBe(1);
    await clock.advance(60 * 60_000 - 1);
    expect(await requestsFor('117_at')).toBe(0);
    await clock.advance(1);
    expect(await requestsFor('117_at')).toBe(1);
  });

  it('keeps the 50 sets of rows read last', async () => {
    ncbi.file(FILE, matrix);
    for (let n = 1; n <= 51; n++) expect(await requestsFor(`row ${n}`)).toBe(1);
    expect(await requestsFor('row 2')).toBe(0);
    expect(await requestsFor('row 1')).toBe(1);
  });

  it('fails when the table never reaches its end marker, after reading the file three times', async () => {
    ncbi.file(FILE, gz(matrix.replace('!series_matrix_table_end\n', '')));
    const read = services.matrices.extract(ref, new Set(['117_at']), testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'upstream_unavailable', host: 'ftp.ncbi.nlm.nih.gov' },
    });
    expect(ncbi.requests()).toHaveLength(3);
  });

  it('reads the file again when the download breaks off', async () => {
    ncbi.file(FILE, [brokenOff(gz(matrix).subarray(0, 400)), gz(matrix)]);
    const read = await clock.settle(
      services.matrices.extract(ref, new Set(['117_at']), testContext()),
    );
    expect(read.rows.get('117_at')).toEqual([92, 114.2, 363.4]);
  });

  it('refuses a file over the read limit before downloading it', async () => {
    ncbi.file(FILE, gz(matrix), { headers: { 'content-length': String(301 * 1024 * 1024) } });
    const read = services.matrices.extract(ref, new Set(['117_at']), testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'read_limit_exceeded', sizeBytes: 301 * 1024 * 1024 },
    });
    expect(ncbi.requests()).toHaveLength(1);
  });
});

describe('extract, on odd tables', () => {
  const extract = (text: string, ...ids: string[]) => {
    ncbi.file(FILE, gz(text));
    return clock.settle(outcome(services.matrices.extract(ref, new Set(ids), testContext())));
  };

  it('gives a sample without one value no sum, where zero would read as one', async () => {
    const rows = lines('"p1"\t1\tNA\t0', '"p2"\t2\t\t0');
    const text = matrix.replace(/(?<="GSM21205"\n)"1007_s_at"[^!]*/, rows);
    expect(await extract(text, 'p2')).toEqual({
      rows: new Map([['p2', [2, null, 0]]]),
      range: { min: 0, max: 2, missing: 2 },
      totals: [3, Number.NaN, 0],
    });
  });

  it('has no range when the table holds no value', async () => {
    const text = matrix.replace(/(?<="GSM21205"\n)"1007_s_at"[^!]*/, '"p1"\tNA\tnull\t\n');
    const read = await extract(text, 'p1');
    expect(read).not.toHaveProperty('range');
    expect(read).toMatchObject({ rows: new Map([['p1', [null, null, null]]]) });
  });

  it('fails when an asked row is there twice, and not when another one is', async () => {
    const text = matrix.replace('"1053_at"', '"117_at"');
    expect(await extract(text, '117_at')).toMatchObject({
      data: { reason: 'upstream_unavailable' },
      message: expect.stringContaining('two rows of the same ID'),
    });
    expect(await extract(text, '121_at')).toMatchObject({
      rows: new Map([['121_at', [1105.5, 1475.3, 2273.9]]]),
    });
  });

  it('fails when the file is gone', async () => {
    ncbi.missing(FILE);
    const read = services.matrices.extract(ref, new Set(['117_at']), testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({
      data: { reason: 'upstream_unavailable' },
      message: expect.stringContaining('no longer has this matrix file'),
    });
  });
});

describe('rows', () => {
  it('gives every row in file order, and lets go of the file when the loop is left', async () => {
    ncbi.file(FILE, gz(matrix));
    const all = await clock.settle(take(services.matrices.rows(ref, testContext())));
    expect(all).toHaveLength(7);
    expect(all[0]).toEqual({ featureId: '1007_s_at', values: [6141.2, 4897, 6608] });
    // The helpers fail this test if the body or the large-read slot is still held.
    expect(await clock.settle(take(services.matrices.rows(ref, testContext()), 2))).toHaveLength(2);
  });
});

describe('locate', () => {
  it('leaves out a Series Matrix with an empty table', async () => {
    ncbi.missing('rnaseq_counts/GSE272nnn/');
    const folder = 'series/GSE272nnn/GSE272731/matrix/';
    ncbi.directory(folder, [{ name: 'GSE272731_series_matrix.txt.gz', size: '3.0K' }]);
    ncbi.file(
      `${folder}GSE272731_series_matrix.txt.gz`,
      gz(fixtureText('matrix/GSE272731_series_matrix.txt')),
    );
    const located = await clock.settle(services.matrices.locate('GSE272731', testContext()));
    expect(located).toEqual({ matrices: [], gaps: [] });
  });

  it("uses the header's one organism, with a gap, when the platform's summary cannot be read", async () => {
    ncbi.missing('rnaseq_counts/GSE1nnn/');
    ncbi.directory(FOLDER, [{ name: 'GSE1297_series_matrix.txt.gz', size: '1.5M' }]);
    ncbi.file(FILE, gz(matrix));
    ncbi.eutils('esummary', { id: '100000096' }, [status(400)]);
    const { matrices, gaps } = await clock.settle(
      services.matrices.locate('GSE1297', testContext()),
    );
    expect(matrices).toEqual([
      expect.objectContaining({
        source: 'series_matrix',
        platform: 'GPL96',
        organisms: ['9606'],
        rowCount: 22283,
        fileDate: '2026-10-03',
        sampleIds: ['GSM21203', 'GSM21204', 'GSM21205'],
      }),
    ]);
    expect(gaps).toEqual([{ part: 'platform organisms', reason: expect.any(String) }]);
  });

  /** GSE1297 as part of a study of two organisms, whose header does not say which of them this platform measures. */
  const locateMixed = () => {
    const taxId = '!Series_platform_taxid\t"9606"\n';
    ncbi.missing('rnaseq_counts/GSE1nnn/');
    ncbi.directory(FOLDER, [{ name: 'GSE1297_series_matrix.txt.gz', size: '1.5M' }]);
    ncbi.file(FILE, gz(matrix.replace(taxId, `${taxId}${taxId.replace('9606', '10090')}`)));
    return clock.settle(services.matrices.locate('GSE1297', testContext()));
  };

  it('leaves the organism open, with a gap, when the summary cannot be read and the header lists several', async () => {
    ncbi.eutils('esummary', { id: '100000096' }, [status(400)]);
    const { matrices, gaps } = await locateMixed();
    expect(matrices).toMatchObject([{ platform: 'GPL96', organisms: [], rowCount: 22283 }]);
    expect(gaps).toEqual([
      { part: 'platform organisms', reason: expect.stringContaining('HTTP status 400') },
    ]);
  });

  it.each([
    ['has no summary of the platform', summaries([])],
    ['names no organism in its summary', summaries([summary('GPL96', { taxon: '' })])],
  ])('says that NCBI has no organism when it %s', async (_what, answer) => {
    ncbi.eutils('esummary', { id: '100000096' }, answer);
    const { matrices, gaps } = await locateMixed();
    expect(matrices).toMatchObject([{ platform: 'GPL96', organisms: [] }]);
    expect(gaps).toEqual([
      { part: 'platform organisms', reason: 'NCBI has no organism for GPL96.' },
    ]);
  });

  it("takes the summary's organism before the several of the header", async () => {
    const mouse = summary('GPL96', { taxon: 'Mus musculus' });
    ncbi.eutils('esummary', { id: '100000096' }, summaries([mouse]));
    const { matrices, gaps } = await locateMixed();
    expect(matrices).toMatchObject([{ organisms: ['Mus musculus'] }]);
    expect(gaps).toEqual([]);
  });
});

describe('locate, for studies with count files', () => {
  const COUNTS = 'rnaseq_counts/GSE164nnn/';
  const SERIES = 'series/GSE164nnn/GSE164073/matrix/';
  const TPM = `${COUNTS}GSE164073_norm_counts_TPM_GRCh38.p13_NCBI.tsv.gz`;
  const FPKM = `${COUNTS}GSE164073_norm_counts_FPKM_GRCh38.p13_NCBI.tsv.gz`;
  const RAW = `${COUNTS}GSE164073_raw_counts_GRCh38.p13_NCBI.tsv.gz`;
  const listing = fixtureText('static/rnaseq_counts-GSE164nnn.html');
  const tpm = fixtureText('matrix/GSE164073_norm_counts_TPM.tsv');
  const samples = ['GSM4996084', 'GSM4996085', 'GSM4996086'];

  /** The study's Series Matrix, whose table is empty as it is for every sequencing study. */
  const seriesMatrix = (taxId: string) => {
    ncbi.directory(SERIES, [{ name: 'GSE164073_series_matrix.txt.gz', size: '4.1K' }]);
    const text = lines(
      '!Series_geo_accession\t"GSE164073"',
      '!Series_title\t"A sequencing study"',
      '!Series_sample_id\t"GSM4996084 "',
      `!Series_platform_taxid\t"${taxId}"`,
      '!Sample_title\t"Cornea, mock"',
      '!Sample_geo_accession\t"GSM4996084"',
      '!Sample_channel_count\t"1"',
      '!Sample_platform_id\t"GPL18573"',
      '!Sample_data_row_count\t"0"',
      '!series_matrix_table_begin',
      '"ID_REF"\t"GSM4996084"',
      '!series_matrix_table_end',
    );
    ncbi.file(`${SERIES}GSE164073_series_matrix.txt.gz`, gz(text));
  };

  const locate = () => clock.settle(services.matrices.locate('GSE164073', testContext()));

  it("lists TPM, FPKM, and raw counts, with each file's samples, exact size, and date", async () => {
    seriesMatrix('9606');
    ncbi.file(COUNTS, listing);
    const files = { [TPM]: gz(tpm), [FPKM]: gz(`${tpm}1\t2\t3\t4\n`), [RAW]: gz(tpm.slice(0, 80)) };
    for (const [path, body] of Object.entries(files)) {
      // Late on the 16th in US Eastern time, by which GEO dates its files.
      ncbi.file(path, body, { modified: 'Sat, 17 Dec 2022 03:42:11 GMT' });
    }
    const shared = {
      source: 'ncbi_counts',
      study: 'GSE164073',
      organisms: ['Homo sapiens'],
      fileDate: '2022-12-16',
      sampleIds: samples,
    };
    expect(await locate()).toEqual({
      matrices: (
        [
          ['tpm', TPM],
          ['fpkm', FPKM],
          ['raw_count', RAW],
        ] as const
      ).map(([valueType, path]) => ({
        ...shared,
        valueType,
        url: `https://ftp.ncbi.nlm.nih.gov/geo/${path}`,
        compressedBytes: files[path]?.byteLength,
      })),
      gaps: [],
    });
  });

  it('reads the samples from the start of a count file, and reports the size of all of it', async () => {
    seriesMatrix('9606');
    ncbi.file(COUNTS, listing);
    ncbi.file(FPKM, gz(tpm));
    ncbi.file(RAW, gz(tpm));
    // Not gzipped, so that its size is plain to see: 300 KB, of which the first 256 KB are asked for.
    ncbi.file(TPM, tpm.padEnd(300 * 1024, '1\t2\t3\t4\n'));
    const { matrices } = await locate();
    expect(matrices[0]).toMatchObject({ compressedBytes: 307_200, sampleIds: samples });
    const asked = ncbi.requests('static').find(({ path }) => path === TPM);
    expect(asked?.headers.get('range')).toBe('bytes=0-262143');
  });

  it('lists the count files there are, and takes none of another study for them', async () => {
    seriesMatrix('9606');
    ncbi.directory(COUNTS, [
      { name: 'GSE1640_raw_counts_GRCh38.p13_NCBI.tsv.gz' },
      { name: 'GSE164073_raw_counts_GRCh38.p13_NCBI.tsv.gz' },
      { name: 'GSE1640731_norm_counts_TPM_GRCh38.p13_NCBI.tsv.gz' },
    ]);
    ncbi.file(RAW, gz(tpm));
    const { matrices, gaps } = await locate();
    expect(matrices.map(({ valueType, url }) => [valueType, url])).toEqual([
      ['raw_count', `https://ftp.ncbi.nlm.nih.gov/geo/${RAW}`],
    ]);
    expect(gaps).toEqual([]);
  });

  it('names a gap for the one count file it cannot read, and lists the others', async () => {
    seriesMatrix('9606');
    ncbi.file(COUNTS, listing);
    ncbi.file(TPM, gz('GeneID\tcornea 1\tcornea 2\n7157\t1\t2\n'));
    ncbi.file(FPKM, [status(400)]);
    ncbi.file(RAW, gz(tpm));
    const { matrices, gaps } = await locate();
    expect(matrices.map(({ valueType }) => valueType)).toEqual(['raw_count']);
    expect(gaps).toHaveLength(2);
    expect(gaps).toEqual(
      expect.arrayContaining([
        {
          part: 'NCBI counts: GSE164073_norm_counts_TPM_GRCh38.p13_NCBI.tsv.gz',
          reason: expect.stringContaining('without its sample names'),
        },
        {
          part: 'NCBI counts: GSE164073_norm_counts_FPKM_GRCh38.p13_NCBI.tsv.gz',
          reason: expect.stringContaining('HTTP status 400'),
        },
      ]),
    );
  });

  it('names a gap for a human study when the list of count files cannot be read', async () => {
    seriesMatrix('9606');
    ncbi.file(COUNTS, [status(400)]);
    expect(await locate()).toEqual({
      matrices: [],
      gaps: [{ part: 'NCBI counts', reason: expect.stringContaining('HTTP status 400') }],
    });
  });

  it('names no such gap for a study of another organism, which never has count files', async () => {
    seriesMatrix('10090');
    ncbi.file(COUNTS, [status(400)]);
    expect(await locate()).toEqual({ matrices: [], gaps: [] });
  });

  it('names the gap when no matrix header says what the organism is', async () => {
    ncbi.missing(SERIES);
    ncbi.file(COUNTS, [status(400)]);
    expect(await locate()).toMatchObject({ matrices: [], gaps: [{ part: 'NCBI counts' }] });
  });

  it('reads rows and sums from a count file by Gene ID', async () => {
    ncbi.file(TPM, gz(tpm));
    const counts: MatrixRef = {
      source: 'ncbi_counts',
      study: 'GSE164073',
      organisms: ['Homo sapiens'],
      valueType: 'tpm',
      url: `https://ftp.ncbi.nlm.nih.gov/geo/${TPM}`,
      // In another order than the file's columns.
      sampleIds: ['GSM4996086', 'GSM4996084', 'GSM4996085'],
    };
    const read = await clock.settle(
      services.matrices.extract(counts, new Set(['7157']), testContext()),
    );
    expect([...read.rows]).toEqual([['7157', [25.43, 27.96, 27.34]]]);
    expect(read.range).toEqual({ min: 0.1454, max: 302.9, missing: 0 });
    expect(read.totals.map((total) => total.toFixed(4))).toEqual([
      '438.8154',
      '438.3354',
      '445.8929',
    ]);
  });
});
