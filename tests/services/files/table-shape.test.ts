/**
 * @fileoverview Tests for where a table starts and ends, and what its columns are called.
 * @module tests/services/files/table-shape.test
 */

import { describe, expect, it } from 'vitest';
import {
  columnNames,
  findTableStart,
  isTableEnd,
  type SourceRow,
  usualWidth,
} from '@/services/files/table-shape.js';

/** Lines of cells parted by `|`, numbered from 1. A blank line has a number and no row, as in a file. */
const rowsOf = (...lines: string[]): SourceRow[] =>
  lines.flatMap((text, index) =>
    text === '' ? [] : [{ line: index + 1, cells: text.split('|') }],
  );

/** The line of the header and that of the first row, and what the header names. */
function startOf(...lines: string[]) {
  const { header, firstLine } = findTableStart(rowsOf(...lines));
  return { header: header?.line, first: firstLine, names: header?.cells };
}

describe('the header', () => {
  it('is the line of names over the first numbers', () => {
    expect(startOf('Gene|S1|S2', 'g1|1|2', 'g2|3|4')).toEqual({
      header: 1,
      first: 2,
      names: ['Gene', 'S1', 'S2'],
    });
  });

  it('follows title lines and empty ones', () => {
    expect(startOf('Table S1. Counts', '', 'Gene|S1|S2', 'g1|1|2')).toMatchObject({
      header: 3,
      first: 4,
    });
    // As a workbook gives a title: in the first of several cells.
    expect(startOf('Table S1||', 'Gene|S1|S2', 'g1|1|2')).toMatchObject({ header: 2, first: 3 });
  });

  it('is found where the first rows have no value', () => {
    expect(startOf('Gene|S1|S2', 'g1|NA|NA', 'g2||', 'g3|1|2')).toMatchObject({
      header: 1,
      first: 2,
    });
  });

  it('is found where a text column stands between', () => {
    expect(startOf('Gene|Description|S1', 'g1|a kinase|5', 'g2|a ligase|6')).toMatchObject({
      header: 1,
      first: 2,
    });
  });

  it('can have a number among its names', () => {
    expect(startOf('Gene|1h|2h|24', 'g1|1|2|3')).toMatchObject({ header: 1, first: 2 });
  });

  it('can be one cell short, as R writes it', () => {
    expect(startOf('S1|S2|S3', 'g1|1|2|3')).toMatchObject({ header: 1, first: 2 });
    // One sample, so its name stands alone over two cells.
    expect(startOf('S1', 'g1|1', 'g2|3')).toMatchObject({ header: 1, first: 2, names: ['S1'] });
  });

  it('is the line of names and not of the groups over them', () => {
    const start = startOf('|Control||Treated|', 'Gene|C1|C2|T1|T2', 'g1|1|2|3|4');
    expect(start).toMatchObject({ header: 2, first: 3, names: ['Gene', 'C1', 'C2', 'T1', 'T2'] });
  });

  it('is the lower of two lines that name every column', () => {
    const start = startOf('Lane|L1|L2|L3', 'Gene|S1|S2|S3', 'g1|1|2|3');
    expect(start).toMatchObject({ header: 2, first: 3 });
  });

  it('takes its names from two lines when they repeat: samples over measures', () => {
    expect(startOf('|A|A|B|B', 'Gene|count|tpm|count|tpm', 'g1|1|2|3|4')).toEqual({
      header: 2,
      first: 3,
      names: ['Gene', 'A count', 'A tpm', 'B count', 'B tpm'],
    });
  });

  // From GSE20592, a workbook with the patient over merged cells and normal (N) and tumor (T) tissue under it.
  it('puts the label of its group before a name that repeats', () => {
    expect(startOf('|G547||G576|', 'miRNA|N|T|N|T', 'let-7a|1|2|3|4')).toEqual({
      header: 2,
      first: 3,
      names: ['miRNA', 'G547 N', 'G547 T', 'G576 N', 'G576 T'],
    });
  });

  // From GSE41031, which holds each sample three times: its intensity, its p-value, and its flag.
  it('labels the columns after the first ones, and only names that repeat', () => {
    expect(
      startOf(
        '||Raw Intensity|||P-value (Detected)||',
        'Gene_symbol|ID|NSC_H001|GSC_H004|Length|NSC_H001|GSC_H004|Note',
        'TP53|7|1|2|3|0.1|0.2|5',
      ).names,
    ).toEqual([
      'Gene_symbol',
      'ID',
      'Raw Intensity NSC_H001',
      'Raw Intensity GSC_H004',
      'Length',
      'P-value (Detected) NSC_H001',
      'P-value (Detected) GSC_H004',
      'Note',
    ]);
  });

  it('labels a first column that repeats too, and can be longer than the line of labels', () => {
    expect(startOf('BE0||BE1', 'crRNA|site|crRNA|site', 'a|1|b|2', 'c|3|d|4').names).toEqual([
      'BE0 crRNA',
      'BE0 site',
      'BE1 crRNA',
      'BE1 site',
    ]);
  });

  // From GSE21523, whose table follows GEO's template. The annotation at its end belongs to no sample.
  it('takes the sample accessions above it into the names of all their columns', () => {
    expect(
      startOf(
        '|GSM537604||GSM537605|||',
        'ID_REF|SAMPLE 1|Detection Pval|SAMPLE 2|Detection Pval|Length|Chr',
        'ILMN_1|65.2|0.01|70.1|0.02|900|7',
      ),
    ).toEqual({
      header: 2,
      first: 3,
      names: [
        'ID_REF',
        'GSM537604 SAMPLE 1',
        'GSM537604 Detection Pval',
        'GSM537605 SAMPLE 2',
        'GSM537605 Detection Pval',
        'Length',
        'Chr',
      ],
    });
  });

  // From GSE37972 and GSE22796, where each sample has one column.
  it('takes them where its names do not repeat, in a table of any width', () => {
    expect(startOf('|GSM1|GSM2|GSM3|', 'Detector|S01|S02|S03|Mean', 'miR-1|1|2|3|2')).toEqual({
      header: 2,
      first: 3,
      names: ['Detector', 'GSM1 S01', 'GSM2 S02', 'GSM3 S03', 'Mean'],
    });
    expect(startOf('|GSM1|GSM2', 'ID_REF|WT|KO', 'p1|1|2').names).toEqual([
      'ID_REF',
      'GSM1 WT',
      'GSM2 KO',
    ]);
    expect(startOf('|GSM1', 'ID_REF|VALUE', 'p1|1', 'p2|2').names).toEqual([
      'ID_REF',
      'GSM1 VALUE',
    ]);
  });

  // GSE37972 keeps the template's header over its own.
  it('takes them over as many columns as a table can have', () => {
    const count = 50_000;
    const row = (cell: (n: number) => string) =>
      ['', ...Array.from({ length: count }, (_, n) => cell(n))].join('|');
    const { names } = startOf(
      row((n) => `GSM${n}`),
      `ID_REF${row(() => 'VALUE')}`,
      `g1${row(() => '5')}`,
    );
    expect(names?.slice(0, 3)).toEqual(['ID_REF', 'GSM0 VALUE', 'GSM1 VALUE']);
    expect(names?.at(-1)).toBe('GSM49999 VALUE');
  });

  it('takes them from over a header of the template that its own follows', () => {
    expect(
      startOf(
        '|GSM1|GSM2|GSM3',
        'ID_REF|SAMPLE 1|SAMPLE 2|SAMPLE 3',
        'Detector|S01-Y|S02-Y|S04-O',
        'miR-1|1|2|3',
      ),
    ).toEqual({
      header: 3,
      first: 4,
      names: ['Detector', 'GSM1 S01-Y', 'GSM2 S02-Y', 'GSM3 S04-O'],
    });
  });

  it('is the line of accessions itself when no names are under it', () => {
    expect(startOf('|GSM1|GSM2', 'p1|absent|present', 'p2|1|2')).toMatchObject({
      header: 1,
      first: 2,
    });
  });

  it('is left as it is when the line above does not tell its names apart', () => {
    const names = ['Gene', 'WT', 'KO', 'WT', 'KO'];
    expect(startOf('Table S1||||', 'Gene|WT|KO|WT|KO', 'g1|1|2|3|4').names).toEqual(names);
    expect(startOf('Gene|WT|KO|WT|KO', 'g1|1|2|3|4').names).toEqual(names);
  });

  it('is no line of values, even when a row holds words', () => {
    expect(startOf('Gene|S1|S2|S3', 'g1|low|low|low', 'g2|1|2|3')).toMatchObject({
      header: 1,
      first: 2,
    });
  });

  it('is never a line of Excel errors', () => {
    expect(startOf('#N/A|#N/A|#DIV/0!', 'g1|1|2')).toMatchObject({ header: undefined, first: 1 });
  });

  // From GSE270452. `0,14` is text, and still no name, so the rows before the first `0` are rows.
  it('is the first line of names where the numbers have decimal commas', () => {
    const start = startOf(
      'EntrezID|C3_1|C3_2|C3_3|ct_1|symbol',
      '100287102|0,14|0,13|0,11|0,05|DDX11L1',
      '653635|5,16|6,01|5,92|4,65|WASH7P',
      '100302278|0,12|0|0|0|MIR1302-2',
    );
    expect(start).toMatchObject({ header: 1, first: 2 });
  });
});

describe('a header of numbers', () => {
  it.each(['Gene', 'ID_REF', 'probe id', 'ENSEMBL', 'Sample Name'])(
    'is told by its first cell: %s',
    (corner) => {
      expect(startOf(`${corner}|614|624`, 'g1|1|2', 'g2|3|4')).toMatchObject({
        header: 1,
        first: 2,
      });
    },
  );

  it('is told by an empty first cell over rows that all have one', () => {
    expect(startOf('|614|624', 'g1|1|2', 'g2|3|4')).toMatchObject({ header: 1, first: 2 });
    expect(startOf('|614|624', 'g1|1|2', '|3|4')).toMatchObject({ header: undefined, first: 1 });
  });

  it('is not guessed: a gene name there makes it a row', () => {
    expect(startOf('TP53|614|624', 'g1|1|2')).toMatchObject({ header: undefined, first: 1 });
  });
});

describe('a table without numbers', () => {
  it('has a header when its first cell names a column', () => {
    expect(startOf('barcode|cluster', 'AAAC-1|T cell', 'AAAG-1|B cell')).toMatchObject({
      header: 1,
      first: 2,
    });
    expect(startOf('AAAC-1|T cell', 'AAAG-1|B cell')).toMatchObject({ header: undefined });
  });
});

describe('a table of one column', () => {
  it('has a header over numbers', () => {
    expect(startOf('x', '1', '2')).toMatchObject({ header: 1, first: 2 });
  });

  it('has none over names, unless the first can only be a header', () => {
    expect(startOf('AAAC-1', 'AAAG-1')).toMatchObject({ header: undefined, first: 1 });
    expect(startOf('barcode', 'AAAC-1')).toMatchObject({ header: 1, first: 2 });
  });
});

describe('the last comment line', () => {
  const rows = rowsOf('', 'chr1|10|20', 'chr2|30|40');

  it('is the header when it has a cell for each column', () => {
    const comment = { line: 1, cells: ['#chrom', 'start', 'end'] };
    expect(findTableStart(rows, comment)).toEqual({ header: comment, firstLine: 2 });
  });

  it('is no header when it has not, or when the table has one of its own', () => {
    expect(findTableStart(rows, { line: 1, cells: ['# made by x'] })).toEqual({ firstLine: 2 });
    const named = rowsOf('', 'chrom|start|end', 'chr1|10|20');
    const comment = { line: 1, cells: ['#a', 'b', 'c'] };
    expect(findTableStart(named, comment).header?.line).toBe(2);
  });
});

it('starts nowhere in a file without rows', () => {
  expect(findTableStart([])).toEqual({ firstLine: 1 });
});

describe('the mark that ends a table', () => {
  it.each([
    [['!Sample_table_end']],
    [['!series_matrix_table_end']],
    [['!SAMPLE_TABLE_END ', '', null]],
    [['!Sample_table_end', '!Sample_table_end']],
  ])('is %j', (cells) => {
    expect(isTableEnd({ line: 9, cells })).toBe(true);
  });

  it.each([
    [['!Sample_table_end', '5']],
    [['!Sample_table_begin']],
    [['Sample_table_end']],
    [['g1', '!Sample_table_end']],
    [[0]],
  ])('is not %j', (cells) => {
    expect(isTableEnd({ line: 9, cells })).toBe(false);
  });
});

it('takes the most common number of cells for the width, whatever a few rows have', () => {
  expect(usualWidth(rowsOf('a', 'b|1|2', 'c|1|2', 'd|1|2|3'))).toBe(3);
  expect(usualWidth([])).toBe(0);
});

describe('column names', () => {
  const named = (cells: SourceRow['cells'], width: number, isShifted = false) => {
    const { names, unclear } = columnNames({ line: 1, cells }, width, { isShifted, isBed: false });
    return { names, unclear: [...unclear] };
  };

  it('are the submitter’s, trimmed', () => {
    expect(named(['Gene ', ' S 1', 24], 3)).toEqual({ names: ['Gene', 'S 1', '24'], unclear: [] });
  });

  it('start with row_id when the header is one cell short, or its first cell is empty', () => {
    expect(named(['S1', 'S2'], 3, true)).toEqual({
      names: ['row_id', 'S1', 'S2'],
      unclear: ['row_id'],
    });
    expect(named(['', 'S1'], 2)).toEqual({ names: ['row_id', 'S1'], unclear: ['row_id'] });
  });

  it('are column_n for the other empty cells, and past the end of the header', () => {
    expect(named(['Gene', '', 'S1'], 4)).toEqual({
      names: ['Gene', 'column_2', 'S1', 'column_4'],
      unclear: ['column_2', 'column_4'],
    });
  });

  it('get a number when they repeat, never that of another column, and none of them is clear', () => {
    expect(named(['Gene', 'WT', 'WT', 'WT_2', 'WT'], 5)).toEqual({
      names: ['Gene', 'WT', 'WT_3', 'WT_2', 'WT_4'],
      unclear: ['WT', 'WT_3', 'WT_4'],
    });
    expect(named(['', 'row_id', 'column_4', ''], 4).names).toEqual([
      'row_id_2',
      'row_id',
      'column_4',
      'column_4_2',
    ]);
  });

  it('are numbered past every name the header itself has', () => {
    const cells = ['x', 'x_2', 'x', 'x_2', 'x', 'x_3', 'x_2_2', 'x', '', 'column_9', ''];
    expect(named(cells, 11)).toEqual({
      names: [
        'x',
        'x_2',
        'x_4',
        'x_2_3',
        'x_5',
        'x_3',
        'x_2_2',
        'x_6',
        'column_9_2',
        'column_9',
        'column_11',
      ],
      unclear: ['x', 'x_4', 'x_2', 'x_2_3', 'x_5', 'x_6', 'column_9_2', 'column_11'],
    });
  });

  it('are given to tens of thousands of columns that share one', () => {
    const { names } = named(Array(20_000).fill('WT'), 20_000);
    expect(names.slice(0, 3)).toEqual(['WT', 'WT_2', 'WT_3']);
    expect(names.at(-1)).toBe('WT_20000');
    expect(new Set(names).size).toBe(20_000);
  });

  it('are column_n without a header', () => {
    const header = columnNames(undefined, 2, { isShifted: false, isBed: false });
    expect(header.names).toEqual(['column_1', 'column_2']);
    expect([...header.unclear]).toEqual(header.names);
    expect(header.written).toEqual(['', '']);
  });

  it.each([
    [3, ['chrom', 'chromStart', 'chromEnd']],
    [6, ['chrom', 'chromStart', 'chromEnd', 'name', 'score', 'strand']],
    // narrowPeak: the first six are BED’s, the rest its own.
    [
      10,
      [
        'chrom',
        'chromStart',
        'chromEnd',
        'name',
        'score',
        'strand',
        'column_7',
        'column_8',
        'column_9',
        'column_10',
      ],
    ],
  ])('are those of BED for a .bed file of %i columns without a header', (width, expected) => {
    const { names } = columnNames(undefined, width, { isShifted: false, isBed: true });
    expect(names).toEqual(expected);
  });

  it('are all twelve of BED for a file of twelve columns', () => {
    const { names } = columnNames(undefined, 12, { isShifted: false, isBed: true });
    expect(names.slice(6)).toEqual([
      'thickStart',
      'thickEnd',
      'itemRgb',
      'blockCount',
      'blockSizes',
      'blockStarts',
    ]);
  });
});
