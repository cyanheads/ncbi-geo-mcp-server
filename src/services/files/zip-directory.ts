/**
 * @fileoverview The entries of a ZIP archive and their unpacked size, from its directory, before anything in it is unpacked.
 * @module services/files/zip-directory
 */

const END_OF_DIRECTORY = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ENTRY = 0x02014b50;
const ZIP64_SIZES = 1;

/** The longest comment that can follow the 22 bytes of the end record. */
const MAX_COMMENT_BYTES = 0xffff;

/** Stands for a value kept in a 64-bit field elsewhere. */
const IN_ZIP64 = 0xffffffff;

/** Deflate packs at most this many bytes into one. */
const MAX_DEFLATE_RATIO = 1032;

function findEnd(view: DataView): number | undefined {
  const last = view.byteLength - 22;
  for (let at = last; at >= Math.max(0, last - MAX_COMMENT_BYTES); at--) {
    if (view.getUint32(at, true) === END_OF_DIRECTORY) return at;
  }
  return;
}

/** Where the directory starts and how many entries it has. */
function findDirectory(view: DataView): { offset: number; count: number } | undefined {
  const end = findEnd(view);
  if (end === undefined) return;
  const offset = view.getUint32(end + 16, true);
  const count = view.getUint16(end + 10, true);
  if (offset !== IN_ZIP64 && count !== 0xffff) return { offset, count };
  if (end < 20 || view.getUint32(end - 20, true) !== ZIP64_LOCATOR) return { offset, count };
  const zip64 = Number(view.getBigUint64(end - 12, true));
  return {
    offset: Number(view.getBigUint64(zip64 + 48, true)),
    count: Number(view.getBigUint64(zip64 + 32, true)),
  };
}

/** The 64-bit size in an entry's extra fields. The unpacked size comes first, and only when it is kept there. */
function zip64Size(view: DataView, from: number, length: number): number | undefined {
  for (let at = from; at + 4 <= from + length; at += 4 + view.getUint16(at + 2, true)) {
    if (view.getUint16(at, true) === ZIP64_SIZES) return Number(view.getBigUint64(at + 4, true));
  }
  return;
}

export interface ZipDirectory {
  names: string[];
  /** What the entries unpack to. One that states no size counts as the most its packed bytes can hold. */
  unpackedBytes: number;
}

/** The archive's directory; `undefined` when it is missing or damaged, as in a file cut short. */
export function readZipDirectory(bytes: Uint8Array): ZipDirectory | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    const directory = findDirectory(view);
    if (!directory) return;
    const names: string[] = [];
    let unpackedBytes = 0;
    let at = directory.offset;
    for (let index = 0; index < directory.count; index++) {
      if (view.getUint32(at, true) !== ENTRY) return;
      const packed = view.getUint32(at + 20, true);
      const size = view.getUint32(at + 24, true);
      const nameLength = view.getUint16(at + 28, true);
      const extraLength = view.getUint16(at + 30, true);
      const stated = size === IN_ZIP64 ? zip64Size(view, at + 46 + nameLength, extraLength) : size;
      unpackedBytes += stated || packed * MAX_DEFLATE_RATIO;
      names.push(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength)));
      at += 46 + nameLength + extraLength + view.getUint16(at + 32, true);
    }
    return { names, unpackedBytes };
  } catch (error) {
    // An offset past the end of the file.
    if (error instanceof RangeError) return;
    throw error;
  }
}
