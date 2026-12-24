/**
 * @fileoverview Tests for several files as one table: which stack, and what their columns are called.
 * @module tests/services/files/stack.test
 */

import { describe, expect, it } from 'vitest';
import { sharedColumns, stackTables } from '@/services/files/stack.js';
import type { OpenTable, TableColumn } from '@/services/ncbi/types.js';
import { columnOf, geneColumn, tableOf } from '../../helpers/open-tables.js';

/** The file of one sample, with columns of numbers after its gene column. */
const sampleTable = (gsm: string, ...columns: (string | TableColumn)[]): OpenTable =>
  tableOf(
    [geneColumn(), ...columns.map((each) => (typeof each === 'string' ? columnOf(each) : each))],
    {
      file: { name: `${gsm}.txt.gz`, type: 'TXT', level: 'sample', origin: 'submitter', gsm },
    },
  );

const names = (tables: readonly OpenTable[]) => tables.map(({ file }) => file.gsm);

describe('files that stack', () => {
  it('have the same columns', () => {
    const tables = [sampleTable('GSM1', 'count', 'tpm'), sampleTable('GSM2', 'count', 'tpm')];
    const { stacked, differ } = stackTables(tables);
    expect(names(stacked)).toEqual(['GSM1', 'GSM2']);
    expect(differ).toEqual([]);
  });

  // GSE260865: each file is headed by its own sample, CA01, CA02, and so on.
  it('differ in the one column each heads with its own sample', () => {
    const tables = [
      sampleTable('GSM1', 'CA01'),
      sampleTable('GSM2', 'CA02'),
      sampleTable('GSM3', 'CA03'),
    ];
    expect(names(stackTables(tables).stacked)).toEqual(['GSM1', 'GSM2', 'GSM3']);
  });

  it('are the largest group of one width; the others are named', () => {
    const tables = [
      sampleTable('GSM1', 'count', 'tpm'),
      sampleTable('GSM2', 'count'),
      sampleTable('GSM3', 'count'),
    ];
    const { stacked, differ } = stackTables(tables);
    expect(names(stacked)).toEqual(['GSM2', 'GSM3']);
    expect(names(differ)).toEqual(['GSM1']);
  });

  it('are those with the first file’s width when no width is more common', () => {
    const { stacked, differ } = stackTables([
      sampleTable('GSM1', 'count', 'tpm'),
      sampleTable('GSM2', 'count'),
    ]);
    expect(names(stacked)).toEqual(['GSM1']);
    expect(names(differ)).toEqual(['GSM2']);
  });

  it('leave out a file with another name where at least half agree', () => {
    const { stacked, differ } = stackTables([
      sampleTable('GSM1', 'count'),
      sampleTable('GSM2', 'fpkm'),
      sampleTable('GSM3', 'count'),
      sampleTable('GSM4', 'length'),
    ]);
    expect(names(stacked)).toEqual(['GSM1', 'GSM3']);
    expect(names(differ)).toEqual(['GSM2', 'GSM4']);
  });

  it('keep a file whose own name two others happen to share, when that is less than half', () => {
    const headers = ['a', 'a', 'b', 'c', 'd'];
    const tables = headers.map((header, index) => sampleTable(`GSM${index + 1}`, header));
    expect(stackTables(tables).stacked).toHaveLength(5);
  });

  it('are one file, or none', () => {
    const only = sampleTable('GSM1', 'count');
    expect(stackTables([only])).toEqual({ stacked: [only], differ: [] });
    expect(stackTables([])).toEqual({ stacked: [], differ: [] });
  });
});

describe('the columns of stacked files', () => {
  it('keep a name they share, and call the one that differs value', () => {
    expect(sharedColumns([sampleTable('GSM1', 'CA01'), sampleTable('GSM2', 'CA02')])).toEqual([
      { name: 'Gene', header: 'Gene', position: 0, role: 'identifier', type: 'text' },
      { name: 'value', position: 1, role: 'number', type: 'number' },
    ]);
  });

  it('number the values when several differ', () => {
    const columns = sharedColumns([
      sampleTable('GSM1', 'A_count', 'length', 'A_tpm'),
      sampleTable('GSM2', 'B_count', 'length', 'B_tpm'),
    ]);
    expect(columns.map(({ name, position }) => [name, position])).toEqual([
      ['Gene', 0],
      ['value_1', 1],
      ['length', 2],
      ['value_2', 3],
    ]);
  });

  it('pass over a name the files share, in any case', () => {
    const one = sharedColumns([
      sampleTable('GSM1', 'Value', 'S1'),
      sampleTable('GSM2', 'Value', 'S2'),
    ]);
    expect(one.map(({ name }) => name)).toEqual(['Gene', 'Value', 'value_1']);

    const several = sharedColumns([
      sampleTable('GSM1', 'A_count', 'value_1', 'A_tpm', 'value_3'),
      sampleTable('GSM2', 'B_count', 'value_1', 'B_tpm', 'value_3'),
    ]);
    expect(several.map(({ name }) => name)).toEqual([
      'Gene',
      'value_2',
      'value_1',
      'value_4',
      'value_3',
    ]);
  });

  it('have no sum, since each file has its own', () => {
    const count = columnOf('count', { sum: 5 });
    const [, stacked] = sharedColumns([sampleTable('GSM1', count), sampleTable('GSM2', count)]);
    expect(stacked).not.toHaveProperty('sum');
    const [, single] = sharedColumns([sampleTable('GSM1', count)]);
    expect(single).toEqual({
      name: 'count',
      header: 'count',
      position: 1,
      role: 'number',
      type: 'number',
      sum: 5,
    });
  });

  it('are text when one file has text there', () => {
    const [, column] = sharedColumns([
      sampleTable('GSM1', 'count'),
      sampleTable('GSM2', columnOf('count', { type: 'text', role: 'text' })),
    ]);
    expect(column).toMatchObject({ type: 'text', role: 'text' });
  });

  it('take the type for a role when the files disagree on it', () => {
    const [, column] = sharedColumns([
      sampleTable('GSM1', columnOf('S1', { role: 'sample' })),
      sampleTable('GSM2', 'S1'),
    ]);
    expect(column).toMatchObject({ type: 'number', role: 'number' });
  });

  it('are none for no file', () => {
    expect(sharedColumns([])).toEqual([]);
  });
});
