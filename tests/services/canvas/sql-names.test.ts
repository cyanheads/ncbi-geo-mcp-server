/**
 * @fileoverview Tests for the names of staged tables and columns, with DuckDB deciding which words a query can use as they are.
 * @module tests/services/canvas/sql-names.test
 */

import { assertValidIdentifier, CANVAS_IDENTIFIER_REGEX } from '@cyanheads/mcp-ts-core/canvas';
import { DuckDBInstance } from '@duckdb/node-api';
import { describe, expect, it } from 'vitest';
import {
  attributeColumns,
  fileColumns,
  fileTables,
  fixedSampleColumns,
  matrixTables,
  samplesTable,
  selectionDigest,
  selectionHash,
  totalsTable,
} from '@/services/canvas/sql-names.js';

const HASH = /^[0-9a-f]{6}$/;

describe('table names of a study', () => {
  it.each([
    [{ valueType: 'tpm' }, 'gse164073_tpm'],
    [{ valueType: 'fpkm' }, 'gse164073_fpkm'],
    [{ valueType: 'raw_count' }, 'gse164073_raw_count'],
    [{ valueType: 'submitter', platform: 'GPL570' }, 'gse164073_gpl570'],
    [{ valueType: 'submitter' }, 'gse164073_matrix'],
  ] as const)('names the matrix of %j', (ref, view) => {
    expect(matrixTables({ study: 'GSE164073', ...ref })).toEqual({ view, wide: `${view}_wide` });
    expect(matrixTables({ study: 'GSE164073', ...ref }, '1a2b3c')).toEqual({
      view: `${view}_1a2b3c`,
      wide: `${view}_1a2b3c_wide`,
    });
  });

  it('names samples and totals', () => {
    expect(samplesTable('GSE164073')).toBe('gse164073_samples');
    expect(samplesTable('GSE164073', '1a2b3c')).toBe('gse164073_samples_1a2b3c');
    expect(samplesTable(undefined, '1a2b3c')).toBe('samples_1a2b3c');
    expect(totalsTable('GSE164073')).toBe('gse164073_totals');
    expect(totalsTable('GSE164073', '1a2b3c')).toBe('gse164073_totals_1a2b3c');
  });

  it('gives a two-channel samples table a second set of columns', () => {
    expect(fixedSampleColumns(false)).toEqual([
      'gsm',
      'title',
      'platform',
      'studies',
      'source_ch1',
      'organism_ch1',
      'label_ch1',
      'molecule_ch1',
      'description',
    ]);
    expect(fixedSampleColumns(true).slice(7, 13)).toEqual([
      'molecule_ch1',
      'source_ch2',
      'organism_ch2',
      'label_ch2',
      'molecule_ch2',
      'description',
    ]);
  });
});

describe('attributeColumns', () => {
  const characteristic = (name: string, channel?: 1 | 2) => ({
    kind: 'characteristic' as const,
    name,
    ...(channel && { channel }),
  });

  it('puts the channel before a name, and a number after a repeated one', () => {
    const columns = attributeColumns([
      characteristic('months before relapse/censor'),
      characteristic('months before relapse/censor'),
      characteristic('Months Before Relapse (censor)'),
      characteristic('treatment', 2),
      { kind: 'curated', name: 'disease state' },
    ]);
    expect(columns).toEqual([
      'ch1_months_before_relapse_censor',
      'ch1_months_before_relapse_censor_2',
      'ch1_months_before_relapse_censor_3',
      'ch2_treatment',
      'curated_disease_state',
    ]);
  });

  it('gives the fixed column that already holds a field', () => {
    const field = (name: string, channel?: 1 | 2) => ({
      ...characteristic(name, channel),
      kind: 'field' as const,
    });
    expect(attributeColumns([field('source', 1), field('organism', 2), field('platform')])).toEqual(
      ['source_ch1', 'organism_ch2', 'platform'],
    );
  });

  it('names an attribute with nothing SQL can use, and cuts a long one', () => {
    const long = 'time between the first biopsy and the start of the second treatment';
    expect(
      attributeColumns([characteristic('年齢'), characteristic('%'), characteristic(long)]),
    ).toEqual([
      'ch1_attribute',
      'ch1_attribute_2',
      'ch1_time_between_the_first_biopsy_and_the_start_of_the',
    ]);
  });
});

describe('fileColumns', () => {
  it.each([
    ['Gene ID', 'gene_id'],
    ['log2(FC)', 'log2_fc'],
    ['  _x_  ', 'x'],
    ['β-actin', 'actin'],
    ['1st', 'c_1st'],
    ['5S_rRNA', 'c_5s_rrna'],
    ['end', 'c_end'],
    ['DESC', 'c_desc'],
    ['group', 'c_group'],
    ['constructor', 'constructor'],
    ['', 'unnamed'],
    ['%', 'unnamed'],
    ['基因', 'unnamed'],
  ])('turns the header %j into %s', (header, column) => {
    expect(fileColumns([header])).toEqual([column]);
  });

  it('numbers headers that become the same name, whatever their case', () => {
    expect(fileColumns(['WT', 'wt', 'WT_2', 'WT!', 'End', 'end'])).toEqual([
      'wt',
      'wt_2',
      'wt_2_2',
      'wt_3',
      'c_end',
      'c_end_2',
    ]);
  });

  it('keeps clear of the columns placed before them', () => {
    expect(fileColumns(['File', 'GSM', 'value'], ['file', 'gsm'])).toEqual([
      'file_2',
      'gsm_2',
      'value',
    ]);
  });

  it('numbers a name past those the other headers have', () => {
    expect(fileColumns(['x', 'x_3', 'X', 'x', 'x 2', 'x', 'x_3'])).toEqual([
      'x',
      'x_3',
      'x_2',
      'x_4',
      'x_2_2',
      'x_5',
      'x_3_2',
    ]);
  });

  it('numbers tens of thousands of headers that are the same', () => {
    const columns = fileColumns(Array(20_000).fill('WT'));
    expect(columns.slice(0, 3)).toEqual(['wt', 'wt_2', 'wt_3']);
    expect(columns.at(-1)).toBe('wt_20000');
    expect(new Set(columns).size).toBe(20_000);
  });

  it('keeps the longest names within what the canvas takes, and apart', () => {
    const headers = Array.from({ length: 120 }, () => `9${'x'.repeat(100)}`);
    const columns = fileColumns(headers);
    expect(new Set(columns).size).toBe(120);
    expect(columns[0]).toBe(`c_9${'x'.repeat(54)}`);
    for (const column of columns) expect(column).toMatch(CANVAS_IDENTIFIER_REGEX);
  });

  it('gives every word DuckDB knows a name that works in a query without quotes', async () => {
    const connection = await (await DuckDBInstance.create(':memory:')).connect();
    try {
      const words = await connection.runAndReadAll('SELECT keyword_name FROM duckdb_keywords()');
      const headers = words.getRows().map(([word]) => String(word));
      expect(headers.length).toBeGreaterThan(300);
      const columns = fileColumns(headers);
      for (const column of columns) assertValidIdentifier(column, 'column');
      const list = columns.join(', ');
      const made = columns.map((column) => `1 AS ${column}`).join(', ');
      // In one query, whose error names the word: one for each would take seconds.
      const read = await connection.runAndReadAll(
        `SELECT ${list}, t.${columns.join(', t.')} FROM (SELECT ${made}) t GROUP BY ${list} ORDER BY ${list}`,
      );
      expect(read.getRows()).toHaveLength(1);
    } finally {
      connection.closeSync();
    }
  });
});

describe('fileTables', () => {
  it.each([
    ['GSE249301_CountMatrix.txt.gz', 'gse249301_countmatrix'],
    ['GSE1_a-b (final).v2.csv', 'gse1_a_b_final_v2'],
    ['GSM1386569_QH2Y102.txt.bz2', 'gsm1386569_qh2y102'],
    ['GSE1_counts.XLSX', 'gse1_counts'],
  ])('names the tables of %s', (name, table) => {
    expect(fileTables([name], 'GSE1', {})).toEqual({ table, columns: `${table}_columns` });
  });

  it('cuts a long name, and tells two files apart that differ after the cut', () => {
    const long = `GSE249301_${'normalized_counts_'.repeat(5)}`;
    const a = fileTables([`${long}A.txt.gz`], 'GSE249301', {});
    const b = fileTables([`${long}B.txt.gz`], 'GSE249301', {});
    expect(a.table).toMatch(/^gse249301_normalized_counts_normalized_counts_no_[0-9a-f]{6}$/);
    expect(a.table).not.toBe(b.table);
    expect(a.columns).toMatch(CANVAS_IDENTIFIER_REGEX);
  });

  it('adds a hash of what a load was narrowed to', () => {
    const names = [{ sheet: 'A' }, { sheet: 'B' }, { contains: 'A' }, { headerRow: 2 }, {}].map(
      (selection) => fileTables(['GSE1_x.txt'], 'GSE1', selection).table,
    );
    expect(new Set(names).size).toBe(5);
    expect(names[4]).toBe('gse1_x');
    for (const name of names.slice(0, 4)) expect(name).toMatch(/^gse1_x_[0-9a-f]{6}$/);
  });

  it('names stacked files after their study, whatever order they come in', () => {
    const files = ['GSM1_a.txt.gz', 'GSM2_b.txt.gz'];
    const { table } = fileTables(files, 'GSE1', {});
    expect(table).toMatch(/^gse1_files_[0-9a-f]{6}$/);
    expect(fileTables([...files].reverse(), 'GSE1', {}).table).toBe(table);
    expect(fileTables([...files, 'GSM3_c.txt.gz'], 'GSE1', {}).table).not.toBe(table);
    expect(fileTables(files, undefined, {}).table).toMatch(/^files_[0-9a-f]{6}$/);
  });

  it.each([
    'GSE1_samples.txt.gz',
    'GSE1_totals.tsv',
    'GSE1_TPM.csv',
    'GSE1_fpkm.txt',
    'GSE1_raw_count_wide.txt',
    'GSE1_GPL570.txt.gz',
    'GSE1_matrix.txt',
  ])("leaves the name of the study's own table to it when a file is called %s", (name) => {
    expect(fileTables([name], 'GSE1', {}).table).toMatch(/_[0-9a-f]{6}$/);
  });
});

describe('selectionHash', () => {
  it('is the same for one selection however it is written', () => {
    const hash = selectionHash({ samples: ['GSM1', 'GSM2'], contains: 'tp53' });
    expect(hash).toMatch(HASH);
    expect(selectionHash({ contains: 'tp53', samples: ['GSM2', 'GSM1', 'GSM2'] })).toBe(hash);
    expect(
      selectionHash({ contains: 'tp53', samples: new Set(['GSM1', 'GSM2']), sheet: undefined }),
    ).toBe(hash);
    expect(selectionDigest({ samples: ['GSM1', 'GSM2'], contains: 'tp53' })).toMatch(
      new RegExp(`^${hash}[0-9a-f]{58}$`),
    );
  });

  it('is absent when nothing is selected, and not when a list is empty', () => {
    expect(selectionHash({})).toBeUndefined();
    expect(selectionHash({ samples: undefined })).toBeUndefined();
    expect(selectionHash({ samples: [] })).toMatch(HASH);
  });

  it('differs by value and by what the value selects', () => {
    const selections = [
      { samples: ['GSM1'] },
      { samples: ['GSM12'] },
      { samples: ['GSM1', 'GSM2'] },
      { features: ['GSM1'] },
      { contains: 'GSM1' },
      { headerRow: 1 },
      { contains: '1' },
    ];
    expect(new Set(selections.map(selectionHash)).size).toBe(selections.length);
  });
});
