/**
 * @fileoverview Tests for `ncbigeo_list_files`: a study's files, those of its raw archive, and those of one sample, which tool reads each, filters and pages, and what a host that is down leaves unknown.
 * @module tests/tools/definitions/list-files.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listFilesTool } from '@/mcp-server/tools/definitions/list-files.tool.js';
import { serveCounts } from '../../helpers/expression-data.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText, lines } from '../../helpers/fixtures.js';
import { countPath, serveStudy, supplFolder } from '../../helpers/geo-answers.js';
import { matrixFolder, softSamples } from '../../helpers/geo-records.js';
import { ODD_TEXTS, textOf, toHtml } from '../../helpers/markdown.js';
import { type DirectoryEntry, stalled, status, useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';
import { callTool, expectFailure, type ToolCallOptions } from '../../helpers/tool-calls.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();

type Input = Parameters<typeof callTool<typeof listFilesTool>>[1];
const listFiles = (input: Input, options?: ToolCallOptions) =>
  clock.settle(callTool(listFilesTool, input, options));

const FTP = 'https://ftp.ncbi.nlm.nih.gov/geo/';
const SUPPL = supplFolder('GSE900');
const RETRY = 'Repeat the same call in a minute.';

const two = [{ gsm: 'GSM901' }, { gsm: 'GSM902' }];

/** `filelist.txt` of GSE900: the raw archive, then its members with their sizes in bytes. */
const archiveList = (...members: [name: string, bytes: number][]) =>
  lines(
    '#Archive/File\tName\tTime\tSize\tType',
    'Archive\tGSE900_RAW.tar\t06/02/2014 17:34:10\t43008\tTAR',
    ...members.map(([name, bytes]) => `File\t${name}\t06/01/2014 09:00:00\t${bytes}\tX`),
  );

const MEMBERS: [string, number][] = [
  ['GSM901_a.CEL.gz', 20_000],
  ['GSM901_counts.txt.gz', 1_200],
  ['GSM902_counts.txt.gz', 1_300],
  ['GSE900_design.txt.gz', 90],
];

/** GSE900, made up: two samples and a matrix file, with these files of its own, and a raw archive if `members` are given. */
function serveFiles(own: DirectoryEntry[], members?: [string, number][]): void {
  serveStudy(ncbi, { gse: 'GSE900', samples: two });
  ncbi.directory(SUPPL, [
    ...own,
    ...(members
      ? [
          { name: 'GSE900_RAW.tar', size: '42K', date: '2014-06-02' },
          { name: 'filelist.txt', size: '230' },
        ]
      : []),
  ]);
  if (members) ncbi.file(`${SUPPL}filelist.txt`, archiveList(...members));
}

/** Two tables of the study's own, and an archive with three per-sample files and one without a sample. */
function serveMixed(): void {
  serveFiles(
    [
      { name: 'GSE900_counts.csv.gz', size: '846K' },
      { name: 'GSE900_atlas.h5ad', size: '2.2G' },
    ],
    MEMBERS,
  );
}

const namesOf = ({ files }: { files: { name: string }[] }) => files.map(({ name }) => name);

describe('the files of a study', () => {
  it('are its own, its raw archive, its Series Matrix, and the counts NCBI made', async () => {
    serveMixed();
    const counts = 'GSE900_raw_counts_GRCh38.p13_NCBI.tsv.gz';
    serveCounts(ncbi, 'GSE900', ['GSM901'], {});
    const modified = 'Mon, 06 May 2024 18:03:00 GMT';
    ncbi.file(countPath('GSE900'), 'c'.repeat(1_048_577), { modified });
    const { data } = await listFiles({ study: 'GSE900' });
    expect(data).toMatchObject({ total: 6, offset: 0, gaps: [] });
    expect(data).not.toHaveProperty('nextOffset');
    expect(data.files).toEqual([
      {
        name: 'GSE900_counts.csv.gz',
        type: 'CSV',
        level: 'study',
        origin: 'submitter',
        // The folder prints 846K, so the bytes are 846 × 1024 give or take.
        sizeBytes: 866_304,
        sizeIsRounded: true,
        date: '2023-12-04',
        url: `${FTP}series/GSEnnn/GSE900/suppl/GSE900_counts.csv.gz`,
        readable: true,
        readWith: 'ncbigeo_read_file',
      },
      expect.objectContaining({
        name: 'GSE900_atlas.h5ad',
        type: 'H5AD',
        readable: false,
        notReadableBecause: 'container',
      }),
      {
        name: 'GSE900_RAW.tar',
        type: 'TAR',
        level: 'study',
        origin: 'submitter',
        // Exact, from the archive's own list.
        sizeBytes: 43_008,
        date: '2014-06-02',
        url: `${FTP}series/GSEnnn/GSE900/suppl/GSE900_RAW.tar`,
        readable: false,
        notReadableBecause: 'archive',
      },
      {
        name: 'GSE900_design.txt.gz',
        type: 'TXT',
        level: 'study',
        origin: 'submitter',
        sizeBytes: 90,
        date: '2014-06-01',
        inArchive: 'GSE900_RAW.tar',
        readable: false,
        notReadableBecause: 'archive',
      },
      expect.objectContaining({
        name: 'GSE900_series_matrix.txt.gz',
        origin: 'ncbi',
        url: `${FTP}series/GSEnnn/GSE900/matrix/GSE900_series_matrix.txt.gz`,
        readable: true,
        readWith: 'ncbigeo_get_expression',
      }),
      {
        name: counts,
        type: 'TSV',
        level: 'study',
        origin: 'ncbi',
        sizeBytes: 1_048_577,
        date: '2024-05-06',
        url: `${FTP}rnaseq_counts/GSEnnn/${counts}`,
        readable: true,
        readWith: 'ncbigeo_get_expression',
      },
    ]);
  });

  it('are a table in the text, each with its link, its size, and what reads it', async () => {
    serveMixed();
    const { data, text, rows } = await listFiles({ study: 'GSE900' });
    expect(text.startsWith(data.dataNotice)).toBe(true);
    expect(text).toContain('Showing 5 of 5 files, from offset 0.');
    expect(rows('GSE900_counts.csv.gz')).toEqual([
      `| [GSE900_counts.csv.gz](<${FTP}series/GSEnnn/GSE900/suppl/GSE900_counts.csv.gz>) | CSV | study | submitter |  | 866304 (rounded) | 2023-12-04 |  | true | ncbigeo_read_file |`,
    ]);
    // Only the archive holds it, so there is no link to follow.
    expect(rows('GSE900_design.txt.gz')).toEqual([
      '| GSE900_design.txt.gz | TXT | study | submitter |  | 90 | 2014-06-01 | GSE900_RAW.tar | false | archive |',
    ]);
    expect(text).toContain('**Files by type**, over every page');
  });

  it('do not include the list GEO keeps of the archive, which no submitter sent', async () => {
    serveMixed();
    const { data } = await listFiles({ study: 'GSE900', level: 'all' });
    expect(namesOf(data)).not.toContain('filelist.txt');
  });

  it('say how many per-sample files there are, and how many of them can be read', async () => {
    serveMixed();
    const several = await listFiles({ study: 'GSE900' });
    expect(several.data.notice).toBe(
      '3 per-sample files are listed with level: sample. ncbigeo_read_file can read 2 of 3.',
    );
    serveFiles([], [['GSM903_a.CEL.gz', 5]]);
    const one = await listFiles({ study: 'GSE900' });
    // The listing of the first call is kept for an hour.
    expect(one.data.notice).toBe(several.data.notice);
  });

  it('count one per-sample file as one', async () => {
    serveFiles([], [['GSM901_a.CEL.gz', 5]]);
    const { data } = await listFiles({ study: 'GSE900' });
    expect(data.notice).toBe(
      '1 per-sample file is listed with level: sample. ncbigeo_read_file can read 0 of 1.',
    );
  });

  it('are read by a real list and a real folder', async () => {
    serveStudy(ncbi, { gse: 'GSE64469', samples: two });
    const folder = supplFolder('GSE64469');
    ncbi.directory(folder, [{ name: 'GSE64469_RAW.tar', size: '480K' }]);
    ncbi.file(`${folder}filelist.txt`, fixtureText('static/GSE64469-filelist.txt'));
    const { data } = await listFiles({ study: 'GSE64469', level: 'sample' });
    expect(data.files[0]).toEqual({
      name: 'GSM1571887_MGA3_LogRPKM.xls.gz',
      type: 'XLS',
      level: 'sample',
      origin: 'submitter',
      gsm: 'GSM1571887',
      sizeBytes: 217_034,
      date: '2014-12-23',
      url: `${FTP}samples/GSM1571nnn/GSM1571887/suppl/GSM1571887_MGA3_LogRPKM.xls.gz`,
      readable: true,
      readWith: 'ncbigeo_read_file',
    });
  });
});

describe('level', () => {
  it('sample lists the members of the archive that belong to a sample', async () => {
    serveMixed();
    const { data, rows } = await listFiles({ study: 'GSE900', level: 'sample' });
    expect(data.files.map(({ name, gsm }) => [name, gsm])).toEqual([
      ['GSM901_a.CEL.gz', 'GSM901'],
      ['GSM901_counts.txt.gz', 'GSM901'],
      ['GSM902_counts.txt.gz', 'GSM902'],
    ]);
    expect(data.files[0]).toMatchObject({ readable: false, notReadableBecause: 'raw_array' });
    expect(data.files[1]).toMatchObject({
      url: `${FTP}samples/GSMnnn/GSM901/suppl/GSM901_counts.txt.gz`,
      readWith: 'ncbigeo_read_file',
    });
    expect(rows('GSM901_counts.txt.gz')[0]).toContain('| GSM901 | 1200 | 2014-06-01 |');
    expect(data.notice).toBeUndefined();
  });

  it('left blank lists the files of the study itself', async () => {
    serveMixed();
    const blank = await listFiles({ study: 'GSE900', level: '' });
    const omitted = await listFiles({ study: 'GSE900' });
    expect(blank.data).toEqual(omitted.data);
  });

  it('all lists both, each file once', async () => {
    serveMixed();
    const { data } = await listFiles({ study: 'GSE900', level: 'all' });
    expect(namesOf(data).toSorted()).toEqual([
      'GSE900_RAW.tar',
      'GSE900_atlas.h5ad',
      'GSE900_counts.csv.gz',
      'GSE900_design.txt.gz',
      'GSE900_series_matrix.txt.gz',
      'GSM901_a.CEL.gz',
      'GSM901_counts.txt.gz',
      'GSM902_counts.txt.gz',
    ]);
    expect(data.notice).toBeUndefined();
  });

  it('sample says so when a study has files of its own and none per sample', async () => {
    serveFiles([{ name: 'GSE900_counts.csv.gz' }]);
    const { data, text } = await listFiles({ study: 'GSE900', level: 'sample' });
    expect(data).toMatchObject({ files: [], total: 0, totalsByType: [], gaps: [] });
    expect(data.notice).toBe(
      'This study has no per-sample files. Its own are listed with level: study.',
    );
    expect(text).toContain('Showing 0 of 0 files, from offset 0.');
  });
});

describe('a study without supplementary files', () => {
  it('says so, and still lists its Series Matrix', async () => {
    serveStudy(ncbi, { gse: 'GSE900', samples: two });
    const { data } = await listFiles({ study: 'GSE900' });
    expect(namesOf(data)).toEqual(['GSE900_series_matrix.txt.gz']);
    expect(data.notice).toBe('This study has no supplementary files.');
  });

  it('is an empty list when it has no folder at all and GEO has its record', async () => {
    serveStudy(ncbi, { gse: 'GSE900', samples: two });
    ncbi.missing(matrixFolder('GSE900'));
    const { data } = await listFiles({ study: 'GSE900', types: ['CSV'] });
    expect(data).toMatchObject({ files: [], total: 0, totalsByType: [], gaps: [] });
    expect(data.notice).toBe('This study has no supplementary files.');
  });
});

describe('which files can be read', () => {
  it.each([
    ['GSE900_matrix.mtx.gz', '1M', 'container'],
    ['GSE900_seurat.RDS', '1M', 'container'],
    ['GSE900_signal.bigWig', '1M', 'track'],
    ['GSE900_array.idat.gz', '1M', 'raw_array'],
    ['GSE900_code.zip', '1M', 'archive'],
    ['GSE900_README.pdf', '1M', 'document'],
    ['GSE900_plot.png', '1M', 'other'],
    // One call reads 100 MB of text, and 30 MB of a workbook.
    ['GSE900_counts.txt.gz', '101M', 'too_large'],
    ['GSE900_counts.xlsx', '31M', 'too_large'],
  ])('%s of %s is not, because: %s', async (name, size, notReadableBecause) => {
    serveFiles([{ name, size }]);
    const { data, rows } = await listFiles({ study: 'GSE900' });
    expect(data.files[0]).toMatchObject({ name, readable: false, notReadableBecause });
    expect(data.files[0]).not.toHaveProperty('readWith');
    expect(rows(name)[0]).toMatch(new RegExp(`\\| false \\| ${notReadableBecause} \\|$`));
  });

  it.each([
    ['GSE900_counts.txt.gz', '100M'],
    ['GSE900_counts.xlsx', '30M'],
    // Files named .xls are often text, which one call reads more of.
    ['GSE900_counts.xls.gz', '99M'],
    ['GSE900_peaks.narrowPeak.gz', '1M'],
    ['GSE900_table', '0'],
  ])('%s of %s can be', async (name, size) => {
    serveFiles([{ name, size }]);
    const { data } = await listFiles({ study: 'GSE900', name_contains: name });
    expect(data.files).toMatchObject([{ name, readable: true, readWith: 'ncbigeo_read_file' }]);
  });

  it('a Series Matrix over 300 MB is not, and one of 300 MB is', async () => {
    serveFiles([]);
    const large = 'GSE900-GPL1_series_matrix.txt.gz';
    const largest = 'GSE900-GPL2_series_matrix.txt.gz';
    ncbi.directory(matrixFolder('GSE900'), [
      { name: large, size: '301M' },
      { name: largest, size: '300M' },
    ]);
    const { data, rows } = await listFiles({ study: 'GSE900' });
    expect(data.files).toMatchObject([
      { name: large, sizeBytes: 315_621_376, readable: false, notReadableBecause: 'too_large' },
      { name: largest, readable: true, readWith: 'ncbigeo_get_expression' },
    ]);
    expect(data.files[0]).not.toHaveProperty('readWith');
    expect(rows(large)[0]).toMatch(/\| false \| too_large \|$/);
    expect(rows(largest)[0]).toMatch(/\| true \| ncbigeo_get_expression \|$/);
  });
});

describe('filters', () => {
  it.each([[['csv']], [['.CSV']], [['csv.gz']], [[' Csv ', '']]])(
    'types %j keeps the CSV file',
    async (types) => {
      serveMixed();
      const { data } = await listFiles({ study: 'GSE900', types });
      expect(namesOf(data)).toEqual(['GSE900_counts.csv.gz']);
      expect(data.totalsByType).toEqual([{ type: 'CSV', count: 1, totalBytes: 866_304 }]);
    },
  );

  it('types keeps files of any of them, at the level asked for', async () => {
    serveMixed();
    const { data } = await listFiles({ study: 'GSE900', level: 'all', types: ['TXT', 'h5ad'] });
    expect(namesOf(data).toSorted()).toEqual([
      'GSE900_atlas.h5ad',
      'GSE900_design.txt.gz',
      'GSE900_series_matrix.txt.gz',
      'GSM901_counts.txt.gz',
      'GSM902_counts.txt.gz',
    ]);
  });

  it('name_contains finds a name as people type and paste it', async () => {
    const accent = 'Sjögren';
    serveFiles([
      { name: `GSE900_${accent.normalize('NFC')}'s 12-24h.csv` },
      { name: 'GSE900_other.csv' },
    ]);
    for (const name_contains of [
      'SJÖGREN',
      accent.normalize('NFD'),
      'sjögren’s',
      '12–24H',
      `s${String.fromCodePoint(0xa0)}12`,
      ' 12-24h ',
      'sjogren',
      'Sjøgren’s'.replaceAll('ø', 'ô'),
    ]) {
      const { data } = await listFiles({ study: 'GSE900', name_contains });
      expect(namesOf(data), name_contains).toEqual(["GSE900_Sjögren's 12-24h.csv"]);
    }
  });

  it('name_contains finds no file by an invisible character alone', async () => {
    serveMixed();
    const { data } = await listFiles({
      study: 'GSE900',
      name_contains: String.fromCodePoint(0x200b),
    });
    expect(data).toMatchObject({ files: [], total: 0 });
  });

  it('that leave nothing name the types there are at that level', async () => {
    serveMixed();
    const own = await listFiles({ study: 'GSE900', types: ['bam'] });
    expect(own.data).toMatchObject({ files: [], total: 0, totalsByType: [] });
    expect(own.data.notice).toBe(
      '3 per-sample files are listed with level: sample. ncbigeo_read_file can read 2 of 3. No file passes these filters. Without them there are: TXT (2), CSV (1), H5AD (1), TAR (1).',
    );
    const perSample = await listFiles({
      study: 'GSE900',
      level: 'sample',
      name_contains: 'GSM903',
    });
    expect(perSample.data.notice).toBe(
      'No file passes these filters. Without them there are: TXT (2), CEL (1).',
    );
    expect(perSample.text).toContain(perSample.data.notice);
  });

  it('that are blank are not applied, and neither is a blank sample', async () => {
    serveMixed();
    const plain = await listFiles({ study: 'GSE900' });
    for (const types of [[], ['', ' ']]) {
      const blank = await listFiles({ study: 'GSE900', sample: '', types, name_contains: ' ' });
      expect(blank.data).toEqual(plain.data);
      expect(blank.text).toBe(plain.text);
    }
  });
});

describe('pages', () => {
  it('of one file each give every file once, with the totals of all', async () => {
    serveFiles(
      [
        { name: 'GSE900_counts.csv.gz', size: '846' },
        { name: 'GSE900_atlas.h5ad', size: '911' },
      ],
      MEMBERS,
    );
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data, text } = await listFiles({
        study: 'GSE900',
        level: 'all',
        limit: 1,
        offset,
      });
      expect(data.files).toHaveLength(1);
      expect(data.total).toBe(8);
      expect(data.totalsByType[0]).toMatchObject({ type: 'TXT', count: 4 });
      if (data.nextOffset !== undefined) {
        expect(text).toContain(`Next page: offset ${data.nextOffset}.`);
      }
      seen.push(...namesOf(data));
      offset = data.nextOffset;
    }
    const whole = await listFiles({ study: 'GSE900', level: 'all' });
    expect(seen).toEqual(namesOf(whole.data));
    expect(new Set(seen).size).toBe(8);
  });

  it('end on the last file, and one past the end is empty with its total', async () => {
    serveMixed();
    const last = await listFiles({ study: 'GSE900', offset: 4 });
    expect(last.data.files).toHaveLength(1);
    expect(last.data).not.toHaveProperty('nextOffset');
    const past = await listFiles({ study: 'GSE900', offset: 5 });
    expect(past.data).toMatchObject({ files: [], total: 5, offset: 5 });
    expect(past.data).not.toHaveProperty('nextOffset');
    expect(past.text).toContain('Showing 0 of 5 files, from offset 5.');
  });

  it('hold 50 files when limit is not given', async () => {
    serveFiles(Array.from({ length: 51 }, (_, n) => ({ name: `GSE900_${n}.csv` })));
    const { data } = await listFiles({ study: 'GSE900', types: ['CSV'] });
    expect(data.files).toHaveLength(50);
    expect(data).toMatchObject({ total: 51, nextOffset: 50 });
  });

  it('hold at most 3,000, and say so for anything larger', async () => {
    serveFiles(Array.from({ length: 3002 }, (_, n) => ({ name: `GSE900_${n}.csv` })));
    // Not through `callTool`, which would look for each of 30,000 values in the whole text.
    const input = { study: 'GSE900', types: ['CSV'], limit: 10_000 };
    const result = await clock.settle(runToolContract(listFilesTool, input));
    const data = result.structuredContent as Awaited<ReturnType<typeof listFiles>>['data'];
    const [block] = result.content;
    const text = block && 'text' in block ? block.text : '';
    expect(text.match(/^\| \[GSE900_\d+\.csv\]/gm)).toHaveLength(3000);
    expect(data.files).toHaveLength(3000);
    expect(data).toMatchObject({ total: 3002, nextOffset: 3000 });
    expect(data.notice).toBe('limit was 10000 and 3000 was used, the most one call returns.');
  });

  it.each([{ limit: 0 }, { limit: 1.5 }, { offset: -1 }])('refuse %j', async (page) => {
    const { failure } = await listFiles({ study: 'GSE900', ...page });
    expect(failure?.code).toBe(JsonRpcErrorCode.InvalidParams);
  });

  describe('with clamping off', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    it('refuse a limit over the cap, with the cap in the message', async () => {
      vi.stubEnv('NCBIGEO_CLAMP_LIMITS', 'false');
      vi.resetModules();
      const strict = await import('@/mcp-server/tools/definitions/list-files.tool.js');
      const input = { study: 'GSE900', limit: 3001 };
      const { failure } = await callTool(strict.listFilesTool, input);
      expect(failure).toMatchObject({ code: JsonRpcErrorCode.InvalidParams });
      expect(failure?.message).toContain('3000');
      expect(ncbi.requests()).toHaveLength(0);
    });
  });
});

describe('the files of a sample', () => {
  const FOLDER = 'samples/GSMnnn/GSM901/suppl/';

  it('come from its own folder alone', async () => {
    ncbi.directory(FOLDER, [
      { name: 'GSM901_a.CEL.gz', size: '4.2M' },
      { name: 'GSM901_counts.txt.gz', size: '512' },
    ]);
    const { data } = await listFiles({ sample: ' gsm901 ' });
    expect(data).toMatchObject({ total: 2, gaps: [] });
    expect(data.notice).toBeUndefined();
    expect(data.files[1]).toEqual({
      name: 'GSM901_counts.txt.gz',
      type: 'TXT',
      level: 'sample',
      origin: 'submitter',
      gsm: 'GSM901',
      // Under a kilobyte the folder prints every byte.
      sizeBytes: 512,
      date: '2023-12-04',
      url: `${FTP}${FOLDER}GSM901_counts.txt.gz`,
      readable: true,
      readWith: 'ncbigeo_read_file',
    });
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('take filters, whatever level says', async () => {
    ncbi.directory(FOLDER, [
      { name: 'GSM901_a.CEL.gz', size: '900' },
      { name: 'GSM901_counts.txt.gz' },
    ]);
    const { data } = await listFiles({ sample: 'GSM901', level: 'study', types: ['cel'] });
    expect(namesOf(data)).toEqual(['GSM901_a.CEL.gz']);
  });

  it('win over a study given beside it, which the notice says', async () => {
    ncbi.directory(FOLDER, [{ name: 'GSM901_counts.txt.gz' }]);
    const { data } = await listFiles({ study: 'GSE900', sample: 'GSM901' });
    expect(namesOf(data)).toEqual(['GSM901_counts.txt.gz']);
    expect(data.notice).toBe('study was not used: these are the files of GSM901 alone.');
  });

  it('are none when GEO has the sample and no folder for it', async () => {
    ncbi.missing(FOLDER);
    ncbi.viewer({ acc: 'GSM901' }, softSamples('GSE900', [{ gsm: 'GSM901' }]));
    const { data } = await listFiles({ sample: 'GSM901' });
    expect(data).toMatchObject({ files: [], total: 0, gaps: [] });
    expect(data.notice).toBe('This sample has no supplementary files.');
  });
});

describe('a record GEO does not show', () => {
  const page = (name: string, accession: string) =>
    fixtureText(`viewer/${name}.html`).replace(/G(?:SE|SM)\d+(?=")/g, accession);

  it.each([
    {
      name: 'private',
      dated: { releaseDate: '2029-06-17' },
      said: 'is currently private and is scheduled to be released on Jun 17, 2029.',
      hint: 'GEO releases this record on the date in the message.',
    },
    {
      name: 'deleted',
      dated: { deletedOn: '2024-07-22' },
      said: 'was deleted by the GEO staff on Jul 22, 2024.',
      hint: 'Search for a replacement with ncbigeo_search_studies',
    },
    {
      name: 'not-found',
      dated: {},
      said: 'Could not find a public or private accession',
      hint: 'Check the digits, or find the study with ncbigeo_search_studies.',
    },
  ])('is a failure that says it is $name, for a study and for a sample', async (state) => {
    for (const folder of [
      SUPPL,
      `${SUPPL}filelist.txt`,
      matrixFolder('GSE900'),
      countPath('GSE900'),
      'samples/GSMnnn/GSM901/suppl/',
    ]) {
      ncbi.missing(folder);
    }
    ncbi.viewer({ acc: 'GSE900' }, page(state.name, 'GSE900'));
    ncbi.viewer({ acc: 'GSM901' }, page(state.name, 'GSM901'));
    for (const input of [{ study: 'GSE900' }, { sample: 'GSM901' }]) {
      const answer = await listFiles(input);
      const reason = `accession_${state.name.replace('-', '_')}`;
      expectFailure(answer, JsonRpcErrorCode.NotFound, reason, state.hint);
      expect(answer.failure?.data).toMatchObject(state.dated);
      expect(answer.failure?.message).toContain(state.said);
    }
  });
});

describe('input that names no record', () => {
  it.each([{}, { study: '', sample: ' ' }])('%j asks for a study or a sample', async (input) => {
    const answer = await listFiles(input);
    const hint = 'Pass study with a GSE accession, or sample with a GSM accession.';
    expectFailure(answer, JsonRpcErrorCode.ValidationError, 'no_target', hint);
    expect(ncbi.requests()).toHaveLength(0);
  });

  it.each([
    [{ study: 'GSM901' }, '"GSM901" is not a GSE accession.'],
    [{ study: 'GSE900', sample: 'GSE900' }, '"GSE900" is not a GSM accession.'],
    [{ study: 'lung cancer' }, '"lung cancer" is not a GSE accession.'],
  ])('%j is refused before NCBI is asked', async (input, message) => {
    const answer = await listFiles(input);
    const hint = 'Pass a GSE accession as study, or a GSM accession as sample.';
    expectFailure(answer, JsonRpcErrorCode.ValidationError, 'invalid_accession', hint);
    expect(answer.failure?.message).toBe(message);
    expect(ncbi.requests()).toHaveLength(0);
  });
});

describe('file names', () => {
  it('stay data in the text, one row each, and are returned as written', async () => {
    // The archive's list has one line for each name and tabs between its columns.
    const texts = ODD_TEXTS.filter((text) => !/[\r\n\t]/.test(text));
    // With a space, since the parser here shows an address after an underscore twice.
    const linked = texts.map((text) => `GSM901 ${text}.csv`);
    const unlinked = texts.map((text) => `GSE900 ${text}.csv`);
    const odd = [...linked, ...unlinked];
    serveFiles(
      [],
      odd.map((name) => [name, 10]),
    );
    const { data, text } = await listFiles({
      study: 'GSE900',
      level: 'all',
      types: ['CSV'],
      limit: 3000,
    });
    expect(namesOf(data)).toEqual(odd);
    const [html = ''] = toHtml([text]);
    const cells = textOf(html, 'td');
    // Ten columns: eight about the file, two about reading it.
    expect(cells.filter((_, n) => n % 10 === 0).slice(0, odd.length)).toEqual(odd);
    // A link leads to the sample's folder, or is an address in a name that a client links as it stands.
    const links = Array.from(html.matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g));
    const toGeo = links.filter(([, href]) =>
      href?.startsWith(`${FTP}samples/GSMnnn/GSM901/suppl/GSM901%20`),
    );
    expect(toGeo).toHaveLength(linked.length);
    for (const [, href, label] of links.filter((link) => !toGeo.includes(link))) {
      expect([label, `mailto:${label}`]).toContain(href);
    }
  });
});

describe('a host that does not answer', () => {
  const PARTS: [part: string, path: string][] = [
    ['supplementary files', SUPPL],
    ['files in the raw archive', `${SUPPL}filelist.txt`],
    ['Series Matrix files', matrixFolder('GSE900')],
    ["NCBI's count files", countPath('GSE900')],
  ];

  it.each(PARTS)('leaves %s out, says so, and lists the rest', async (part, path) => {
    serveMixed();
    ncbi.file(path, status(503));
    const { data, text } = await listFiles({ study: 'GSE900', level: 'all' });
    expect(data.gaps).toEqual([{ part, reason: expect.stringContaining('HTTP status 503') }]);
    expect(data.total).toBeGreaterThan(0);
    expect(text).toContain(`**Missing from this answer**\n\n- ${part}:`);
    expect(data.notice).toBeUndefined();
  });

  it.each([
    ['study', 'supplementary files', SUPPL],
    ['sample', 'files in the raw archive', `${SUPPL}filelist.txt`],
  ] as const)('never says that a study has no files at level %s', async (level, part, path) => {
    serveStudy(ncbi, { gse: 'GSE900', samples: two });
    ncbi.file(path, status(503));
    const { data } = await listFiles({ study: 'GSE900', level });
    expect(data.gaps).toMatchObject([{ part }]);
    expect(data.notice).toBeUndefined();
  });

  it('is a failure when nothing else was found either', async () => {
    for (const [, path] of PARTS) ncbi.missing(path);
    ncbi.file(SUPPL, status(503));
    const answer = await listFiles({ study: 'GSE900' });
    expectFailure(answer, JsonRpcErrorCode.ServiceUnavailable, 'upstream_unavailable', RETRY);
    ncbi.file('samples/GSMnnn/GSM901/suppl/', status(503));
    const sample = await listFiles({ sample: 'GSM901' });
    expectFailure(sample, JsonRpcErrorCode.ServiceUnavailable, 'upstream_unavailable', RETRY);
  });

  it('is a failure too when it is the viewer, and the study has no folder', async () => {
    for (const [, path] of PARTS) ncbi.missing(path);
    ncbi.missing(SUPPL.replace('suppl/', ''));
    ncbi.viewer({ acc: 'GSE900' }, status(503));
    const answer = await listFiles({ study: 'GSE900' });
    expectFailure(answer, JsonRpcErrorCode.ServiceUnavailable, 'upstream_unavailable', RETRY);
  });

  it('passes on how long to wait when NCBI limits requests', async () => {
    for (const [, path] of PARTS) ncbi.file(path, status(429, { 'retry-after': '45' }));
    const answer = await listFiles({ study: 'GSE900' });
    expectFailure(answer, JsonRpcErrorCode.RateLimited, 'rate_limited', 'seconds in retryAfter');
    expect(answer.failure?.data.retryAfter).toBe(45);
    expect(answer.text).toContain('45');
  });

  it('is left behind in time for the rest of the answer when it stalls', async () => {
    serveMixed();
    ncbi.file(countPath('GSE900'), stalled);
    const answer = callTool(listFilesTool, { study: 'GSE900' });
    await clock.advance(46_000);
    const { data } = await clock.settle(answer);
    expect(data.total).toBe(5);
    expect(data.gaps).toEqual([
      { part: "NCBI's count files", reason: expect.stringContaining('ran out of time') },
    ]);
  });

  it('ends a call after 50 seconds when there is nothing else to list', async () => {
    ncbi.file('samples/GSMnnn/GSM901/suppl/', stalled);
    const answer = callTool(listFilesTool, { sample: 'GSM901' });
    await clock.advance(50_000);
    expectFailure(
      await clock.settle(answer),
      JsonRpcErrorCode.Timeout,
      'call_timed_out',
      'Repeat the same call in a minute.',
    );
  });

  it('is not waited for once the caller cancels, and gives no answer with gaps', async () => {
    serveMixed();
    ncbi.file(SUPPL, stalled);
    const caller = new AbortController();
    const answer = callTool(listFilesTool, { study: 'GSE900' }, { signal: caller.signal });
    await clock.advance(3_000);
    const sent = ncbi.requests().length;
    caller.abort(new Error('The user stopped it.'));
    const { failure } = await clock.settle(answer);
    expect(failure).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    await clock.advance(10_000);
    expect(ncbi.requests()).toHaveLength(sent);
  });
});
