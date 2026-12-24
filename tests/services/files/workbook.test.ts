/**
 * @fileoverview Tests for the rows of one sheet of a workbook, XLSX and XLS alike.
 * @module tests/services/files/workbook.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import type { SourceRow } from '@/services/files/table-shape.js';
import {
  openWorkbook,
  type WorkbookFormat,
  type WorkbookSheet,
  workbookFormat,
} from '@/services/files/workbook.js';
import { outcome, take } from '../../helpers/context.js';
import { type Sheets, xls, xlsx } from '../../helpers/workbooks.js';

const FORMATS: [WorkbookFormat, (sheets: Sheets) => Promise<Uint8Array>][] = [
  ['xlsx', xlsx],
  ['xls', async (sheets) => xls(sheets)],
];

const flat = (batches: SourceRow[][]) => batches.flat().map(({ line, cells }) => [line, ...cells]);
const rowsOf = async (sheet: WorkbookSheet) => flat(await take(sheet.rows()));

describe('the format', () => {
  it('is told by the first bytes', async () => {
    expect(workbookFormat(await xlsx({ a: [['x']] }))).toBe('xlsx');
    expect(workbookFormat(xls({ a: [['x']] }))).toBe('xls');
    expect(workbookFormat(Buffer.from('Gene\tS1\n'))).toBeUndefined();
    expect(workbookFormat(new Uint8Array([0x50]))).toBeUndefined();
  });
});

describe.each(FORMATS)('an %s workbook', (format, write) => {
  const open = async (sheets: Sheets, options = {}) =>
    openWorkbook(await write(sheets), format, options);

  const SHEETS: Sheets = {
    Counts: [
      ['Gene', 'S1'],
      ['TP53', 5],
    ],
    'S2 vs S1 ': [
      ['Gene', 'log2FC'],
      ['TP53', -1.5],
    ],
  };

  it('opens at its first sheet and names them all', async () => {
    const sheet = await open(SHEETS);
    expect(sheet).toMatchObject({ sheet: 'Counts', sheets: ['Counts', 'S2 vs S1 '] });
    expect(sheet).not.toHaveProperty('delimiter');
    expect(await rowsOf(sheet)).toEqual([
      [1, 'Gene', 'S1'],
      [2, 'TP53', 5],
    ]);
  });

  it.each(['S2 vs S1 ', 's2 VS s1', ' S2 vs S1'])('opens at the sheet named %j', async (name) => {
    const sheet = await open(SHEETS, { sheet: name });
    expect(sheet.sheet).toBe('S2 vs S1 ');
    expect((await rowsOf(sheet))[1]).toEqual([2, 'TP53', -1.5]);
  });

  it.each([
    ['a curly apostrophe', 'Crohn’s', "Crohn's"],
    ['an en dash', 'KO–WT', 'KO-WT'],
    ['a no-break space', `KO${String.fromCodePoint(0xa0)}WT`, 'KO WT'],
    ['doubled spaces', 'KO  WT', 'KO WT'],
    ['full-width letters', 'ＫＯ', 'KO'],
  ])('opens at a sheet whose name differs by %s, on either side', async (_what, pasted, plain) => {
    for (const [name, asked] of [
      [plain, pasted],
      [pasted, plain],
    ] as const) {
      const sheet = await open({ first: [['x']], [name]: [['y']] }, { sheet: asked });
      // The name comes back as the workbook has it.
      expect(sheet.sheet).toBe(name);
      expect(await rowsOf(sheet)).toEqual([[1, 'y']]);
    }
  });

  it('takes the exact name first, and guesses between no two that are alike', async () => {
    const sheets = { 'KO-WT': [['plain']], 'KO–WT': [['dash']] };
    expect((await open(sheets, { sheet: 'KO–WT' })).sheet).toBe('KO–WT');
    expect(await outcome(open(sheets, { sheet: 'ko-wt' }))).toMatchObject({
      data: { reason: 'unknown_sheet' },
    });
  });

  it('takes a name without its accents, but first the one that has those asked for', async () => {
    const sheets = { Gène: [['accent']], Gene: [['plain']], Contrôle: [['other']] };
    for (const [asked, name] of [
      ['controle', 'Contrôle'],
      ['GENE', 'Gene'],
      ['GÈNE', 'Gène'],
    ] as const) {
      expect((await open(sheets, { sheet: asked })).sheet, asked).toBe(name);
    }
    expect(await outcome(open(sheets, { sheet: 'gëne' }))).toMatchObject({
      data: { reason: 'unknown_sheet' },
    });
  });

  it('has no sheet of another name, and says which it has', async () => {
    expect(await outcome(open(SHEETS, { sheet: 'S2' }))).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: 'The workbook has no sheet "S2". Its sheets are "Counts", "S2 vs S1 ".',
      data: { reason: 'unknown_sheet', sheets: ['Counts', 'S2 vs S1 '] },
    });
  });

  it('gives numbers as numbers, and a gene name Excel made a date as its number', async () => {
    const sheet = await open({
      a: [
        ['Gene', 'S1', 'kept'],
        [{ date: 42430 }, 0.1, true],
        ['007', 1e-300, false],
      ],
    });
    expect(await rowsOf(sheet)).toEqual([
      [1, 'Gene', 'S1', 'kept'],
      [2, 42430, 0.1, 'TRUE'],
      [3, '007', 1e-300, 'FALSE'],
    ]);
  });

  it('leaves out empty rows and counts them, and keeps the place of an empty cell', async () => {
    const sheet = await open({ a: [['Gene', 'S1', 'S2'], [], [null, null], ['g1', null, 2]] });
    expect(await rowsOf(sheet)).toEqual([
      [1, 'Gene', 'S1', 'S2'],
      [4, 'g1', null, 2],
    ]);
  });

  it('gives the lines before the table as text', async () => {
    const sheet = await open({
      a: [
        ['# made with x'],
        ['#Gene', 'S1'],
        ['title', null, 'of the table'],
        ['Gene', 'S1'],
        ['g1', 1],
      ],
    });
    expect(sheet.comment).toEqual({ line: 2, cells: ['#Gene', 'S1'] });
    const [title, header] = sheet.leading;
    expect(title?.cells[0]).toBe('title');
    expect(header).toEqual({ line: 4, cells: ['Gene', 'S1'] });
    expect(sheet.textBefore(5, header)).toEqual([
      '# made with x',
      '#Gene\tS1',
      'title\t\tof the table',
    ]);
  });

  it('starts at the header row the caller names, a comment or not', async () => {
    const sheet = await open({ a: [['title'], ['#Gene', 'S1'], ['g1', 1]] }, { headerRow: 2 });
    expect(await rowsOf(sheet)).toEqual([
      [2, '#Gene', 'S1'],
      [3, 'g1', 1],
    ]);
    expect(sheet).not.toHaveProperty('comment');
  });

  it('has its table within the first 10,000 filled rows', async () => {
    const notes = Array.from({ length: 10_000 }, (_, index) => [`# ${index}`]);
    const rows = [
      ['Gene', 'S1'],
      ['g1', 1],
    ];
    const sheet = await open({ a: [...notes, ...rows] });
    expect(sheet.leading[0]).toEqual({ line: 10_001, cells: ['Gene', 'S1'] });
    expect(sheet.comment).toEqual({ line: 10_000, cells: ['# 9999'] });

    const tooFar = {
      code: JsonRpcErrorCode.ValidationError,
      message:
        'No table starts within the first 10,000 lines and 8 MB of the file. One further down cannot be read, with header_row or without.',
      data: { reason: 'failed' },
    };
    const long = { a: [['# first'], ...notes, ...rows] };
    expect(await outcome(open(long))).toMatchObject(tooFar);
    expect(await outcome(open(long, { headerRow: 10_002 }))).toMatchObject(tooFar);
  });

  it('has no rows in an empty sheet', async () => {
    const sheet = await open({ a: [] });
    expect(sheet.leading).toEqual([]);
    expect(await rowsOf(sheet)).toEqual([]);
  });

  it('gives every row of a long sheet, again on each call', async () => {
    const rows = Array.from({ length: 1203 }, (_, index) => [`gene ${index}`, index]);
    const sheet = await open({ a: [['Gene', 'S1'], ...rows] });
    expect(sheet.leading).toHaveLength(200);
    const all = await rowsOf(sheet);
    expect(all).toHaveLength(1204);
    expect(all.at(-1)).toEqual([1204, 'gene 1202', 1202]);
    expect(await rowsOf(sheet)).toEqual(all);
  });

  it.each([0.5, 0.99])(
    'fails when only %d of it is there, and never gives fewer rows',
    async (part) => {
      const rows = Array.from({ length: 900 }, (_, index) => [`gene ${index}`, index]);
      const bytes = await write({ a: rows });
      const cut = bytes.subarray(0, Math.floor(bytes.length * part));
      expect(await outcome(openWorkbook(cut, format, {}))).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        message: 'The workbook is damaged or uses a feature that cannot be read.',
        data: { reason: 'failed' },
      });
    },
  );
});

describe('a file that only looks like a workbook', () => {
  it('is a document when its compound file holds no workbook', async () => {
    const bytes = xls({ a: [['x']] }, { streamName: 'WordDocument' });
    expect(await outcome(openWorkbook(bytes, 'xls', {}))).toMatchObject({
      message:
        'This is an Office file without a readable workbook, such as a document or a workbook with a password.',
      data: { reason: 'unsupported_format' },
    });
  });

  it('is an archive when its ZIP directory lists no workbook', async () => {
    const bytes = await xlsx({ a: [['x']] });
    // The same length, so that the directory stays whole.
    const renamed = Buffer.from(bytes.toString('latin1').replaceAll('xl/', 'ab/'), 'latin1');
    expect(await outcome(openWorkbook(renamed, 'xlsx', {}))).toMatchObject({
      message: 'This is a ZIP archive without a workbook.',
      data: { reason: 'unsupported_format' },
    });
  });

  it('is damaged when its ZIP directory is not there', async () => {
    expect(
      await outcome(openWorkbook(Buffer.from('PK\u0003\u0004junk'), 'xlsx', {})),
    ).toMatchObject({
      message: 'The workbook is damaged or uses a feature that cannot be read.',
      data: { reason: 'failed' },
    });
  });

  it('is damaged when its workbook part is not one', async () => {
    const bytes = await xlsx({ a: [['x']] });
    const renamed = Buffer.from(
      bytes.toString('latin1').replaceAll('xl/workbook.xml', 'xl/w0rkb00k.xml'),
      'latin1',
    );
    expect(await outcome(openWorkbook(renamed, 'xlsx', {}))).toMatchObject({
      data: { reason: 'failed' },
      cause: expect.any(Error),
    });
  });
});

it('refuses a workbook over 400 MB unpacked by what its directory states, before unpacking any', async () => {
  const bytes = await xlsx({ a: [['x']] });
  let entries = 0;
  for (
    let at = bytes.indexOf('PK\u0001\u0002');
    at >= 0;
    at = bytes.indexOf('PK\u0001\u0002', at + 4)
  ) {
    bytes.writeUInt32LE(100 * 2 ** 20, at + 24);
    entries++;
  }
  expect(entries).toBeGreaterThan(4);
  expect(await outcome(openWorkbook(bytes, 'xlsx', {}))).toMatchObject({
    message: `The workbook unpacks to ${entries * 100} MB, and the limit is 400 MB.`,
    data: { reason: 'too_large' },
  });
});
