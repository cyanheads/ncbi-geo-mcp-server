/**
 * @fileoverview Tests for what a column holds: its type, sum, missing cells, stray text, role, and kind of identifier.
 * @module tests/services/files/column-profile.test
 */

import { describe, expect, it } from 'vitest';
import type { Cell } from '@/services/files/cells.js';
import {
  ColumnProfile,
  describeColumns,
  isIdentifierName,
  joinNoted,
} from '@/services/files/column-profile.js';
import type { TableColumn } from '@/services/ncbi/types.js';

function profileOf(...cells: Cell[]): ColumnProfile {
  const profile = new ColumnProfile();
  for (const cell of cells) profile.add(cell);
  return profile;
}

/** Columns by name with their cells, as a table lists them. */
function describeTable(columns: Record<string, Cell[]>): TableColumn[] {
  const cells = Object.values(columns);
  const names = Object.keys(columns);
  return describeColumns(
    { names, written: names },
    cells.map((each) => profileOf(...each)),
    Math.max(...cells.map((each) => each.length)),
  );
}

/** The description of a column that stands second, after a gene column. */
const second = (name: string, ...cells: Cell[]) =>
  describeTable({ Gene: cells.map((_, index) => `g${index}x`), [name]: cells })[1];

describe('the type of a column', () => {
  it('is number when every filled cell is one', () => {
    expect(second('S1', '1', '2.5', 'NA', '', null, '-')).toEqual({
      name: 'S1',
      type: 'number',
      role: 'number',
      missing: 4,
      sum: 3.5,
    });
  });

  it('is text when a single cell is not, and then it has no sum', () => {
    const column = second('S1', '1', '2', '3', 'oops');
    expect(column).toMatchObject({ type: 'text', role: 'text', missing: 0 });
    expect(column).not.toHaveProperty('sum');
  });

  it('is number without a sum when it holds only missing-value tokens', () => {
    expect(second('S1', 'NA', 'NaN', '-')).toEqual({
      name: 'S1',
      type: 'number',
      role: 'number',
      missing: 3,
    });
  });

  it('is text when every cell is empty', () => {
    expect(second('S1', '', null)).toMatchObject({ type: 'text', missing: 2 });
  });

  it('is text for identifiers of digits too long for a double', () => {
    expect(second('S1', '12345678901234567891', '5')).toMatchObject({ type: 'text' });
  });
});

describe('the sum of a column', () => {
  it('counts infinite values as missing', () => {
    const profile = profileOf('1', 'Inf', '-inf', 'NA', '2');
    expect(profile).toMatchObject({ type: 'number', sum: 3, infinite: 2 });
    expect(profile.missing(5)).toBe(3);
  });

  it('is 0 for a column of zeros, and absent for one without numbers', () => {
    expect(profileOf('0', '0').sum).toBe(0);
    expect(profileOf('NA', 'Inf').sum).toBeUndefined();
  });

  it('keeps small values beside large ones, in any order', () => {
    expect(profileOf('1e16', '1', '-1e16').sum).toBe(1);
    expect(profileOf('1', '1e16', '1', '-1e16').sum).toBe(2);
    expect(profileOf(...Array.from({ length: 10 }, () => '0.1')).sum).toBe(1);
  });

  it('is absent when it is too large for a double', () => {
    expect(profileOf('1e308', '1e308').sum).toBeUndefined();
  });
});

describe('missing cells', () => {
  it('include the ones rows are too short to have', () => {
    expect(profileOf('1', '2').missing(5)).toBe(3);
    expect(profileOf('a', '').missing(5)).toBe(4);
  });
});

describe('text in a column of mostly numbers', () => {
  it('is counted, with up to five different cells as written', () => {
    const texts = ['Undetermined', 'Undetermined', ' n.d. ', '<1', '>40', 'x', 'y'];
    const column = second('IGP102', ...Array.from({ length: 8 }, (_, n) => `${n}`), ...texts);
    expect(column).toEqual({
      name: 'IGP102',
      type: 'text',
      role: 'text',
      missing: 0,
      textCells: { count: 7, examples: ['Undetermined', ' n.d. ', '<1', '>40', 'x'] },
    });
  });

  it('is not claimed for a column with as much text as numbers', () => {
    expect(second('Chr', '1', 'X')).not.toHaveProperty('textCells');
    expect(second('Note', 'ok', 'bad')).not.toHaveProperty('textCells');
  });

  // GSE270452 writes every value of its samples this way.
  it.each([
    [['0,14', '0,05', '12,5', '-1,2e-5']],
    [['1,204', '12,000,000', '1,204.5', '7']],
    [['0,14', '0,05', 'n.d.', '3']],
  ])('is a number with a comma as well: %j', (cells) => {
    const texts = cells.filter((cell) => !/^\d$/.test(cell));
    expect(second('C3_1', ...cells)).toEqual({
      name: 'C3_1',
      type: 'text',
      role: 'text',
      missing: 0,
      textCells: { count: texts.length, examples: texts },
    });
  });

  it('is not claimed for lists', () => {
    expect(second('starts', '1,20,300', '4,5,6')).not.toHaveProperty('textCells');
    expect(second('ids', '7157,4193,', ',')).not.toHaveProperty('textCells');
  });

  it('does not count missing-value tokens or infinite values as text', () => {
    expect(second('S1', '1', '2', 'NA', 'Inf', 'x')?.textCells).toEqual({
      count: 1,
      examples: ['x'],
    });
  });
});

describe('the identifier', () => {
  const roles = (columns: Record<string, Cell[]>) =>
    describeTable(columns).map(({ role, idType }) => (idType ? `${role}:${idType}` : role));

  it('is the first column when it is text, of kind other when no rule knows it', () => {
    expect(roles({ Probe: ['1007_s_at', '1053_at'], S1: ['1', '2'] })).toEqual([
      'identifier:other',
      'number',
    ]);
  });

  it('is the first column of numbers when nothing else identifies the rows', () => {
    const columns = { position: ['1', '2'], S1: ['5', '6'] };
    expect(roles(columns)).toEqual(['identifier:other', 'number']);
    // An identifier is never summed.
    expect(describeTable(columns)[0]).not.toHaveProperty('sum');
  });

  it('is not the first column of numbers when another column identifies the rows', () => {
    expect(roles({ length: ['100', '200'], Symbol: ['TP53', 'BRCA1'] })).toEqual([
      'number',
      'identifier:symbol',
    ]);
  });

  it.each([
    'Gene Symbol',
    'gene_short_name',
    'SYMBOL',
    'external_gene_name',
    'Associated Gene Name',
    'gene',
    'HGNC.symbol',
  ])('is a symbol under a name for one, wherever it stands: %s', (name) => {
    expect(second(name, 'TP53', 'BRCA1')).toMatchObject({ role: 'identifier', idType: 'symbol' });
  });

  it.each(['Entrez_Gene_ID', 'GeneID', 'entrezgene', 'Gene', 'LOCUSLINK_ID'])(
    'is a Gene ID when the cells are whole numbers under a name for one: %s',
    (name) => {
      const column = second(name === 'Gene' ? 'gene' : name, '7157', 'NA', '672 /// 675');
      expect(column).toMatchObject({ role: 'identifier', idType: 'gene_id' });
      expect(column).not.toHaveProperty('sum');
    },
  );

  it('is an Ensembl ID by its cells, whatever the column is called', () => {
    for (const name of ['id', 'S1', 'Gene Symbol']) {
      expect(second(name, 'ENSG00000141510.18', 'ENSMUSG00000059552', 'x')).toMatchObject({
        role: 'identifier',
        idType: 'ensembl',
      });
    }
  });

  it('is of kind other when each cell joins an Ensembl ID to something else', () => {
    expect(roles({ Gene: ['ENSG00000141510_TP53', 'ENSG00000012048_BRCA1'] })).toEqual([
      'identifier:other',
    ]);
  });

  it('is not claimed for words or numbers under any other name', () => {
    expect(second('Annotation', 'TP53', 'BRCA1')).toMatchObject({ role: 'text' });
    expect(second('S1', '7157', '672')).toMatchObject({ role: 'number', sum: 7829 });
  });

  it('is no Gene ID when the numbers under its name are not whole', () => {
    expect(second('GeneID', '0.5', '1.5')).toMatchObject({ role: 'number' });
  });
});

describe('a statistic', () => {
  it.each([
    'log2FoldChange',
    'log2 Fold Change',
    'logFC',
    // The tables of GSE266177 have these two.
    'log2fc',
    'fc',
    'Log2 FC (KO/WT)',
    'Fold_Change',
    'P.Value',
    'pval_KO',
    'padj',
    'adj.FDR',
    'FDR (KO vs WT)',
    'q-value',
    'lfcSE',
    'stat',
    'baseMean',
    'S1.Detection Pval',
  ])('is a column of numbers called %s', (name) => {
    expect(second(name, '1', '2')).toMatchObject({ role: 'statistic', sum: 3 });
  });

  it('is not a column of text, nor one with the word inside its name', () => {
    expect(second('padj', 'a', 'b')).toMatchObject({ role: 'text' });
    expect(second('WT_padj_rank', '1', '2')).toMatchObject({ role: 'number' });
    // A sample of the frontal cortex.
    expect(second('S1_FC', '1', '2')).toMatchObject({ role: 'number' });
  });
});

describe('a first column of numbers', () => {
  it('names the rows when they are whole and no other column does', () => {
    expect(describeTable({ S1: ['1', '2'], S2: ['5', '6'] })[0]).toEqual({
      name: 'S1',
      type: 'number',
      role: 'identifier',
      idType: 'other',
      examples: ['1', '2'],
      missing: 0,
    });
  });

  // GSE110984 is a table of CPM without a column of row names, and its first column is the sample WT1.
  it('is a column of measurements when they are not', () => {
    expect(describeTable({ WT1: ['0.33', '273.5'], WT2: ['1.55', '198.8'] })[0]).toMatchObject({
      role: 'number',
      sum: 273.83,
    });
    expect(describeTable({ logFC: ['-1', '2'], S1: ['1', '2'] })[0]?.role).toBe('statistic');
  });
});

describe('a name this server made of a repeated header', () => {
  it('has the role of the header as the submitter wrote it', () => {
    const cells = [profileOf('g1x'), profileOf('0.01'), profileOf('0.02'), profileOf('7157')];
    const columns = describeColumns(
      {
        names: ['ID', 'Detection Pval', 'Detection Pval_2', 'gene_id_2'],
        written: ['ID', 'Detection Pval', 'Detection Pval', 'gene_id'],
      },
      cells,
      1,
    );
    expect(columns.map(({ name, role }) => [name, role])).toEqual([
      ['ID', 'identifier'],
      ['Detection Pval', 'statistic'],
      ['Detection Pval_2', 'statistic'],
      ['gene_id_2', 'identifier'],
    ]);
  });
});

describe('the examples of an identifier', () => {
  it('are its first three different cells, as written', () => {
    expect(profileOf('', null, ' AMEX1 ', 'AMEX2', 'AMEX2', 'AMEX3', 'AMEX4').examples).toEqual([
      ' AMEX1 ',
      'AMEX2',
      'AMEX3',
    ]);
    // Numbers of a text file and of a workbook.
    expect(profileOf('7157', 672, '1').examples).toEqual(['7157', '672', '1']);
    const long = 'NM_000546 // TP53 '.repeat(200);
    expect(profileOf(long).examples).toEqual([long]);
  });

  it('leave out missing values, dates, and the smaller of numbers and text', () => {
    expect(profileOf('NA', '-', '1-Mar', '40238', 'TP53', 'MDM2').examples).toEqual([
      'TP53',
      'MDM2',
    ]);
    expect(profileOf('unknown', '7157', '40238').examples).toEqual(['7157', '40238']);
    expect(profileOf('NA', '').examples).toEqual([]);
  });

  it('leave out rows that count reads given to no gene', () => {
    const profile = new ColumnProfile();
    for (const name of ['N_unmapped', 'N_noFeature']) profile.add(name, false);
    profile.add('ENSG00000141510');
    expect(profile.examples).toEqual(['ENSG00000141510']);
  });

  it('stand on identifier columns alone', () => {
    const columns = describeTable({ Gene: ['TP53', 'MDM2'], note: ['a', 'b'], S1: ['1', '2'] });
    expect(columns.map(({ examples }) => examples)).toEqual([
      ['TP53', 'MDM2'],
      undefined,
      undefined,
    ]);
    expect(describeTable({ Gene: ['', ''], S1: ['1', '2'] })[0]).not.toHaveProperty('examples');
  });
});

describe('identifiers that look like dates', () => {
  it('are days and months, and Excel’s numbers for them', () => {
    const { dates } = profileOf(
      '2-Sep',
      'Mar-01',
      '42430',
      '36526',
      '48000',
      'TP53',
      'A',
      'B',
      'C',
    );
    expect(dates).toEqual({ count: 5, examples: ['2-Sep', 'Mar-01', '42430', '36526', '48000'] });
  });

  it('are not genes, other numbers, or other dates', () => {
    const cells = [
      'MARCH1',
      'SEPT2',
      'SEP-9x',
      '36525',
      '48001',
      '42430.5',
      '2020-01-02',
      'x',
      'y',
    ];
    expect(profileOf(...cells).dates.count).toBe(0);
  });

  it('are not the numbers of a column that is mostly numbers, such as Gene IDs', () => {
    expect(profileOf('42430', '7157', '672', '2-Sep').dates).toEqual({
      count: 1,
      examples: ['2-Sep'],
    });
  });
});

it('joins the notes of several columns, with five examples at most and none twice', () => {
  const first = { count: 4, examples: ['a', 'b', 'c'] };
  const other = { count: 9, examples: ['c', 'd', 'e', 'f'] };
  expect(joinNoted([first, other])).toEqual({ count: 13, examples: ['a', 'b', 'c', 'd', 'e'] });
  expect(joinNoted([{ count: 0, examples: [] }])).toBeUndefined();
  expect(joinNoted([])).toBeUndefined();
});

describe('a cell that can only be a column’s name', () => {
  it.each(['Gene', 'gene_id', 'ID_REF', 'Probe Set ID', 'ensembl.id', 'cell barcode', 'ORF'])(
    'is %s',
    (text) => {
      expect(isIdentifierName(text)).toBe(true);
    },
  );

  it.each(['TP53', 'S1', '', 'gene 1', 'control'])('is not %j', (text) => {
    expect(isIdentifierName(text)).toBe(false);
  });
});
