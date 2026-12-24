/**
 * @fileoverview Tests for the rows a gene or a piece of text selects.
 * @module tests/services/files/row-filter.test
 */

import { describe, expect, it } from 'vitest';
import {
  microRnaFinder,
  microRnaToken,
  rowFilter,
  tokenFinder,
} from '@/services/files/row-filter.js';
import { type MicroRnaQuery, readMicroRnaQuery } from '@/services/genes/microrna-names.js';
import type { TableColumn } from '@/services/ncbi/types.js';

const identifier = (name: string, idType: TableColumn['idType']): TableColumn => ({
  name,
  role: 'identifier',
  type: 'text',
  missing: 0,
  ...(idType && { idType }),
});
const text = (name: string): TableColumn => ({ name, role: 'text', type: 'text', missing: 0 });

const COLUMNS = [
  identifier('Symbol', 'symbol'),
  identifier('Entrez', 'gene_id'),
  text('Description'),
];

describe('a row that holds a gene', () => {
  const keeps = (cells: (string | number | null)[], ...tokens: string[]) =>
    rowFilter(COLUMNS, { tokens: new Set(tokens) })(cells);

  it('is found by a whole identifier, whatever its case', () => {
    expect(keeps(['Tp53', 22059, ''], 'tp53')).toBe(true);
    expect(keeps(['TP53BP1', 7158, ''], 'tp53')).toBe(false);
    expect(keeps(['TP53-AS1', null, ''], 'tp53')).toBe(false);
  });

  it.each([
    'TP53 /// WRAP53',
    'WRAP53//TP53',
    'WRAP53;TP53',
    'WRAP53, TP53',
    'WRAP53|TP53',
    ' TP53 ',
  ])('is found in a cell of several: %j', (cell) => {
    expect(keeps([cell, '', ''], 'tp53')).toBe(true);
  });

  it('is not split at a single slash, which is part of a name', () => {
    expect(keeps(['TP53/WRAP53', '', ''], 'tp53')).toBe(false);
  });

  it.each(['ENSG00000141510.18', 'ensg00000141510', 'ENSG00000141510.5;ENSG00000012048.1'])(
    'is found by an Ensembl ID without its version: %j',
    (cell) => {
      expect(keeps([cell, '', ''], 'ensg00000141510')).toBe(true);
    },
  );

  it('keeps the dot of a name that is no Ensembl ID', () => {
    expect(keeps(['F25D7.3', '', ''], 'f25d7.3')).toBe(true);
    expect(keeps(['F25D7.3', '', ''], 'f25d7')).toBe(false);
  });

  it('is found by a Gene ID only where the column holds Gene IDs', () => {
    expect(keeps(['x', 7157, ''], '7157')).toBe(true);
    expect(keeps(['x', '7157', ''], '7157')).toBe(true);
    // A row number, or a clone named by digits.
    expect(keeps(['7157', '', ''], '7157')).toBe(false);
  });

  it('is not found in a column that is no identifier', () => {
    expect(keeps(['x', '', 'TP53'], 'tp53')).toBe(false);
  });

  it('is not found in a row that is cut short', () => {
    expect(keeps([], 'tp53')).toBe(false);
    expect(keeps([null, null, null], 'null')).toBe(false);
  });
});

it('says which identifiers a row holds, and in which column', () => {
  const find = tokenFinder(COLUMNS, new Set(['tp53', '7157', 'wrap53']));
  expect(find(['TP53 /// WRAP53 /// BRCA1', 7157, 'TP53'])).toEqual([
    { position: 0, token: 'tp53' },
    { position: 0, token: 'wrap53' },
    { position: 1, token: '7157' },
  ]);
});

describe('a row that contains a text', () => {
  const keeps = (contains: string, ...cells: (string | number | null)[]) =>
    rowFilter(COLUMNS, { contains })(cells);

  it('is found in any cell, in part and whatever the case', () => {
    expect(keeps('rap5', 'WRAP53', '', '')).toBe(true);
    expect(keeps('rap5', 'TP53', '', 'wd repeat')).toBe(false);
    expect(keeps('KINASE', 'x', '', 'a kinase')).toBe(true);
    expect(keeps('71', 'x', 7157, '')).toBe(true);
  });

  it.each([
    ['a curly apostrophe', 'Crohn’s disease', "Crohn's disease"],
    ['curly quotes', 'the “long” form', 'the "long" form'],
    ['an en dash', 'HLA–DR', 'HLA-DR'],
    ['a minus sign', 'KO \u2212/\u2212', 'KO -/-'],
    ['a no-break space', `T${String.fromCodePoint(0xa0)}cell`, 'T cell'],
    ['doubled spaces', 'T  cell', 'T cell'],
    ['full-width letters', 'ＴＰ５３ variant', 'TP53 variant'],
    ['the other Unicode form of an accent', `Sjo${String.fromCodePoint(0x308)}gren`, 'Sjögren'],
    ['an accent', 'Ménétrier', 'Menetrier'],
  ])('is found with %s in the caller’s text or in the cell', (_what, pasted, plain) => {
    expect(keeps(pasted, 'x', '', `with ${plain}, twice`)).toBe(true);
    expect(keeps(plain, 'x', '', `with ${pasted}, twice`)).toBe(true);
    expect(keeps(pasted, 'x', '', `with ${pasted}, twice`)).toBe(true);
    expect(keeps(pasted, 'x', '', 'with another, twice')).toBe(false);
  });

  it('is in no row when it is an invisible character alone', () => {
    expect(keeps(String.fromCodePoint(0x200b), 'TP53', '', '')).toBe(false);
  });

  it('is taken as written, not as a pattern', () => {
    expect(keeps('a.c', 'abc', '', '')).toBe(false);
    expect(keeps('(1)', 'x (1)', '', '')).toBe(true);
  });
});

it('keeps a row that passes both a gene and a text', () => {
  const keeps = rowFilter(COLUMNS, { tokens: new Set(['tp53']), contains: 'tumor' });
  expect(keeps(['TP53', '', 'tumor protein'])).toBe(true);
  expect(keeps(['TP53', '', 'other'])).toBe(false);
  expect(keeps(['TP63', '', 'tumor protein'])).toBe(false);
});

it('keeps every row without a selection', () => {
  expect(rowFilter(COLUMNS, {})(['x'])).toBe(true);
});

it('keeps no row for a gene with no known identifier', () => {
  expect(rowFilter(COLUMNS, { tokens: new Set() })(['TP53'])).toBe(false);
});

describe('a row that names a microRNA', () => {
  const token = (input: string) => microRnaToken(readMicroRnaQuery(input) as MicroRnaQuery);
  const keeps = (cells: (string | number | null)[], input: string) =>
    rowFilter(COLUMNS, { tokens: new Set([token(input)]) })(cells);

  it('is found in any text column by the whole name, where only mir and miR differ by case', () => {
    expect(keeps(['', '', 'hsa-miR-21'], 'HSA-MIR-21-5P')).toBe(false);
    expect(keeps(['', '', 'HSA-MIR-21-5P'], 'hsa-miR-21-5p')).toBe(true);
    expect(keeps(['hsa-mir-21', '', ''], 'hsa-miR-21')).toBe(false);
    expect(keeps(['hsa-mir-21', '', ''], 'hsa-mir-21')).toBe(true);
    expect(keeps(['targets hsa-miR-21-5p', '', ''], 'hsa-miR-21-5p')).toBe(false);
  });

  it('is found by the name of a probe set', () => {
    expect(keeps(['hsa-miR-21-star_st', '', ''], 'hsa-miR-21*')).toBe(true);
    expect(keeps(['hp_hsa-mir-21_st', '', ''], 'hsa-mir-21')).toBe(true);
  });

  it('is found beside genes, each with the place of its column', () => {
    const find = tokenFinder(COLUMNS, new Set(['pten', token('mimat0000076')]));
    expect(find(['PTEN', 5728, 'hsa-miR-21-5p|MIMAT0000076'])).toMatchObject([
      { position: 0, token: 'pten' },
      { position: 2, token: token('MIMAT0000076') },
    ]);
  });

  it('is given as the row has it, and not in a column of numbers', () => {
    const numbers: TableColumn = { name: 'S1', role: 'number', type: 'number', missing: 0 };
    const find = microRnaFinder([...COLUMNS, numbers]);
    const cells = ['HSA-MIR-21-5P', 1, 'MI0000077', 5];
    expect(find(cells).map(({ position, text: written }) => [position, written])).toEqual([
      [0, 'HSA-MIR-21-5P'],
      [2, 'MI0000077'],
    ]);
  });
});
