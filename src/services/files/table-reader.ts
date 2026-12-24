/**
 * @fileoverview Opens a submitter's table: downloads it once, reads all of it to settle what its columns are, and serves its rows from the bytes it kept.
 * @module services/files/table-reader
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { checkBudget, reasonOf } from '@/services/ncbi/call-budget.js';
import { modifiedDate } from '@/services/ncbi/dates.js';
import { STATIC_HOST } from '@/services/ncbi/hosts.js';
import { largeReadSlot } from '@/services/ncbi/large-reads.js';
import {
  type ByteLimits,
  MAX_PREAMBLE_CHARACTERS,
  MAX_PREAMBLE_LINES,
  MAX_TABLE_COLUMNS,
  TEXT_FILE_LIMITS,
  WORKBOOK_LIMITS,
} from '@/services/ncbi/limits.js';
import { contentLength, decodedChunks } from '@/services/ncbi/read-body.js';
import { retryRead } from '@/services/ncbi/retry-read.js';
import type { OpenTable, RemoteFile } from '@/services/ncbi/types.js';
import { incompleteAnswer, isIncompleteAnswer } from '@/services/ncbi/upstream-errors.js';
import { getServices, type TableReader } from '@/services/services.js';
import { type Cell, isBlank } from './cells.js';
import { ColumnProfile, describeColumns, joinNoted } from './column-profile.js';
import { fileFailure } from './file-errors.js';
import { KIND_NAMES, unreadableKind } from './file-format.js';
import { isExpressionMatrix, submitterFile } from './file-url.js';
import {
  columnNames,
  findTableStart,
  isTableEnd,
  type SourceRow,
  type TableStart,
  unassignedRow,
  usualWidth,
} from './table-shape.js';
import { openText, type RowSource, textEncoding } from './text-table.js';
import { openWorkbook, type WorkbookSheet, workbookFormat } from './workbook.js';

interface OpenOptions {
  headerRow?: number;
  sheet?: string;
}

/** Bytes of a stored file handed to the decoder at once. */
const SLICE_BYTES = 256 * 1024;

const megabytes = (bytes: number) => `${Math.floor(bytes / 2 ** 20)} MB`;

/**
 * Builds the reader. Beside the upstream failures, `open` throws `invalid_file` for a URL outside a study's or
 * sample's files, `unknown_sheet`, and one of the reasons of `FileOutcome` with a message for the file's `reason`.
 */
export function createTableReader(): TableReader {
  /** Bytes read by each call, over all its files. Keyed by the signal, which copies of a context share. */
  const usage = new WeakMap<AbortSignal, ByteLimits>();

  return {
    async open(file, options, ctx) {
      const address = addressOf(file);
      let used = usage.get(ctx.signal);
      if (!used) {
        used = { storedBytes: 0, decodedBytes: 0 };
        usage.set(ctx.signal, used);
      }

      using _slot = await largeReadSlot(ctx);
      const { bytes, date = file.date } = await download(address, used, ctx);
      const { sizeIsRounded: _, ...listed } = file;
      const known: RemoteFile = {
        ...listed,
        ...address,
        sizeBytes: bytes.byteLength,
        ...(date && { date }),
      };
      // Awaited here, since the slot is given back when this function returns.
      return await readTable(known, bytes, used, options, ctx);
    },
  };
}

/** The file's own address, built from its accession and name, after the checks a name alone can fail. */
function addressOf({ url, name, inArchive }: RemoteFile): RemoteFile {
  if (!url && inArchive) {
    throw fileFailure(
      'unsupported_format',
      `The file is inside ${inArchive} and has no address of its own. Download that archive to read it.`,
    );
  }
  const address = submitterFile(url ?? name);
  if (isExpressionMatrix(address.name)) {
    throw fileFailure(
      'unsupported_format',
      'This is a Series Matrix or a count file made by NCBI. ncbigeo_get_expression reads its values.',
    );
  }
  const kind = unreadableKind(address.name);
  if (kind) {
    throw fileFailure('unsupported_format', `This is ${KIND_NAMES[kind]}, not a table.`);
  }
  return address;
}

function tooLarge(limit: number, noun: string, cause?: unknown): Error {
  const message = `The file does not fit in what one call reads: ${megabytes(limit)} ${noun}, over all its files.`;
  return fileFailure('too_large', message, cause);
}

/** The file as stored, whole. A download that stops short of its stated length is repeated. */
function download(
  { url = '', name }: RemoteFile,
  used: ByteLimits,
  ctx: Context,
): Promise<{ bytes: Uint8Array; date: string | undefined }> {
  return retryRead(`read ${name}`, ctx, async () => {
    const response = await getServices().http.staticFile(url, { allow404: true }, ctx);
    if (!response) {
      throw fileFailure('not_found', `GEO has no file ${name} at ${url}`);
    }
    const size = contentLength(response) ?? 0;
    const chunks: Uint8Array[] = [];
    let length = 0;
    // The stated length counts from the start, so that files read side by side cannot pass the limit together.
    let counted = size;
    used.storedBytes += counted;
    try {
      if (used.storedBytes > TEXT_FILE_LIMITS.storedBytes) {
        await response.body?.cancel();
        throw tooLarge(TEXT_FILE_LIMITS.storedBytes, 'as stored');
      }
      for await (const chunk of response.body ?? []) {
        length += chunk.byteLength;
        if (length > counted) {
          used.storedBytes += length - counted;
          counted = length;
        }
        if (used.storedBytes > TEXT_FILE_LIMITS.storedBytes) {
          throw tooLarge(TEXT_FILE_LIMITS.storedBytes, 'as stored');
        }
        chunks.push(chunk);
      }
      if (length < size) throw incompleteAnswer(STATIC_HOST);
    } catch (error) {
      used.storedBytes -= counted;
      throw error;
    }
    const date = modifiedDate(response);
    return { bytes: Buffer.concat(chunks), date };
  });
}

/** Bytes in memory as the body a decoder reads, a slice at a time. */
function bodyOf(bytes: Uint8Array): Response {
  let at = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at >= bytes.byteLength) return controller.close();
        controller.enqueue(bytes.slice(at, at + SLICE_BYTES));
        at += SLICE_BYTES;
      },
    }),
  );
}

/** The kept bytes after gunzip. What goes wrong here is the file's own fault, not the download's. */
async function* unpacked(
  bytes: Uint8Array,
  decodedBytes: number,
  onLimit: (cause: unknown) => Error,
  ctx: Context,
): AsyncGenerator<Uint8Array> {
  try {
    yield* decodedChunks(bodyOf(bytes), { storedBytes: bytes.byteLength, decodedBytes }, ctx);
  } catch (error) {
    if (reasonOf(error) === 'read_limit_exceeded') throw onLimit(error);
    if (!isIncompleteAnswer(error)) throw error;
    throw fileFailure(
      'failed',
      'The file is damaged as GEO stores it: its gzip data is cut short or does not unpack.',
      error,
    );
  }
}

/** The first bytes after gunzip, enough to tell a format by. */
async function readHead(chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  for await (const chunk of chunks) return chunk;
  return new Uint8Array();
}

async function readTable(
  file: RemoteFile,
  bytes: Uint8Array,
  used: ByteLimits,
  options: OpenOptions,
  ctx: Context,
): Promise<OpenTable> {
  const { decodedBytes: textLimit } = TEXT_FILE_LIMITS;
  const overText = (cause?: unknown) => tooLarge(textLimit, 'of text after unpacking', cause);
  const text = () => unpacked(bytes, textLimit, overText, ctx);

  const head = await readHead(text());
  if (head.byteLength === 0) throw fileFailure('failed', 'The file is empty.');

  const format = workbookFormat(head);
  if (format) {
    const { storedBytes, decodedBytes } = WORKBOOK_LIMITS;
    const over = (limit: number, state: string, cause?: unknown) =>
      fileFailure('too_large', `The workbook is over ${megabytes(limit)} ${state}.`, cause);
    if (bytes.byteLength > storedBytes) throw over(storedBytes, 'as stored');
    const onLimit = (cause: unknown) => over(decodedBytes, 'unpacked', cause);
    const chunks: Uint8Array[] = [];
    for await (const chunk of unpacked(bytes, decodedBytes, onLimit, ctx)) chunks.push(chunk);
    return settle(file, await openWorkbook(Buffer.concat(chunks), format, options), options, ctx);
  }

  const encoding = textEncoding(head);
  if (!encoding) {
    throw fileFailure('unsupported_format', 'The file holds binary data, not text or a workbook.');
  }
  if (/^\s*<(?:[a-z]|[!?])/i.test(new TextDecoder(encoding).decode(head.subarray(0, 512)))) {
    throw fileFailure(
      'unsupported_format',
      'The file is a web page or XML, whatever its name says.',
    );
  }

  /** How much of the file has counted toward the call's text. Reading it again adds nothing. */
  let counted = 0;
  async function* countedText(): AsyncGenerator<Uint8Array> {
    let length = 0;
    for await (const chunk of text()) {
      length += chunk.byteLength;
      if (length > counted) {
        used.decodedBytes += length - counted;
        counted = length;
        if (used.decodedBytes > textLimit) throw overText();
      }
      yield chunk;
    }
  }
  const read = async (as: typeof encoding) =>
    settle(file, await openText(countedText, as, options.headerRow), options, ctx);
  try {
    return await read(encoding).catch((error: unknown) => {
      // One byte that is not UTF-8, anywhere in the file, means that none of it is.
      if (encoding === 'utf-8' && isInvalidText(error)) return read('windows-1252');
      throw error;
    });
  } catch (error) {
    used.decodedBytes -= counted;
    throw error;
  }
}

/** Whether a `TextDecoder` met bytes that are not in its encoding. */
function isInvalidText(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    'code' in error &&
    error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA'
  );
}

/** Where the rows start under the header row the caller named. */
function startBelow(headerRow: number, leading: readonly SourceRow[]): TableStart {
  const [first, second] = leading;
  if (headerRow === 0) return { firstLine: first?.line ?? 1 };
  if (first?.line !== headerRow) {
    throw fileFailure(
      'failed',
      `Line ${headerRow} is empty or past the end, so it cannot be the header. Pass another header_row, or leave it out.`,
    );
  }
  return { header: first, firstLine: second?.line ?? headerRow + 1 };
}

/** Refuses a table with more columns than can be profiled and staged. */
function checkWidth(rows: readonly SourceRow[]): void {
  if (rows.every(({ cells }) => cells.length <= MAX_TABLE_COLUMNS)) return;
  const most = MAX_TABLE_COLUMNS.toLocaleString('en-US');
  throw fileFailure(
    'too_large',
    `The table has more than ${most} columns, the most this server reads.`,
  );
}

/** A line as an answer lists it: ending in `…` where it is cut, and never cut inside a character. */
function cutLine(text: string): string {
  if (text.length <= MAX_PREAMBLE_CHARACTERS) return text;
  return `${text.slice(0, MAX_PREAMBLE_CHARACTERS).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/** Reads every row to settle the columns. */
async function settle(
  file: RemoteFile,
  source: RowSource & Partial<Pick<WorkbookSheet, 'sheet' | 'sheets'>>,
  { headerRow }: OpenOptions,
  ctx: Context,
): Promise<OpenTable> {
  const { leading, comment, delimiter, sheet, sheets } = source;
  checkWidth(leading);
  const { header, firstLine } =
    headerRow === undefined ? findTableStart(leading, comment) : startBelow(headerRow, leading);

  async function* tableRows(): AsyncGenerator<SourceRow[]> {
    for await (const rows of source.rows()) {
      checkBudget(ctx);
      checkWidth(rows);
      yield rows.filter((row) => row.line >= firstLine && !isTableEnd(row));
    }
  }

  const profiles: ColumnProfile[] = [];
  const unassignedRows = new Set<string>();
  let rowCount = 0;
  for await (const rows of tableRows()) {
    for (const { cells } of rows) {
      rowCount++;
      const unassigned = unassignedRow(cells);
      if (unassigned !== undefined) unassignedRows.add(unassigned);
      while (profiles.length < cells.length) profiles.push(new ColumnProfile());
      cells.forEach((cell, place) => {
        profiles[place]?.add(cell, unassigned === undefined);
      });
    }
  }

  // R leaves out the name of its row names. A header can also be short because every row ends in a delimiter.
  const usual = usualWidth(leading.filter(({ line }) => line >= firstLine));
  const headerWidth = header?.cells.length ?? 0;
  const isShifted = headerWidth === usual - 1 && (profiles[usual - 1]?.filled ?? 0) > 0;
  const headed = (header?.cells.findLastIndex((cell) => !isBlank(cell)) ?? -1) + 1;
  const filled = profiles.findLastIndex((profile) => profile.filled > 0) + 1;
  const width = Math.max(isShifted ? headed + 1 : headed, filled);
  const columnsProfiled = Array.from(
    { length: width },
    (_, place) => profiles[place] ?? new ColumnProfile(),
  );

  const named = columnNames(header, width, { isShifted, isBed: file.type === 'BED' });
  const columns = describeColumns(named, columnsProfiled, rowCount);
  const infiniteCells = columnsProfiled.reduce(
    (sum, { type, infinite }) => sum + (type === 'number' ? infinite : 0),
    0,
  );
  const identifierWarnings = joinNoted(
    columnsProfiled.flatMap(({ dates }, place) =>
      columns[place]?.role === 'identifier' ? [dates] : [],
    ),
  );

  const linesBefore = source.textBefore(firstLine, header);

  return {
    file,
    columns,
    rowCount,
    preamble: linesBefore.slice(0, MAX_PREAMBLE_LINES).map(cutLine),
    preambleTotal: linesBefore.length,
    infiniteCells,
    unassignedRows: [...unassignedRows],
    unclearNames: named.unclear,
    ...(identifierWarnings && { identifierWarnings }),
    ...(delimiter !== undefined && { delimiter }),
    ...(header && { headerRow: header.line }),
    ...(sheet !== undefined && { sheet }),
    ...(sheets && { sheets }),
    async *rows() {
      for await (const rows of tableRows()) {
        for (const { cells } of rows) yield toWidth(cells, width);
      }
    },
  };
}

/** A row with a cell for each column: `null` in a place a short row does not reach, and no empty ones past the last. */
function toWidth(cells: Cell[], width: number): Cell[] {
  if (cells.length === width) return cells;
  return Array.from({ length: width }, (_, place) => cells[place] ?? null);
}
