/**
 * @fileoverview Rows of one sheet of an XLSX or XLS workbook.
 * @module services/files/workbook
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { type CellValue, readXlsx, streamXlsRows, streamXlsxRows } from 'hucre/xlsx';
import { WORKBOOK_LIMITS } from '@/services/ncbi/limits.js';
import { looseText } from '@/services/ncbi/plain-text.js';
import { type Cell, isBlank } from './cells.js';
import { fileFailure } from './file-errors.js';
import { LEADING_ROWS, type SourceRow } from './table-shape.js';
import { type RowSource, startsComment } from './text-table.js';
import { xlsSheetNames } from './xls-sheets.js';
import { readZipDirectory } from './zip-directory.js';

export type WorkbookFormat = 'xlsx' | 'xls';

/** Rows handed on at once. */
const BATCH_ROWS = 500;

const READ_OPTIONS = {
  // A gene name Excel turned into a date stays the number it became.
  dates: 'serial',
  maxDecompressedBytes: WORKBOOK_LIMITS.decodedBytes,
} as const;

/** The format the first bytes give a workbook; `undefined` for anything else. */
export function workbookFormat(head: Uint8Array): WorkbookFormat | undefined {
  const startsWith = (...bytes: number[]) => bytes.every((byte, index) => head[index] === byte);
  if (startsWith(0x50, 0x4b)) return 'xlsx';
  return startsWith(0xd0, 0xcf, 0x11, 0xe0) ? 'xls' : undefined;
}

/** Turns the parser's errors, which are about the file, into the file's failure. */
function damaged(cause: unknown): Error {
  return fileFailure(
    'failed',
    'The workbook is damaged or uses a feature that cannot be read.',
    cause,
  );
}

/** Sheet names, after the checks that hold a workbook to its limits. */
async function readSheetNames(bytes: Uint8Array, format: WorkbookFormat): Promise<string[]> {
  if (format === 'xls') {
    const names = xlsSheetNames(bytes);
    if (names && names.length > 0) return names;
    throw fileFailure(
      'unsupported_format',
      'This is an Office file without a readable workbook, such as a document or a workbook with a password.',
    );
  }
  const directory = readZipDirectory(bytes);
  if (!directory) throw damaged(new Error('The ZIP directory is missing or damaged.'));
  if (!directory.names.some((name) => name.startsWith('xl/'))) {
    throw fileFailure('unsupported_format', 'This is a ZIP archive without a workbook.');
  }
  if (directory.unpackedBytes > WORKBOOK_LIMITS.decodedBytes) {
    const [unpacked, limit] = [directory.unpackedBytes, WORKBOOK_LIMITS.decodedBytes].map((size) =>
      Math.ceil(size / 2 ** 20),
    );
    throw fileFailure(
      'too_large',
      `The workbook unpacks to ${unpacked} MB, and the limit is ${limit} MB.`,
    );
  }
  const names: string[] = [];
  try {
    await readXlsx(bytes, {
      ...READ_OPTIONS,
      // Asked about each sheet before it is read, and none is.
      sheets: ({ name }) => {
        names.push(name);
        return false;
      },
    });
  } catch (error) {
    throw damaged(error);
  }
  if (names.length > 0) return names;
  throw damaged(new Error('The workbook lists no sheets.'));
}

/** The place of the sheet a caller named, by its exact name or, failing that, ignoring case and outer spaces. */
function findSheet(names: readonly string[], wanted: string | undefined): number {
  if (wanted === undefined) return 0;
  const exact = names.indexOf(wanted);
  if (exact >= 0) return exact;
  const alike = names.flatMap((name, index) =>
    looseText(name) === looseText(wanted) ? [index] : [],
  );
  if (alike.length === 1 && alike[0] !== undefined) return alike[0];
  const list = names.map((name) => `"${name}"`).join(', ');
  throw validationError(`The workbook has no sheet "${wanted}". Its sheets are ${list}.`, {
    reason: 'unknown_sheet',
    sheets: names,
  });
}

function toCell(value: CellValue): Cell {
  if (value === null || typeof value === 'string') return value;
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return value.toISOString();
}

/** One sheet's rows. */
export interface WorkbookSheet extends RowSource {
  sheet: string;
  sheets: string[];
}

/**
 * Opens a sheet, the first unless `sheet` names one, and reads its first rows. A `headerRow` keeps every row from
 * that one on. Throws `unknown_sheet`, or why the workbook cannot be read.
 */
export async function openWorkbook(
  bytes: Uint8Array,
  format: WorkbookFormat,
  { sheet: wanted, headerRow }: { sheet?: string; headerRow?: number },
): Promise<WorkbookSheet> {
  const sheets = await readSheetNames(bytes, format);
  const sheet = findSheet(sheets, wanted);

  async function* rows(from: number): AsyncGenerator<SourceRow[]> {
    const stream = format === 'xlsx' ? streamXlsxRows : streamXlsRows;
    let batch: SourceRow[] = [];
    try {
      for await (const { index, values } of stream(bytes, { ...READ_OPTIONS, sheet })) {
        const cells = values.map(toCell);
        if (index + 1 < from || cells.every(isBlank)) continue;
        batch.push({ line: index + 1, cells });
        if (batch.length < BATCH_ROWS) continue;
        yield batch;
        batch = [];
      }
    } catch (error) {
      throw damaged(error);
    }
    yield batch;
  }

  const isBefore = ({ line, cells }: SourceRow) =>
    headerRow === undefined
      ? startsComment(String(cells.find((cell) => !isBlank(cell)) ?? ''))
      : line < headerRow;
  let head: SourceRow[] = [];
  /** How many rows come before the first of the table. */
  let before = 0;
  for await (const batch of rows(1)) {
    head = head.concat(batch);
    for (let row = head[before]; row && isBefore(row); row = head[before]) before++;
    if (head.length >= before + LEADING_ROWS) break;
  }
  if (before === head.length && headerRow === undefined) before = 0;
  const comment = headerRow === undefined ? head[before - 1] : undefined;
  const first = head[before]?.line ?? 1;

  return {
    sheet: sheets[sheet] ?? '',
    sheets,
    ...(comment && { comment }),
    leading: head.slice(before, before + LEADING_ROWS),
    rows: () => rows(first),
    textBefore: (line, header) =>
      head
        .filter((row) => row.line < line && row !== header)
        .map(({ cells }) =>
          cells
            .map((cell) => cell ?? '')
            .join('\t')
            .trimEnd(),
        ),
  };
}
