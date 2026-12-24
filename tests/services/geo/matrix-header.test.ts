/**
 * @fileoverview Tests for reading a Series Matrix file up to its table.
 * @module tests/services/geo/matrix-header.test
 */

import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { listMatrixFiles, readMatrixFile } from '@/services/geo/matrix-header.js';
import { removeEmails } from '@/services/ncbi/email-addresses.js';
import { outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText, gz } from '../../helpers/fixtures.js';
import { matrixFolder, seriesMatrix } from '../../helpers/geo-records.js';
import { useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';

// The function itself, with its calls counted.
vi.mock(import('@/services/ncbi/email-addresses.js'), async (load) => {
  const { removeEmails, ...others } = await load();
  return { ...others, removeEmails: vi.fn(removeEmails) };
});

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();

const NAME = 'GSE9_series_matrix.txt.gz';
const PATH = `${matrixFolder('GSE9')}${NAME}`;
const read = () => clock.settle(readMatrixFile('GSE9', NAME, testContext()));
const failure = () => clock.settle(outcome(readMatrixFile('GSE9', NAME, testContext())));

const TWO = [
  { gsm: 'GSM1', characteristics: ['sex: F'] },
  { gsm: 'GSM2', characteristics: ['sex: M'] },
];

describe('listMatrixFiles', () => {
  it('names the matrix files, one or several to a platform, and nothing else', async () => {
    ncbi.directory(matrixFolder('GSE9'), [
      { name: 'GSE9-GPL1_series_matrix.txt.gz' },
      { name: 'GSE9-GPL2_series_matrix-1.txt.gz' },
      { name: 'GSE9-GPL2_series_matrix-2.txt.gz' },
      { name: 'GSE9_series_matrix.txt.gz.md5' },
      { name: 'README.txt' },
    ]);
    expect(await clock.settle(listMatrixFiles('GSE9', testContext()))).toEqual([
      'GSE9-GPL1_series_matrix.txt.gz',
      'GSE9-GPL2_series_matrix-1.txt.gz',
      'GSE9-GPL2_series_matrix-2.txt.gz',
    ]);
  });

  it('is undefined for a study without the folder', async () => {
    ncbi.missing(matrixFolder('GSE9'));
    expect(await clock.settle(listMatrixFiles('GSE9', testContext()))).toBeUndefined();
  });
});

describe('readMatrixFile', () => {
  it('reads the header of an array study', async () => {
    const name = 'GSE1297_series_matrix.txt.gz';
    const bytes = gz(fixtureText('matrix/GSE1297_series_matrix.txt'));
    ncbi.file(`series/GSE1nnn/GSE1297/matrix/${name}`, bytes, { chunkBytes: 100 });
    const file = await clock.settle(readMatrixFile('GSE1297', name, testContext()));
    expect(file.header).toEqual({
      study: 'GSE1297',
      url: `https://ftp.ncbi.nlm.nih.gov/geo/series/GSE1nnn/GSE1297/matrix/${name}`,
      compressedBytes: bytes.byteLength,
      fileDate: '2026-10-03',
      platform: 'GPL96',
      firstRowIds: ['1007_s_at', '1053_at', '117_at'],
      rowCount: 22283,
      sampleIds: ['GSM21203', 'GSM21204', 'GSM21205'],
      sampleOrganisms: ['Homo sapiens'],
      superSeriesOf: [],
      studyTaxIds: [9606],
    });
    expect(file.samples[1]).toMatchObject({
      gsm: 'GSM21204',
      title: 'Incipient 715',
      studies: ['GSE1297'],
      channels: [{ channel: 1, source: 'hippocampal CA1 tissue', organism: 'Homo sapiens' }],
      identifiers: { relations: ['Affiliated with: GSM697316'] },
    });
    expect(file.samples[1]?.characteristics.map(({ text }) => text)).toEqual([
      'ref #: 715',
      'group: Incipient',
      'nft: 65.8',
      'braak: 5',
      'age: 101',
      'mmse: 25',
      'Sex: F',
      'pmi: 1.35',
    ]);
  });

  it('reads the header of a sequencing study, whose table is empty', async () => {
    const name = 'GSE272731_series_matrix.txt.gz';
    const folder = matrixFolder('GSE272731');
    ncbi.file(`${folder}${name}`, gz(fixtureText('matrix/GSE272731_series_matrix.txt')));
    const file = await clock.settle(readMatrixFile('GSE272731', name, testContext()));
    expect(file.header).toMatchObject({ platform: 'GPL30838', rowCount: 0, studyTaxIds: [8296] });
    const [first] = file.samples;
    expect(first?.identifiers).toMatchObject({ srx: 'SRX25403916', biosample: 'SAMN42720882' });
    expect(first?.files).toEqual([]);
    // Quotes inside a cell are doubled in the file.
    expect(first?.processing[2]).toBe(
      'Counts matrices were generated and summarized to gene level using Trinity v2.8.5 script "abundance_estimates_to_matrix.pl"',
    );
  });

  it('keeps the contact lines out of everything it returns', async () => {
    ncbi.file(PATH, gz(seriesMatrix('GSE9', TWO)));
    const { header, samples, series } = await read();
    const everything = JSON.stringify([header, samples, [...series]]);
    expect(everything).toContain('sex: F');
    expect(everything).not.toMatch(/example\.org|555-0100|Example Street|Exampleton|Ada/);
  });

  it('replaces addresses typed into prose', async () => {
    const samples = [{ gsm: 'GSM1', description: 'mail ada@example.org', processing: ['a@b.org'] }];
    ncbi.file(PATH, gz(seriesMatrix('GSE9', samples)));
    const [sample] = (await read()).samples;
    expect(sample?.description).toEqual(['mail [email removed]']);
    expect(sample?.processing).toEqual(['[email removed]']);
  });

  it('looks for addresses once in a text that all samples share', async () => {
    const samples = Array.from({ length: 200 }, (_, n) => ({
      gsm: `GSM${n + 1}`,
      description: 'mail ada@example.org',
      processing: ['counted by a@b.org', `file ${n}`],
    }));
    ncbi.file(PATH, gz(seriesMatrix('GSE9', samples)));
    vi.mocked(removeEmails).mockClear();
    const { samples: found } = await read();
    expect(vi.mocked(removeEmails).mock.calls.length).toBeLessThanOrEqual(5);
    expect(found).toHaveLength(200);
    for (const [n, { description, processing }] of found.entries()) {
      expect(description).toEqual(['mail [email removed]']);
      expect(processing).toEqual(['counted by [email removed]', `file ${n}`]);
    }
  });

  it('reads cells that hold tabs, quotes, and quotes at both ends', async () => {
    const values = ['a\tb', '"quoted"', 'say ""hi""', '', '"', 'last\t"'];
    const samples = values.map((value, index) => ({
      gsm: `GSM${index + 1}`,
      characteristics: [`note: ${value}`, 'n: 1'],
    }));
    ncbi.file(PATH, gz(seriesMatrix('GSE9', samples)));
    const read = await clock.settle(readMatrixFile('GSE9', NAME, testContext()));
    expect(read.samples.map(({ characteristics }) => characteristics[0]?.text)).toEqual(
      values.map((value) => `note: ${value}`),
    );
  });

  it('keeps every value on its own sample when some samples have fewer lines', async () => {
    const samples = [
      { gsm: 'GSM1', characteristics: ['sex: F'] },
      { gsm: 'GSM2', characteristics: ['sex: M', 'age: 5', 'dose: 1'] },
      { gsm: 'GSM3' },
    ];
    ncbi.file(PATH, gz(seriesMatrix('GSE9', samples)));
    const { samples: records } = await read();
    expect(records.map(({ characteristics }) => characteristics.map(({ text }) => text))).toEqual([
      ['sex: F'],
      ['sex: M', 'age: 5', 'dose: 1'],
      [],
    ]);
  });

  it('knows the samples of the whole study beside those of the file', async () => {
    const listed = ['GSM1', 'GSM2', 'GSM3'];
    ncbi.file(PATH, gz(seriesMatrix('GSE9', TWO, { listed })));
    const { header, studySampleIds } = await read();
    expect(header.sampleIds).toEqual(['GSM1', 'GSM2']);
    expect(studySampleIds).toEqual(listed);
  });

  it('takes the largest row count, since the table has a row for every ID of any sample', async () => {
    const text = seriesMatrix('GSE9', TWO).replace(
      '!Sample_data_row_count\t"3"\t"3"',
      '!Sample_data_row_count\t"3"\t"9"',
    );
    ncbi.file(PATH, gz(text));
    expect((await read()).header.rowCount).toBe(9);
  });

  // As in GSE11892, whose samples count tables of their own.
  it('has no rows when every line of the table is blank', async () => {
    const blank = Array.from({ length: 50_000 }, () => '""\t\t').join('\n');
    ncbi.file(PATH, gz(seriesMatrix('GSE9', TWO).replace('"p1"\t1', blank)));
    const { header, samples } = await read();
    expect(header.rowCount).toBe(0);
    expect(header).not.toHaveProperty('firstRowIds');
    expect(samples).toHaveLength(2);
  });

  it('has rows when any come after blank ones', async () => {
    const blank = Array.from({ length: 5_000 }, () => '""\t\t').join('\n');
    ncbi.file(PATH, gz(seriesMatrix('GSE9', TWO).replace('"p1"\t1', `${blank}\n"p1"\t1`)));
    expect((await read()).header.rowCount).toBe(3);
  });

  it('reads the parts of a SuperSeries', async () => {
    const lines = ['!Series_relation\t"SuperSeries of: GSE7"\t"SuperSeries of: GSE8"'];
    ncbi.file(PATH, gz(seriesMatrix('GSE9', TWO, { lines })));
    expect((await read()).header.superSeriesOf).toEqual(['GSE7', 'GSE8']);
  });

  it('names the rows the table starts with, and does not look past blank lines after them', async () => {
    const header = async (...rows: string[]) => {
      const table = ['"ID_REF"\t"x"', ...rows].join('\n');
      ncbi.file(PATH, gz(seriesMatrix('GSE9', TWO).replace('"ID_REF"\t"x"', table)));
      return (await read()).header;
    };
    const blank = Array.from({ length: 50 }, () => '\t');
    const rows = ['"a ""b"""\t1', 'c\t2', 'd\t3', 'e\t4'];
    expect((await header(...blank, ...rows)).firstRowIds).toEqual(['a "b"', 'c', 'd']);
    expect((await header('a\t1', ...blank, 'z\t2')).firstRowIds).toEqual(['a']);
  });

  it('ends the download at the first rows of the table', async () => {
    const table = Array.from({ length: 40_000 }, (_, index) =>
      createHash('sha256').update(`${index}`).digest('hex'),
    ).join('\n');
    const bytes = gz(seriesMatrix('GSE9', TWO).replace('"ID_REF"\t"x"', table));
    let sent = 0;
    ncbi.file(PATH, [
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              if (sent >= bytes.byteLength) return controller.close();
              controller.enqueue(new Uint8Array(bytes.subarray(sent, sent + 10_000)));
              sent += 10_000;
            },
          }),
        ),
    ]);
    expect((await read()).samples).toHaveLength(2);
    expect(bytes.byteLength).toBeGreaterThan(1_000_000);
    expect(sent).toBeLessThan(500_000);
  });

  it('reads a file again when it ends before its table, and then fails', async () => {
    const whole = seriesMatrix('GSE9', TWO);
    const short = gz(seriesMatrix('GSE9', TWO, { table: false }));
    ncbi.file(PATH, [short, gz(whole)]);
    expect((await read()).samples).toHaveLength(2);
    ncbi.file(PATH, short);
    expect(await failure()).toMatchObject({
      message: "NCBI's file server stopped sending before its answer was complete.",
    });
    expect(ncbi.requests()).toHaveLength(5);
  });

  it.each([
    ['another length', '!Sample_label_ch1\t"Cy3"'],
    ['another kind', 'ID_REF\tGSM1\tGSM2'],
    ['an open quote', '!Sample_label_ch1\t"Cy3"\t"Cy3'],
  ])('fails on a line of %s, which could put values on the wrong samples', async (_case, line) => {
    ncbi.file(PATH, gz(seriesMatrix('GSE9', TWO, { lines: [line] })));
    expect(await failure()).toMatchObject({
      message: "NCBI's file server sent an answer this server does not recognize.",
      data: { reason: 'upstream_unavailable' },
    });
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('fails on a file without samples', async () => {
    ncbi.file(PATH, gz('!Series_title\t"x"\n!series_matrix_table_begin\n'));
    expect(await failure()).toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });

  it('fails when a file is gone that was listed a moment ago', async () => {
    ncbi.missing(PATH);
    expect(await failure()).toMatchObject({
      message: "NCBI's file server no longer has a file it listed.",
      data: { reason: 'upstream_unavailable' },
    });
  });
});
