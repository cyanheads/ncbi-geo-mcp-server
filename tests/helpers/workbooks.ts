/**
 * @fileoverview Workbooks for tests: XLSX through `hucre`, and XLS, which nothing we use can write, record by record.
 *
 * ```ts
 * const bytes = await xlsx({ Counts: [['Gene', 'S1'], ['TP53', 5]], Notes: [['made by hand']] });
 * const old = xls({ Counts: [['Gene', 'S1'], ['TP53', 5], [{ date: 42430 }, 7]] });
 * const older = xls({ Лист1: [['Gene', 'S1']] }, { biff: 5, codepage: 1251 });
 * ```
 *
 * An XLS workbook is a stream of records in a compound file: a header, sectors of 512 bytes, and tables that chain
 * them. A stream under 4,096 bytes goes to sectors of 64 bytes, as Excel does it, so a small workbook tests that path
 * and one with many rows the other.
 * @module tests/helpers/workbooks
 */

import { writeXlsx } from 'hucre/xlsx';

/** `{ date }` is a number with a date format, as Excel keeps a gene name it took for a date. */
export type WorkbookCell = string | number | boolean | null | { date: number };

export type Sheets = Record<string, readonly (readonly WorkbookCell[])[]>;

const isDate = (cell: WorkbookCell): cell is { date: number } =>
  typeof cell === 'object' && cell !== null;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Excel's day 25,569 is the first of 1970. */
const dateOf = (serial: number) => new Date((serial - 25_569) * DAY_MS);

export async function xlsx(sheets: Sheets): Promise<Buffer<ArrayBuffer>> {
  const written = await writeXlsx({
    sheets: Object.entries(sheets).map(([name, rows]) => ({
      name,
      rows: rows.map((cells) => cells.map((cell) => (isDate(cell) ? dateOf(cell.date) : cell))),
    })),
  });
  return Buffer.from(written);
}

const u8 = (...values: number[]) => Buffer.from(values);
const u16 = (...values: number[]) => {
  const bytes = Buffer.alloc(2 * values.length);
  values.forEach((value, index) => {
    bytes.writeUInt16LE(value, 2 * index);
  });
  return bytes;
};
const u32 = (...values: number[]) => {
  const bytes = Buffer.alloc(4 * values.length);
  values.forEach((value, index) => {
    bytes.writeUInt32LE(value, 4 * index);
  });
  return bytes;
};
const f64 = (value: number) => {
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleLE(value);
  return bytes;
};

const record = (type: number, ...data: Buffer[]) => {
  const body = Buffer.concat(data);
  return Buffer.concat([u16(type, body.length), body]);
};

export interface XlsOptions {
  /** 8 is Excel 97 to 2003, 5 is Excel 5 and 95. */
  biff?: 5 | 8;
  /** Of the text of a BIFF5 workbook. Only 1251 and 1252 are written. */
  codepage?: 1251 | 1252;
  /** What the compound file calls its stream. Another name makes a file without a workbook, as a document is. */
  streamName?: string;
}

/** One byte for each character of Windows-1251 or 1252, by asking the decoder about all of them. */
function toCodepage(text: string, codepage: number): Buffer {
  const all = new TextDecoder(`windows-${codepage}`).decode(
    Uint8Array.from({ length: 256 }, (_, byte) => byte),
  );
  return Buffer.from([...text].map((character) => all.indexOf(character)));
}

/** The workbook's stream: a first part that lists the sheets, then one part for each. */
function workbookStream(sheets: Sheets, { biff = 8, codepage = 1252 }: XlsOptions): Buffer {
  const isNew = biff === 8;
  const version = isNew ? 0x0600 : 0x0500;
  const start = (kind: number) =>
    record(0x0809, u16(version, kind, 0, 0), ...(isNew ? [u32(0, 0)] : []));
  const end = record(0x000a);

  /** A text with its length in `lengthOf`, in one byte a character where that fits. */
  const text = (value: string, lengthOf: (length: number) => Buffer) => {
    if (!isNew) return Buffer.concat([lengthOf(value.length), toCodepage(value, codepage)]);
    const isNarrow = [...value].every((character) => (character.codePointAt(0) ?? 0) < 256);
    return Buffer.concat([
      lengthOf(value.length),
      u8(isNarrow ? 0 : 1),
      Buffer.from(value, isNarrow ? 'latin1' : 'utf16le'),
    ]);
  };

  const parts = Object.values(sheets).map((rows) => {
    const cells = rows.flatMap((row, index) =>
      row.flatMap((cell, column) => {
        if (cell === null) return [];
        const place = u16(index, column, isDate(cell) ? 1 : 0);
        if (isDate(cell)) return record(0x0203, place, f64(cell.date));
        if (typeof cell === 'number') return record(0x0203, place, f64(cell));
        if (typeof cell === 'boolean') return record(0x0205, place, u8(cell ? 1 : 0, 0));
        return record(0x0204, place, text(cell, u16));
      }),
    );
    return Buffer.concat([start(0x0010), ...cells, end]);
  });

  /** The first part, once it is known where each sheet starts. */
  const first = (offsets: readonly number[]) =>
    Buffer.concat([
      start(0x0005),
      record(0x0042, u16(isNew ? 1200 : codepage)),
      // Two cell formats: plain, and the built-in date format 14.
      ...[0, 14].map((format) => record(0x00e0, u16(0, format), Buffer.alloc(16))),
      ...Object.keys(sheets).map((name, index) =>
        record(0x0085, u32(offsets[index] ?? 0), u16(0), text(name, u8)),
      ),
      end,
    ]);
  let at = first([]).length;
  const offsets = parts.map((part) => {
    at += part.length;
    return at - part.length;
  });
  return Buffer.concat([first(offsets), ...parts]);
}

const SECTOR = 512;
const SMALL_SECTOR = 64;
const FREE = 0xffffffff;
const END_OF_CHAIN = 0xfffffffe;
const TABLE = 0xfffffffd;

const padded = (bytes: Buffer, size: number) =>
  Buffer.concat([bytes, Buffer.alloc((size - (bytes.length % size)) % size)]);

/** A chain over sectors that lie side by side from `first` on. */
const chain = (first: number, count: number) =>
  Array.from({ length: count }, (_, index) =>
    index === count - 1 ? END_OF_CHAIN : first + index + 1,
  );

function directoryEntry(name: string, kind: number, child: number, first: number, length: number) {
  const entry = Buffer.alloc(128);
  entry.write(name, 0, 'utf16le');
  entry.writeUInt16LE(2 * (name.length + 1), 64);
  entry.writeUInt8(kind, 66);
  entry.writeUInt8(1, 67);
  for (const [at, value] of [
    [68, FREE],
    [72, FREE],
    [76, child],
    [116, first],
    [120, length],
  ] as const) {
    entry.writeUInt32LE(value, at);
  }
  return entry;
}

/** A compound file that holds one stream. */
function compoundFile(name: string, stream: Buffer): Buffer<ArrayBuffer> {
  const isSmall = stream.length < 4096;
  const smallSectors = isSmall ? Math.ceil(stream.length / SMALL_SECTOR) : 0;
  const content = padded(isSmall ? padded(stream, SMALL_SECTOR) : stream, SECTOR);
  const contentSectors = content.length / SECTOR;

  // In this order: the table of chains, the directory, the table of small chains when there is one, the content.
  const others = 1 + (isSmall ? 1 : 0) + contentSectors;
  let tables = 1;
  while (tables * 128 < tables + others) tables++;
  const directoryAt = tables;
  const contentAt = directoryAt + (isSmall ? 2 : 1);
  const chains = [
    ...Array.from({ length: tables }, () => TABLE),
    END_OF_CHAIN,
    ...(isSmall ? [END_OF_CHAIN] : []),
    ...chain(contentAt, contentSectors),
  ];
  while (chains.length < tables * 128) chains.push(FREE);

  const root = isSmall
    ? directoryEntry('Root Entry', 5, 1, contentAt, smallSectors * SMALL_SECTOR)
    : directoryEntry('Root Entry', 5, 1, END_OF_CHAIN, 0);
  const directory = padded(
    Buffer.concat([root, directoryEntry(name, 2, FREE, isSmall ? 0 : contentAt, stream.length)]),
    SECTOR,
  );
  const smallChains = isSmall ? chain(0, smallSectors) : [];
  while (isSmall && smallChains.length < 128) smallChains.push(FREE);

  const header = Buffer.concat([
    Buffer.from('d0cf11e0a1b11ae1', 'hex'),
    Buffer.alloc(16),
    // Version, byte order, and the two sector sizes as powers of two.
    u16(0x003e, 3, 0xfffe, 9, 6),
    Buffer.alloc(10),
    u32(tables, directoryAt, 0, 4096, isSmall ? directoryAt + 1 : END_OF_CHAIN, isSmall ? 1 : 0),
    u32(END_OF_CHAIN, 0),
    u32(...Array.from({ length: 109 }, (_, index) => (index < tables ? index : FREE))),
  ]);
  return Buffer.concat([
    header,
    u32(...chains),
    directory,
    ...(isSmall ? [u32(...smallChains)] : []),
    content,
  ]) as Buffer<ArrayBuffer>;
}

export function xls(sheets: Sheets, options: XlsOptions = {}): Buffer<ArrayBuffer> {
  const { biff = 8, streamName = biff === 8 ? 'Workbook' : 'Book' } = options;
  return compoundFile(streamName, workbookStream(sheets, options));
}
