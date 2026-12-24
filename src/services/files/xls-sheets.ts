/**
 * @fileoverview The sheet names of an XLS workbook, without reading its cells: `hucre` gives them only with every sheet in memory.
 * @module services/files/xls-sheets
 */

/** Sector numbers from here on mark the end of a chain and the like. */
const NO_SECTOR = 0xfffffffa;

/** The two sector sizes the format has. */
const SECTOR_BYTES: ReadonlySet<number> = new Set([512, 4096]);

/** Streams below this size are kept in small sectors. */
const SMALL_STREAM_BYTES = 4096;

const SMALL_SECTOR_BYTES = 64;

const RECORD = { bof: 0x0809, endOfPart: 0x000a, codepage: 0x0042, sheet: 0x0085 } as const;

const BIFF8 = 0x0600;

/** The compound file an XLS workbook is stored in: streams cut into sectors, and tables that chain those. */
class CompoundFile {
  readonly #bytes: Uint8Array;
  readonly #view: DataView;
  readonly #sectorBytes: number;
  /** The sectors of the table that says which sector follows which. */
  readonly #tableSectors: number[] = [];

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.#sectorBytes = 1 << this.#view.getUint16(30, true);
    if (!SECTOR_BYTES.has(this.#sectorBytes)) throw new RangeError('Not a sector size.');

    for (let at = 76; at < 512; at += 4) this.#addTableSector(at);
    const perSector = this.#sectorBytes / 4 - 1;
    let more = this.#view.getUint32(68, true);
    // A damaged file can state any count, and chain a sector to itself.
    const sectors = Math.floor(bytes.byteLength / this.#sectorBytes);
    let left = Math.min(this.#view.getUint32(72, true), sectors);
    for (; left > 0 && more < NO_SECTOR; left--) {
      const from = this.#offset(more);
      for (let index = 0; index < perSector; index++) this.#addTableSector(from + 4 * index);
      more = this.#view.getUint32(from + 4 * perSector, true);
    }
  }

  #addTableSector(at: number): void {
    const sector = this.#view.getUint32(at, true);
    if (sector < NO_SECTOR) this.#tableSectors.push(sector);
  }

  #offset(sector: number): number {
    return (sector + 1) * this.#sectorBytes;
  }

  /** The bytes of a chain of sectors, up to `length`. */
  #chain(first: number, length: number): Uint8Array {
    const parts: Uint8Array[] = [];
    const perSector = this.#sectorBytes / 4;
    let left = Math.min(length, this.#bytes.byteLength);
    for (let sector = first; left > 0 && sector < NO_SECTOR; left -= this.#sectorBytes) {
      const from = this.#offset(sector);
      parts.push(this.#bytes.subarray(from, from + Math.min(left, this.#sectorBytes)));
      const table = this.#tableSectors[Math.floor(sector / perSector)];
      if (table === undefined) break;
      sector = this.#view.getUint32(this.#offset(table) + 4 * (sector % perSector), true);
    }
    return Buffer.concat(parts);
  }

  /** The first stream with one of the names, or `undefined`. */
  stream(...names: string[]): Uint8Array | undefined {
    const directory = this.#chain(this.#view.getUint32(48, true), Infinity);
    const view = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
    const entries = Array.from({ length: Math.floor(directory.byteLength / 128) }, (_, index) => {
      const at = 128 * index;
      const nameBytes = Math.max(0, Math.min(64, view.getUint16(at + 64, true)) - 2);
      return {
        name: new TextDecoder('utf-16le').decode(directory.subarray(at, at + nameBytes)),
        first: view.getUint32(at + 116, true),
        length: view.getUint32(at + 120, true),
      };
    });
    const entry = names.flatMap((name) => entries.find((other) => other.name === name) ?? [])[0];
    if (!entry) return;
    if (entry.length >= SMALL_STREAM_BYTES) return this.#chain(entry.first, entry.length);

    // Small sectors lie in the root entry's stream, with a table of their own.
    const [root] = entries;
    if (!root) return;
    const sectors = this.#chain(root.first, root.length);
    const table = this.#chain(this.#view.getUint32(60, true), Infinity);
    const next = new DataView(table.buffer, table.byteOffset, table.byteLength);
    const parts: Uint8Array[] = [];
    let sector = entry.first;
    for (let left = entry.length; left > 0 && sector < NO_SECTOR; left -= SMALL_SECTOR_BYTES) {
      const from = sector * SMALL_SECTOR_BYTES;
      parts.push(sectors.subarray(from, from + Math.min(left, SMALL_SECTOR_BYTES)));
      sector = next.getUint32(4 * sector, true);
    }
    return Buffer.concat(parts);
  }
}

/**
 * The names of a workbook's sheets, in order. `undefined` when the file is damaged or holds no workbook, as a Word
 * document or a password-protected XLSX, which are stored in the same kind of file.
 */
export function xlsSheetNames(bytes: Uint8Array): string[] | undefined {
  try {
    const workbook = new CompoundFile(bytes).stream('Workbook', 'Book');
    return workbook && sheetNames(workbook);
  } catch (error) {
    // An offset past the end of the file, or a sector size the format does not have.
    if (error instanceof RangeError) return;
    throw error;
  }
}

/** Reads the workbook's first part, which lists the sheets and ends before any of them. */
function sheetNames(workbook: Uint8Array): string[] {
  const view = new DataView(workbook.buffer, workbook.byteOffset, workbook.byteLength);
  const isBiff8 = view.getUint16(4, true) === BIFF8;
  const decoded = (from: number, length: number, encoding: string) =>
    new TextDecoder(encoding).decode(workbook.subarray(from, from + length));

  let codepage = 1252;
  const sheets: string[] = [];
  for (let at = 0; at + 4 <= workbook.byteLength; at += 4 + view.getUint16(at + 2, true)) {
    const type = view.getUint16(at, true);
    if (type === RECORD.endOfPart) break;
    if (type === RECORD.codepage) codepage = view.getUint16(at + 4, true);
    if (type !== RECORD.sheet) continue;
    const length = view.getUint8(at + 10);
    if (!isBiff8) {
      const isWindows = codepage >= 1250 && codepage <= 1258;
      sheets.push(decoded(at + 11, length, isWindows ? `windows-${codepage}` : 'latin1'));
    } else if ((view.getUint8(at + 11) & 1) === 1) {
      sheets.push(decoded(at + 12, 2 * length, 'utf-16le'));
    } else {
      sheets.push(String.fromCharCode(...workbook.subarray(at + 12, at + 12 + length)));
    }
  }
  return sheets;
}
