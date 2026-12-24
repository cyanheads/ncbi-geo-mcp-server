/**
 * @fileoverview Tests for what a ZIP archive's directory says before anything is unpacked.
 * @module tests/services/files/zip-directory.test
 */

import { describe, expect, it } from 'vitest';
import { readZipDirectory } from '@/services/files/zip-directory.js';
import { xlsx } from '../../helpers/workbooks.js';

interface Entry {
  name: string;
  packed: number;
  /** Kept in the 64-bit field when it does not fit in 32. */
  size: number;
}

const MAX_32 = 0xffffffff;

/** An archive that is only its directory, since nothing else is read. */
function directoryOf(entries: readonly Entry[], { comment = '', isZip64 = false } = {}): Buffer {
  const listed = entries.map(({ name, packed, size }) => {
    const isLong = size >= MAX_32;
    const extra = Buffer.alloc(isLong ? 4 + 2 + 12 : 0);
    if (isLong) {
      // A field of another kind comes first, as archives have them.
      extra.writeUInt16LE(0x5455, 0);
      extra.writeUInt16LE(2, 2);
      extra.writeUInt16LE(1, 6);
      extra.writeUInt16LE(8, 8);
      extra.writeBigUInt64LE(BigInt(size), 10);
    }
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt32LE(packed, 20);
    head.writeUInt32LE(isLong ? MAX_32 : size, 24);
    head.writeUInt16LE(Buffer.byteLength(name), 28);
    head.writeUInt16LE(extra.length, 30);
    head.writeUInt16LE(3, 32);
    return Buffer.concat([head, Buffer.from(name), extra, Buffer.from('abc')]);
  });
  const before = Buffer.from('the files themselves');
  const list = Buffer.concat(listed);

  const end64 = Buffer.alloc(56);
  end64.writeUInt32LE(0x06064b50, 0);
  end64.writeBigUInt64LE(BigInt(entries.length), 32);
  end64.writeBigUInt64LE(BigInt(before.length), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(before.length + list.length), 8);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(isZip64 ? 0xffff : entries.length, 10);
  end.writeUInt32LE(isZip64 ? MAX_32 : before.length, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([
    before,
    list,
    ...(isZip64 ? [end64, locator] : []),
    end,
    Buffer.from(comment),
  ]);
}

const ENTRIES = [
  { name: 'xl/workbook.xml', packed: 10, size: 100 },
  { name: 'xl/worksheets/é.xml', packed: 200, size: 5000 },
];

it('lists the entries and adds up what they unpack to', () => {
  expect(readZipDirectory(directoryOf(ENTRIES))).toEqual({
    names: ['xl/workbook.xml', 'xl/worksheets/é.xml'],
    unpackedBytes: 5100,
  });
});

it('finds the directory before a comment', () => {
  const bytes = directoryOf(ENTRIES, { comment: 'made by hand '.repeat(50) });
  expect(readZipDirectory(bytes)?.names).toHaveLength(2);
});

it('reads one whose place and count are kept in 64 bits', () => {
  expect(readZipDirectory(directoryOf(ENTRIES, { isZip64: true }))?.unpackedBytes).toBe(5100);
});

it('reads a size kept in 64 bits', () => {
  const entries = [...ENTRIES, { name: 'xl/big.xml', packed: 9, size: 6_000_000_000 }];
  expect(readZipDirectory(directoryOf(entries))?.unpackedBytes).toBe(6_000_005_100);
});

it('counts an entry that states no size as the most its bytes can hold', () => {
  const entries = [{ name: 'xl/a.xml', packed: 1000, size: 0 }];
  expect(readZipDirectory(directoryOf(entries))?.unpackedBytes).toBe(1_032_000);
  // A folder holds nothing.
  expect(readZipDirectory(directoryOf([{ name: 'xl/', packed: 0, size: 0 }]))?.unpackedBytes).toBe(
    0,
  );
});

it('reads a real workbook', async () => {
  const directory = readZipDirectory(await xlsx({ Counts: [['Gene', 'S1']] }));
  expect(directory?.names).toEqual(
    expect.arrayContaining(['[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']),
  );
  expect(directory?.unpackedBytes).toBeGreaterThan(1000);
});

describe('is undefined for', () => {
  it('a file cut short, or too small to have one', () => {
    const bytes = directoryOf(ENTRIES);
    expect(readZipDirectory(bytes.subarray(0, bytes.length - 10))).toBeUndefined();
    expect(readZipDirectory(new Uint8Array(4))).toBeUndefined();
    expect(readZipDirectory(new Uint8Array())).toBeUndefined();
  });

  it('a directory that is not where the end record says', () => {
    const bytes = directoryOf(ENTRIES);
    bytes.writeUInt32LE(3, bytes.length - 6);
    expect(readZipDirectory(bytes)).toBeUndefined();
    bytes.writeUInt32LE(1_000_000, bytes.length - 6);
    expect(readZipDirectory(bytes)).toBeUndefined();
  });

  it('a directory that claims more entries than it has', () => {
    const bytes = directoryOf(ENTRIES);
    bytes.writeUInt16LE(9, bytes.length - 12);
    expect(readZipDirectory(bytes)).toBeUndefined();
  });
});
