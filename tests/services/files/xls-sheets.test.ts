/**
 * @fileoverview Tests for the sheet names of an XLS workbook.
 * @module tests/services/files/xls-sheets.test
 */

import { describe, expect, it } from 'vitest';
import { xlsSheetNames } from '@/services/files/xls-sheets.js';
import { type Sheets, xls } from '../../helpers/workbooks.js';

const ROWS = [
  ['Gene', 'S1'],
  ['TP53', 5],
];
/** Enough rows that the workbook's stream is not kept in small sectors. */
const MANY_ROWS = Array.from({ length: 900 }, (_, index) => [`gene ${index}`, index]);

describe('the names of the sheets', () => {
  it.each([
    ['a small workbook', ROWS],
    ['a large one', MANY_ROWS],
  ])('come in order from %s', (_name, rows) => {
    const bytes = xls({ Counts: rows, 'S1 vs S2': [], 'Read me': [['x']] });
    expect(xlsSheetNames(bytes)).toEqual(['Counts', 'S1 vs S2', 'Read me']);
  });

  it('can be in any script', () => {
    expect(xlsSheetNames(xls({ 'Tabelle für µM': ROWS, 数据: ROWS }))).toEqual([
      'Tabelle für µM',
      '数据',
    ]);
  });

  it('come from Excel 95 too, in its own code page', () => {
    const sheets: Sheets = { Лист1: ROWS, Counts: MANY_ROWS };
    expect(xlsSheetNames(xls(sheets, { biff: 5, codepage: 1251 }))).toEqual(['Лист1', 'Counts']);
    expect(xlsSheetNames(xls({ Größe: ROWS }, { biff: 5 }))).toEqual(['Größe']);
  });
});

describe('a file without a readable workbook has no names', () => {
  it('when it is a document, which is stored in the same kind of file', () => {
    expect(xlsSheetNames(xls({ Counts: ROWS }, { streamName: 'WordDocument' }))).toBeUndefined();
  });

  it('when it is cut short', () => {
    const bytes = xls({ Counts: ROWS });
    expect(xlsSheetNames(bytes.subarray(0, 100))).toBeUndefined();
    expect(xlsSheetNames(bytes.subarray(0, 600))).toBeUndefined();
  });

  it('when its header states a sector size the format does not have', () => {
    const bytes = xls({ Counts: ROWS });
    bytes.writeUInt16LE(31, 30);
    expect(xlsSheetNames(bytes)).toBeUndefined();
  });
});

it('ends on a sector chained to itself', () => {
  const bytes = xls({ Counts: MANY_ROWS });
  // The directory is the second sector, and its place in the table says which follows.
  bytes.writeUInt32LE(1, 512 + 4);
  expect(xlsSheetNames(bytes)).toEqual(['Counts']);
});
