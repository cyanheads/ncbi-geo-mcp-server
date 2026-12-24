/**
 * @fileoverview Tests for the rows of a delimited text file: encodings, line endings, delimiters, quotes, and comment lines.
 * @module tests/services/files/text-table.test
 */

import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { SourceRow } from '@/services/files/table-shape.js';
import {
  openText,
  startsComment,
  type TextEncoding,
  textEncoding,
} from '@/services/files/text-table.js';
import { outcome, take } from '../../helpers/context.js';
import { fixtureText, lines } from '../../helpers/fixtures.js';

interface ReadOptions {
  chunkBytes?: number;
  encoding?: TextEncoding;
  headerRow?: number;
}

const open = (
  content: string | Uint8Array,
  { chunkBytes = 64 * 1024, encoding = 'utf-8', headerRow }: ReadOptions = {},
) => {
  const bytes = Buffer.from(content as string);
  async function* chunks() {
    for (let at = 0; at < bytes.length; at += chunkBytes) yield bytes.subarray(at, at + chunkBytes);
  }
  return openText(chunks, encoding, headerRow);
};

const flat = (batches: SourceRow[][]) => batches.flat().map(({ line, cells }) => [line, ...cells]);

/** Every row of a text as `[line, ...cells]`. */
async function read(content: string | Uint8Array, options: ReadOptions = {}) {
  const source = await open(content, options);
  return flat(await take(source.rows()));
}

const table = (count: number, row: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => row(index));

describe('the encoding', () => {
  it.each([
    [[0xff, 0xfe, 0x47, 0x00], 'utf-16le'],
    [[0xfe, 0xff, 0x00, 0x47], 'utf-16be'],
    [[0x47, 0x65], 'utf-8'],
    [[0xef, 0xbb, 0xbf, 0x47], 'utf-8'],
    [[0x47, 0x00, 0x04], undefined],
  ])('of a file that starts with %j is %s', (head, encoding) => {
    expect(textEncoding(new Uint8Array(head))).toBe(encoding);
  });

  it('drops a byte-order mark', async () => {
    const mark = String.fromCodePoint(0xfeff);
    expect(await read(`${mark}Gene,S1\ng1,5\n`)).toEqual([
      [1, 'Gene', 'S1'],
      [2, 'g1', '5'],
    ]);
  });

  it('reads UTF-16 of either order, whatever chunk a character is cut by', async () => {
    const little = Buffer.from(`${String.fromCodePoint(0xfeff)}Gene\tS1\r\ngé\t5\r\n`, 'utf16le');
    const big = Buffer.from(little).swap16();
    const rows = [
      [1, 'Gene', 'S1'],
      [2, 'gé', '5'],
    ];
    expect(await read(little, { encoding: 'utf-16le', chunkBytes: 3 })).toEqual(rows);
    expect(await read(big, { encoding: 'utf-16be', chunkBytes: 5 })).toEqual(rows);
  });

  it('fails on a byte that is not UTF-8, so that the file can be read as Windows-1252', async () => {
    const bytes = Buffer.concat([
      Buffer.from('Gene\tS1\n5'),
      Buffer.from([0xb5]),
      Buffer.from('M\t1\n'),
    ]);
    await expect(read(bytes)).rejects.toBeInstanceOf(TypeError);
    expect(await read(bytes, { encoding: 'windows-1252' })).toEqual([
      [1, 'Gene', 'S1'],
      [2, '5µM', '1'],
    ]);
  });
});

describe('line endings', () => {
  it.each([
    ['a line feed', 'Gene,S1\ng1,1\ng2,2\n'],
    ['both', 'Gene,S1\r\ng1,1\r\ng2,2\r\n'],
    ['a carriage return, as old Mac programs write', 'Gene,S1\rg1,1\rg2,2\r'],
    ['none after the last line', 'Gene,S1\ng1,1\ng2,2'],
    ['a carriage return and nothing after the last line', 'Gene,S1\rg1,1\rg2,2'],
    ['a carriage return alone after the last line', 'Gene,S1\r\ng1,1\r\ng2,2\r'],
  ])('can be %s, in chunks of any size', async (_name, text) => {
    for (const chunkBytes of [1, 2, 3, 7, 8, 9, 100]) {
      expect(await read(text, { chunkBytes })).toEqual([
        [1, 'Gene', 'S1'],
        [2, 'g1', '1'],
        [3, 'g2', '2'],
      ]);
    }
  });

  it('leave out blank lines and count them', async () => {
    expect(await read('Gene\tS1\n\ng1\t1\n\t\n  \ng2\t2\n\n')).toEqual([
      [1, 'Gene', 'S1'],
      [3, 'g1', '1'],
      [6, 'g2', '2'],
    ]);
  });
});

describe('the delimiter', () => {
  it.each([
    ['\t', 'Gene\tS1, a\tS2, b\ng1\t1\t2\ng2\t3\t4\n'],
    [',', 'Gene,S1,S2\ng1,1,2\n'],
    [';', 'Gene;S1;S2\ng1;1,5;2\ng2;3;4,5\n'],
    [' ', 'Gene   S1   S2\ng1     1    2\n  g2   30   4\n'],
  ])('is %j when it gives the steadiest lines', async (delimiter, text) => {
    const source = await open(text);
    expect(source.delimiter).toBe(delimiter);
    expect(source.leading.every(({ cells }) => cells.length === 3)).toBe(true);
  });

  it('is the first of tab, comma, semicolon, and space when several are as steady', async () => {
    expect((await open('a b\tc d\n1 2\t3 4\n')).delimiter).toBe('\t');
    expect((await open('a;b,c;d\n1;2,3;4\n')).delimiter).toBe(',');
  });

  it('is absent for one column', async () => {
    const source = await open('AAAC-1\nAAAG-1\n');
    expect(source).not.toHaveProperty('delimiter');
    expect(flat(await take(source.rows()))).toEqual([
      [1, 'AAAC-1'],
      [2, 'AAAG-1'],
    ]);
  });

  // GSE194020's table of twelve columns is written so, which is how R's write.table does it unless told otherwise.
  it.each(['\t', ',', ';'])(
    'is %j where R quotes the names and leaves the header one cell short',
    async (delimiter) => {
      const text = lines(
        ['"S1"', '"S2"'].join(delimiter),
        ['"g1"', '1', '2'].join(delimiter),
        ['"g2"', '3', '4'].join(delimiter),
      );
      expect((await open(text)).delimiter).toBe(delimiter);
      expect(await read(text)).toEqual([
        [1, 'S1', 'S2'],
        [2, 'g1', '1', '2'],
        [3, 'g2', '3', '4'],
      ]);
    },
  );

  it('is the tab where every name has a space and the header is one cell short', async () => {
    const text = 'liver 1\tliver 2\ng 1\t1\t2\ng 2\t3\t4\n';
    expect((await open(text)).delimiter).toBe('\t');
  });

  it('parts cells aligned with spaces, and keeps the spaces in quotes', async () => {
    expect(await read('"S1" "S2"\n"g 1" 1 2\n"g ""2""" 3 4\n')).toEqual([
      [1, 'S1', 'S2'],
      [2, 'g 1', '1', '2'],
      [3, 'g "2"', '3', '4'],
    ]);
  });
});

describe('cells', () => {
  it('are returned as written, spaces and empty ones included', async () => {
    expect(await read('Gene\tNote\tS1\ng1\t a \t007\ng2\t\t1.50\n')).toEqual([
      [1, 'Gene', 'Note', 'S1'],
      [2, 'g1', ' a ', '007'],
      [3, 'g2', '', '1.50'],
    ]);
  });

  it('in quotes can hold the delimiter and a doubled quote', async () => {
    expect(await read('"Gene","Note","S1"\n"g1","a, ""b""",1\n')).toEqual([
      [1, 'Gene', 'Note', 'S1'],
      [2, 'g1', 'a, "b"', '1'],
    ]);
  });

  it('in quotes can hold line breaks, and the lines after keep their numbers', async () => {
    const text = '"Gene","log2\nFC","S1"\n"g1","a, b\n\nc",1\ng2,x,2\n';
    for (const chunkBytes of [1, 5, 1000]) {
      expect(await read(text, { chunkBytes })).toEqual([
        [1, 'Gene', 'log2\nFC', 'S1'],
        [3, 'g1', 'a, b\n\nc', '1'],
        [6, 'g2', 'x', '2'],
      ]);
    }
  });

  it('keep a quote that opens nothing', async () => {
    expect(await read('Gene,Note,S1\ng1,5" UTR,1\ng2,3" and 5",2\n')).toEqual([
      [1, 'Gene', 'Note', 'S1'],
      [2, 'g1', '5" UTR', '1'],
      [3, 'g2', '3" and 5"', '2'],
    ]);
  });
});

describe('a stray quote', () => {
  const rows = (strays: readonly number[], delimiter: string) =>
    lines(
      ['Gene', 'Note', 'S1'].join(delimiter),
      ...table(600, (n) => [`g${n}`, strays.includes(n) ? '"bad' : 'ok', `${n}`].join(delimiter)),
    );

  it.each([
    ['one, in a tab file', [5], '\t'],
    ['one, in a comma file', [5], ','],
    ['one on the last row', [599], '\t'],
    ['two near each other, in a tab file', [5, 9], '\t'],
    ['two near each other, in a comma file', [5, 9], ','],
    ['two far apart', [5, 400], ','],
  ])('swallows no row: %s', async (_name, strays, delimiter) => {
    for (const chunkBytes of [97, 64 * 1024]) {
      const found = await read(rows(strays, delimiter), { chunkBytes });
      expect(found).toHaveLength(601);
      expect(found[300]).toEqual([301, 'g299', 'ok', '299']);
      expect(found.at(-1)?.[0]).toBe(601);
      expect(found[7]).toEqual([8, 'g6', 'ok', '6']);
    }
  });

  it('is a character of its cell when no quote ends it within 100 lines', async () => {
    const text = lines('Gene,S1', `"a`, ...table(120, (n) => `g${n},${n}`), 'b",1');
    const found = await read(text);
    expect(found).toHaveLength(123);
    expect(found[2]).toEqual([3, 'g0', '0']);
  });
});

describe('comment lines before the table', () => {
  it.each(['# Program:featureCounts', '!Series_title', '  #x', '"#x"', '"!Series_title"'])(
    'start with %j',
    (text) => {
      expect(startsComment(text)).toBe(true);
    },
  );

  it('are no rows, and the last of them is kept apart, split as the rows are', async () => {
    const source = await open('##fileformat\n\n#chrom\tstart\nchr1\t5\nchr2\t6\n');
    expect(source.comment).toEqual({ line: 3, cells: ['#chrom', 'start'] });
    expect(source.leading[0]).toEqual({ line: 4, cells: ['chr1', '5'] });
    expect(source.textBefore(4, undefined)).toEqual(['##fileformat', '#chrom\tstart']);
  });

  it('are rows when the file holds nothing else', async () => {
    const source = await open('#a\n#b\n');
    expect(source.leading.map(({ cells }) => cells)).toEqual([['#a'], ['#b']]);
    expect(source).not.toHaveProperty('comment');
  });

  it('are left where they stand once the table has begun', async () => {
    expect(await read('Gene\tS1\n#1\t5\n')).toEqual([
      [1, 'Gene', 'S1'],
      [2, '#1', '5'],
    ]);
  });

  it('can be longer than what is read to find the header', async () => {
    const source = await open(lines(...table(500, (n) => `# note ${n}`), 'Gene\tS1', 'g1\t5'), {
      chunkBytes: 50,
    });
    expect(source.leading).toEqual([
      { line: 501, cells: ['Gene', 'S1'] },
      { line: 502, cells: ['g1', '5'] },
    ]);
  });

  it('come from a real featureCounts file', async () => {
    const source = await open(fixtureText('files/featurecounts.txt'));
    expect(source.textBefore(3, source.leading[0])).toEqual([
      expect.stringMatching(/^# Program:featureCounts v2\.0\.0;/),
    ]);
    expect(source.leading[0]?.cells.slice(0, 7)).toEqual([
      'Geneid',
      'Chr',
      'Start',
      'End',
      'Strand',
      'Length',
      'WT1',
    ]);
  });
});

describe('a line of more cells than a table can have', () => {
  const MOST = 50_000;

  it.each([
    ['tabs', 'a\t'],
    ['spaces', 'a '],
    ['tabs between quoted cells', '"a"\t'],
    ['commas between quoted cells', '"a",'],
    ['spaces between quoted cells', '"a" '],
  ])('is split no further than needed to tell, by %s', async (_case, unit) => {
    const wide = unit.repeat(200_000);
    for (const text of [`${wide}\nb\n`, `"open\n${wide}\nclosed"\n${wide}\n`]) {
      const source = await open(text);
      const widths = source.leading.map(({ cells }) => cells.length);
      expect(Math.max(...widths)).toBe(MOST + 1);
    }
  });

  it('is none when quotes hold what would part them', async () => {
    const list = Array.from({ length: MOST + 10 }, (_, n) => `c${n}`).join(',');
    const source = await open(`Cluster,Cells,n\nk1,"${list}",5\nk2,"a,b",6\n`);
    expect(source.leading.map(({ cells }) => cells.length)).toEqual([3, 3, 3]);
    expect(source.leading[1]?.cells[1]).toBe(list);
  });
});

it('lets other calls run while the lines of one chunk are read', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const text = lines('Gene\tS1', ...table(20_000, (n) => `g${n}\t${n}`));
  const source = await open(text, { chunkBytes: 1_000_000 });
  let isServed = false;
  setImmediate(() => {
    isServed = true;
  });
  let rows = 0;
  for await (const batch of source.rows()) {
    if (isServed) break;
    rows += batch.length;
    vi.setSystemTime(Date.now() + 30);
  }
  expect(rows).toBeLessThan(5_000);
});

describe('a long line', () => {
  const MOST = 5_000_000;
  const tooLarge = {
    message:
      'A line with quotes in it has more than 5 million characters, the most this server reads.',
    data: { reason: 'too_large' },
  };

  it('is too large with quotes in it, among the first rows and further down', async () => {
    const long = `"${'x'.repeat(MOST)}"\t1`;
    expect(await outcome(open(`Gene\tS1\n${long}\n`))).toMatchObject(tooLarge);
    const below = [...table(300, (n) => `g${n}\t${n}`), long, 'g301\t5'];
    const source = await open(lines('Gene\tS1', ...below));
    expect(await outcome(take(source.rows()))).toMatchObject(tooLarge);
  });

  it('is read whole up to that, and without quotes at any length', async () => {
    const list = 'c1,'.repeat(300_000);
    const quoted = await read(`Cluster,Cells,n\nk1,"${list}",5\nk2,"a,b",6\n`);
    expect(quoted).toEqual([
      [1, 'Cluster', 'Cells', 'n'],
      [2, 'k1', list, '5'],
      [3, 'k2', 'a,b', '6'],
    ]);
    const plain = 'x'.repeat(MOST + 1);
    expect(await read(`Gene\tS1\ng1\t${plain}\n`)).toEqual([
      [1, 'Gene', 'S1'],
      [2, 'g1', plain],
    ]);
  });

  it('is not joined to the next by a quote when the cell would be longer', async () => {
    const first = 'x'.repeat(MOST / 2);
    const second = 'y'.repeat(MOST / 2);
    expect(await read(lines('Gene\tS1', 'g1\t"a', first, second, 'b"', 'g2\t5'))).toEqual([
      [1, 'Gene', 'S1'],
      [2, 'g1', '"a'],
      [3, first],
      [4, second],
      [5, 'b"'],
      [6, 'g2', '5'],
    ]);
  });
});

describe('how far down a table can start', () => {
  const TOO_FAR = {
    message:
      'No table starts within the first 10,000 lines and 8 MB of the file. One further down cannot be read, with header_row or without.',
    data: { reason: 'failed' },
  };
  const under = (before: string) => lines(before, 'Gene\tS1', 'g1\t5');

  /** Opens a text that goes on for `chunks` more chunks of `more`, and counts those that were read. */
  async function openLong(text: string, more: string, chunks: number, headerRow?: number) {
    let read = 0;
    async function* bytes() {
      yield Buffer.from(text);
      for (; read < chunks; read++) yield Buffer.from(more);
    }
    return { opened: await outcome(openText(bytes, 'utf-8', headerRow)), read };
  }

  it('is 10,000 lines, blank ones and comments alike', async () => {
    const before = table(10_000, (n) => (n % 2 ? '' : `# ${n}`)).join('\n');
    const source = await open(under(before));
    expect(source.leading[0]).toEqual({ line: 10_001, cells: ['Gene', 'S1'] });
    expect(source.comment).toEqual({ line: 9999, cells: ['# 9998'] });
    expect(await outcome(open(under(`#\n${before}`)))).toMatchObject(TOO_FAR);
  });

  it('is 8 MB, in however few lines', async () => {
    const wide = `#${'x'.repeat(2 ** 21 - 1)}`;
    const source = await open(under([wide, wide, wide, wide].join('\n')));
    expect(source.leading[0]).toEqual({ line: 5, cells: ['Gene', 'S1'] });
    expect(await outcome(open(under([wide, wide, wide, wide, '#'].join('\n'))))).toMatchObject(
      TOO_FAR,
    );
  });

  it.each([
    ['blank lines', '\n'],
    ['comments', '#\n'],
  ])('ends the search in a file of nothing but %s', async (_case, unit) => {
    const { opened, read } = await openLong(unit, unit.repeat(1000), 5000);
    expect(opened).toMatchObject(TOO_FAR);
    expect(read).toBeLessThanOrEqual(10);
  });

  it('holds for a header row the caller names, whatever the lines above it are', async () => {
    const rows = table(12_000, (n) => `g${n}\t${n}`);
    const source = await open(lines(...rows), { headerRow: 10_001 });
    expect(source.leading[0]).toEqual({ line: 10_001, cells: ['g10000', '10000'] });
    expect(source.textBefore(10_002, source.leading[0])).toHaveLength(10_000);
    expect(await outcome(open(lines(...rows), { headerRow: 10_002 }))).toMatchObject(TOO_FAR);

    const { opened, read } = await openLong('g\t1\n', 'g\t1\n'.repeat(1000), 5000, 4_000_000);
    expect(opened).toMatchObject(TOO_FAR);
    expect(read).toBeLessThanOrEqual(10);
  });
});

describe('a header row the caller names', () => {
  const text = 'title\n\n#Gene\tS1\ng1\t5\n';

  it('is the first row, even when it is a comment line', async () => {
    const source = await open(text, { headerRow: 3 });
    expect(source.leading[0]).toEqual({ line: 3, cells: ['#Gene', 'S1'] });
    expect(source.textBefore(4, source.leading[0])).toEqual(['title']);
  });

  it('keeps every line when it is 0', async () => {
    expect(await read(text, { headerRow: 0 })).toEqual([
      [1, 'title'],
      [3, '#Gene', 'S1'],
      [4, 'g1', '5'],
    ]);
  });

  it('past the end leaves no row', async () => {
    const source = await open(text, { headerRow: 40 });
    expect(source.leading).toEqual([]);
    expect(flat(await take(source.rows()))).toEqual([]);
  });
});

it('gives the text before a line without the lines of a header that spans several', async () => {
  const source = await open('Table 1\n"Gene","log2\nFC"\ng1,5\n');
  const [, header] = source.leading;
  expect(header).toEqual({ line: 2, cells: ['Gene', 'log2\nFC'] });
  expect(source.textBefore(4, header)).toEqual(['Table 1']);
});

it('gives every row again on each call', async () => {
  const source = await open(lines('Gene\tS1', ...table(1000, (n) => `g${n}\t${n}`)), {
    chunkBytes: 113,
  });
  const first = flat(await take(source.rows()));
  expect(first).toHaveLength(1001);
  expect(first.at(-1)).toEqual([1001, 'g999', '999']);
  expect(flat(await take(source.rows()))).toEqual(first);
});
