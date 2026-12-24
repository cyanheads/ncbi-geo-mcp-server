/**
 * @fileoverview Tests for reading the value tables of a Series Matrix and of an NCBI count file, line by line.
 * @module tests/services/matrix/matrix-reader.test
 */

import { describe, expect, it } from 'vitest';
import { countFileSamples, type MatrixRow, matrixRows } from '@/services/matrix/matrix-reader.js';
import type { MatrixRef } from '@/services/ncbi/types.js';
import { outcome, take } from '../../helpers/context.js';
import { fixtureText } from '../../helpers/fixtures.js';

async function* each(lines: readonly string[]): AsyncGenerator<string> {
  yield* lines;
}

const read = (
  source: MatrixRef['source'],
  sampleIds: string[],
  lines: readonly string[],
): Promise<MatrixRow[]> => take(matrixRows(each(lines), { source, sampleIds }));

/** The rows of a Series Matrix table with the samples GSM1 and GSM2. */
const table = (...rows: string[]) =>
  read(
    'series_matrix',
    ['GSM1', 'GSM2'],
    [
      '!Series_title\t"A study"',
      '!series_matrix_table_begin',
      '"ID_REF"\t"GSM1"\t"GSM2"',
      ...rows,
      '!series_matrix_table_end',
    ],
  );

/** What the reader makes of one cell. */
const cell = async (text: string) => (await table(`"p1"\t${text}\t1`))[0]?.values[0];

describe('countFileSamples', () => {
  it('gives the samples of a count file, in the order of its columns', () => {
    const [header = ''] = fixtureText('matrix/GSE164073_norm_counts_TPM.tsv').split('\n');
    expect(countFileSamples(header)).toEqual(['GSM4996084', 'GSM4996085', 'GSM4996086']);
    expect(countFileSamples('"GeneID"\t"GSM2"\t"GSM1"')).toEqual(['GSM2', 'GSM1']);
  });

  it.each([
    ['a file without samples', 'GeneID'],
    ['a file with another first column', 'Symbol\tGSM1'],
    ['columns named by title', 'GeneID\tcontrol 1\tcontrol 2'],
    ['one column that is no sample', 'GeneID\tGSM1\tLength'],
    ['a page of HTML', '<!DOCTYPE html>'],
    ['an empty line', ''],
  ])('does not take %s for a count file', (_what, line) => {
    expect(countFileSamples(line)).toBeUndefined();
  });
});

describe('matrixRows', () => {
  it('reads the rows between the markers of a Series Matrix', async () => {
    const lines = fixtureText('matrix/GSE1297_series_matrix.txt').split('\n');
    const rows = await read('series_matrix', ['GSM21203', 'GSM21204', 'GSM21205'], lines);
    expect(rows).toEqual([
      { featureId: '1007_s_at', values: [6141.2, 4897, 6608] },
      { featureId: '1053_at', values: [105.5, 15.6, 19.5] },
      { featureId: '117_at', values: [92, 114.2, 363.4] },
      { featureId: '121_at', values: [1105.5, 1475.3, 2273.9] },
      { featureId: '201746_at', values: [343.9, 231.5, 317.4] },
      { featureId: '211300_s_at', values: [22.7, 15, 181.1] },
      { featureId: 'AFFX-TrpnX-5_at', values: [23.5, 4.9, 101.1] },
    ]);
  });

  it('reads every line after the first of a count file', async () => {
    const lines = fixtureText('matrix/GSE164073_norm_counts_TPM.tsv').split('\n');
    const rows = await read('ncbi_counts', ['GSM4996084', 'GSM4996085', 'GSM4996086'], lines);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toEqual({ featureId: '100287102', values: [0.1454, 0.3229, 0.2454] });
    expect(rows[4]).toEqual({ featureId: '7157', values: [27.96, 27.34, 25.43] });
  });

  it('puts each value on its own sample when the table has another column order', async () => {
    const lines = ['GeneID\tGSM3\tGSM1\tGSM2', '7157\t30\t10\t20', '1017\t33\t11\tNA'];
    expect(await read('ncbi_counts', ['GSM1', 'GSM2', 'GSM3'], lines)).toEqual([
      { featureId: '7157', values: [10, 20, 30] },
      { featureId: '1017', values: [11, null, 33] },
    ]);
  });

  it('takes the quotes off IDs and values, and keeps those inside an ID', async () => {
    expect(await table('"p1"\t"1.5"\t"-2"', 'p2\t3\t4', '"5""-end"\t5\t6')).toEqual([
      { featureId: 'p1', values: [1.5, -2] },
      { featureId: 'p2', values: [3, 4] },
      { featureId: '5"-end', values: [5, 6] },
    ]);
  });

  it.each([
    ['0', 0],
    ['7', 7],
    ['007', 7],
    ['0.1454', 0.1454],
    ['.5', 0.5],
    ['5.', 5],
    ['+3.25', 3.25],
    ['-3.25', -3.25],
    ['-.5', -0.5],
    ['1.5e3', 1500],
    ['-2.5E-07', -2.5e-7],
    ['999999999999999', 999999999999999],
    ['1234.56789012345', 1234.56789012345],
    ['0.123456789012345678', 0.12345678901234568],
    ['12345678901234567890', 12345678901234567000],
    [' 8.25 ', 8.25],
  ])('reads %j as a number', async (text, value) => {
    expect(await cell(text)).toBe(value);
  });

  it.each([
    '',
    '""',
    'NA',
    'NaN',
    'nan',
    'N/A',
    'null',
    'NULL',
    '-',
    '--',
    '.',
    ' ',
    '"NA"',
    'Inf',
    '-Inf',
    'Infinity',
    '1e999',
  ])('reads %j as missing, not as zero', async (text) => {
    expect(await cell(text)).toBeNull();
  });

  it('keeps a missing last value of a row', async () => {
    expect(await table('"p1"\t1\t')).toEqual([{ featureId: 'p1', values: [1, null] }]);
  });

  it.each(['Absent', '1,5', '1.2.3', '0x1F', '12abc', '1 2', '+', '"'])(
    'fails on the value %j, naming its sample and row',
    async (text) => {
      const failure = await outcome(table('"p0"\t1\t2', `"p1"\t1\t${text}`));
      expect(failure).toMatchObject({
        data: { reason: 'matrix_not_numeric' },
        message: expect.stringMatching(/GSM2 in table row 2\.$/),
      });
      // NCBI writes the count files itself, so text in one is damage.
      const counts = read('ncbi_counts', ['GSM1'], ['GeneID\tGSM1', `1\t${text}`]);
      expect(await outcome(counts)).toMatchObject({
        data: { reason: 'upstream_unavailable', host: 'ftp.ncbi.nlm.nih.gov' },
        message: expect.stringMatching(/GSM1 in table row 1 /),
      });
    },
  );

  it('passes over blank rows, and counts them in the number of a later one', async () => {
    expect(await table('\t\t', '""\t""\t""', '"p1"\t1\t2', '\t')).toEqual([
      { featureId: 'p1', values: [1, 2] },
    ]);
    // A row without an ID is kept when it has a value, and one with an ID when it has none.
    expect(await table('\t3\t', '"p2"\t\t')).toEqual([
      { featureId: '', values: [3, null] },
      { featureId: 'p2', values: [null, null] },
    ]);
    expect(await outcome(table('\t\t', '"p1"\t1\tAA'))).toMatchObject({
      message: expect.stringMatching(/in table row 2\.$/),
    });
  });

  it.each([
    ['a value too few', '"p1"\t1'],
    ['a value too many', '"p1"\t1\t2\t3'],
    ['an empty cell too many', '"p1"\t1\t2\t'],
    ['no values at all', '"p1"'],
  ])('fails on a row with %s, so no value moves to another sample', async (_what, row) => {
    expect(await outcome(table(row))).toMatchObject({
      data: { reason: 'upstream_unavailable' },
      message: expect.stringMatching(/table row 1 .* 2 samples/),
    });
  });

  it.each([
    ['lacks a sample', '"ID_REF"\t"GSM1"'],
    ['names a sample twice', '"ID_REF"\t"GSM1"\t"GSM1"'],
    ['has a sample the header does not list', '"ID_REF"\t"GSM1"\t"GSM3"'],
    ['has a sample too many', '"ID_REF"\t"GSM1"\t"GSM2"\t"GSM3"'],
  ])('fails when the table %s', async (_what, header) => {
    const lines = ['!series_matrix_table_begin', header, '!series_matrix_table_end'];
    expect(await outcome(read('series_matrix', ['GSM1', 'GSM2'], lines))).toMatchObject({
      data: { reason: 'upstream_unavailable' },
      message: expect.stringContaining('does not hold the samples of its header'),
    });
  });

  it('fails when the table has a second column for a sample', async () => {
    const lines = ['GeneID\tGSM1\tGSM2\tGSM2', '7157\t1\t2\t3'];
    expect(await outcome(read('ncbi_counts', ['GSM1', 'GSM2'], lines))).toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });

  it.each([
    ['before its table', ['!Series_title\t"A study"']],
    ['before the line of samples', ['!series_matrix_table_begin']],
    ['after a row', ['!series_matrix_table_begin', '"ID_REF"\t"GSM1"\t"GSM2"', '"p1"\t1\t2']],
  ])('reports a Series Matrix that ends %s as incomplete', async (_what, lines) => {
    expect(await outcome(read('series_matrix', ['GSM1', 'GSM2'], lines))).toMatchObject({
      data: { reason: 'upstream_unavailable', incomplete: true },
    });
  });

  it('gives no rows for an empty table', async () => {
    expect(await table()).toEqual([]);
    expect(await read('ncbi_counts', ['GSM1'], ['GeneID\tGSM1'])).toEqual([]);
  });

  it('reports an empty count file as incomplete', async () => {
    expect(await outcome(read('ncbi_counts', ['GSM1'], []))).toMatchObject({
      data: { reason: 'upstream_unavailable', incomplete: true },
    });
  });

  it('skips blank lines, and reads on past the end marker without taking rows from there', async () => {
    let isReadToTheEnd = false;
    async function* lines() {
      yield* ['!series_matrix_table_begin', '"ID_REF"\t"GSM1"', '', '"p1"\t1', ''];
      yield* ['!series_matrix_table_end', '"p2"\t2'];
      isReadToTheEnd = true;
    }
    const rows = await take(matrixRows(lines(), { source: 'series_matrix', sampleIds: ['GSM1'] }));
    expect(rows).toEqual([{ featureId: 'p1', values: [1] }]);
    expect(isReadToTheEnd).toBe(true);
  });
});
