/**
 * @fileoverview Runs the SQL a caller sends, two statements at a time, and returns a result only when it is small enough for one reply.
 * @module services/canvas/caller-sql
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { config } from '@cyanheads/mcp-ts-core/config';
import { McpError, validationError } from '@cyanheads/mcp-ts-core/errors';
import { reasonOf } from '@/services/ncbi/call-budget.js';
import { MAX_SQL_BYTES, MAX_SQL_COLUMNS, MAX_SQL_QUERIES } from '@/services/ncbi/limits.js';
import { createSlotLine } from '@/services/ncbi/slot-line.js';
import { withCanvas } from './canvas-accessor.js';
import { checkParsedSql } from './sql-functions.js';

export interface SqlQuery {
  /** Rows to return. */
  rowLimit: number;
  sql: string;
}

export interface SqlResult {
  /** Column names as the SELECT gives them, so one can repeat. */
  columns: string[];
  /** The values of each row, in the order of `columns`. */
  rows: unknown[][];
  /** Whether the SELECT has rows beyond `rowLimit`. */
  truncated: boolean;
}

const sqlSlot = createSlotLine('caller-sql', {
  slots: MAX_SQL_QUERIES,
  busy: 'Other queries are running, and the line is longer than this call can wait.',
});

/**
 * Runs one SELECT on a canvas. Fails as {@link withCanvas} does, with the reasons of the canvas's own SQL gate, and
 * with `denied_function`, `result_too_large`, and `rate_limited`.
 */
export function readSql(canvasId: string, query: SqlQuery, ctx: Context): Promise<SqlResult> {
  return withCanvas(canvasId, ctx, async (canvas, signal) => {
    const slot = await sqlSlot(ctx);
    // DuckDB stops only between steps, so a query can outlast its call. It keeps the slot until it is done.
    const reading = read(canvas, query, signal).finally(() => slot[Symbol.dispose]());
    return await untilAborted(reading, signal);
  });
}

async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const abort = () => reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`;

async function read(
  canvas: CanvasInstance,
  { rowLimit, sql }: SqlQuery,
  signal: AbortSignal,
): Promise<SqlResult> {
  // DuckDB would read no further, and report an error in SQL the caller did not send.
  if (sql.includes('\0')) {
    throw validationError('The SQL has a NUL character in it.', { reason: 'invalid_sql' });
  }
  // This only parses, so a refused call is known before DuckDB works out any of it.
  const parsed = await canvas.query(`SELECT json_serialize_sql(${quoted(sql)})::VARCHAR AS tree`, {
    signal,
  });
  if (!checkParsedSql(String(parsed.rows[0]?.tree))) return await refuse(canvas, sql, signal);

  const columns = await columnsOf(canvas, sql, signal);
  const names = columns.map((_, index) => `c${index}`);
  const result = await canvas
    .query(sizedSql({ rowLimit, sql }, columns, names), { rowLimit, signal })
    .catch((error: unknown) => {
      throw withoutQuotedLine(error);
    });
  const rows = SizedRows.parse(result.rows);
  const bytes = rows.at(-1)?.bytes ?? 0;
  if (bytes > MAX_SQL_BYTES) {
    throw tooLarge(
      `${rows.length === 1 ? 'This row holds' : `These ${count(rows.length)} rows hold`} ${megabytes(bytes)} MB, and one call returns at most ${megabytes(MAX_SQL_BYTES)} MB.`,
    );
  }
  return {
    columns,
    rows: rows.map(({ cells }) => names.map((name) => cells?.[name])),
    truncated: result.truncated ?? false,
  };
}

/** Throws the canvas gate's own error for SQL that is not one SELECT. */
async function refuse(canvas: CanvasInstance, sql: string, signal: AbortSignal): Promise<never> {
  await canvas.query(sql, { rowLimit: 1, signal });
  throw validationError('The SQL is not one SELECT statement.', { reason: 'non_select_statement' });
}

async function columnsOf(
  canvas: CanvasInstance,
  sql: string,
  signal: AbortSignal,
): Promise<string[]> {
  const rowLimit = Math.min(MAX_SQL_COLUMNS, config.canvas.defaultRowLimit);
  try {
    const { rows, truncated } = await canvas.query(`DESCRIBE ${sql}`, { rowLimit, signal });
    if (!truncated) return rows.map(({ column_name }) => String(column_name));
  } catch (error) {
    // The message points into the statement above. The caller's own fails the same way, before it runs.
    if (reasonOf(error) === 'invalid_sql') await canvas.query(sql, { rowLimit: 1, signal });
    throw error;
  }
  throw tooLarge(
    `This SELECT returns more than ${count(rowLimit)} columns, the most one call returns.`,
  );
}

const SizedRows = z.array(
  z.object({
    bytes: z.coerce.number(),
    cells: z.record(z.string(), z.unknown()).nullable(),
  }),
);

/**
 * The caller's rows, each as one value beside the bytes of all rows up to it. Rows beyond the limit are `NULL`, so
 * that they never leave the engine. The SQL goes in as a string, and its columns get names it cannot use itself.
 */
function sizedSql({ rowLimit, sql }: SqlQuery, columns: string[], names: string[]): string {
  const headerBytes = columns.reduce((sum, name) => sum + Buffer.byteLength(name), 0);
  return `
    SELECT CASE WHEN bytes <= ${MAX_SQL_BYTES} THEN cells END AS cells, bytes
    FROM (
      SELECT cells, sum(${headerBytes} + strlen(cells::VARCHAR)) OVER (ROWS UNBOUNDED PRECEDING) AS bytes
      FROM (SELECT * FROM query(${quoted(sql)}) AS source(${names}) LIMIT ${rowLimit + 1}) AS cells
    )`;
}

/** Cuts the line of SQL that DuckDB quotes under an error, which is not the caller's. */
function withoutQuotedLine(error: unknown): unknown {
  if (!(error instanceof McpError)) return error;
  const [message = ''] = error.message.split('\n\nLINE ');
  const { binderMessage: _quoted, ...data } = error.data ?? {};
  return new McpError(error.code, message, data, { cause: error });
}

function tooLarge(message: string): McpError {
  return validationError(message, { reason: 'result_too_large' });
}

const count = (value: number) => value.toLocaleString('en-US');
const megabytes = (bytes: number) =>
  (bytes / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 1 });
