/**
 * @fileoverview Runs the SQL a caller sends, two statements at a time, and returns a result only when it is small enough for one reply.
 * @module services/canvas/caller-sql
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { CANVAS_IDENTIFIER_REGEX, type CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { config } from '@cyanheads/mcp-ts-core/config';
import { McpError, validationError } from '@cyanheads/mcp-ts-core/errors';
import { reasonOf } from '@/services/ncbi/call-budget.js';
import { MAX_SQL_BYTES, MAX_SQL_COLUMNS, MAX_SQL_QUERIES } from '@/services/ncbi/limits.js';
import { createSlotLine } from '@/services/ncbi/slot-line.js';
import { withCanvas } from './canvas-accessor.js';
import { readParsedSql } from './sql-functions.js';
import { checkSqlSize, type TableSize } from './sql-size.js';
import { tablesIn } from './sql-tree.js';
import { tableRecords } from './table-metadata.js';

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

/** Characters of an error's message. */
const MAX_MESSAGE_CHARS = 1_000;

/** What `json_serialize_sql` may make of the SQL. The longest list of constants that fits in it comes to 2 MB. */
const MAX_PARSED_BYTES = 10_000_000;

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
    const sizesOf = async (tables: string[]) => {
      // DuckDB also takes the path of a file for a table. The canvas refuses it later.
      const names = tables.filter((name) => CANVAS_IDENTIFIER_REGEX.test(name));
      const records = await tableRecords(canvasId, names, ctx);
      return new Map(Array.from(records, ([name, { size }]) => [name, size]));
    };
    // The slot is free again once DuckDB is done with the query, which can be after the call has ended.
    const reading = read(canvas, query, sizesOf, signal).finally(() => slot[Symbol.dispose]());
    return await untilAborted(reading, signal);
  }).catch((error: unknown) => {
    throw shortened(withTypeHint(error));
  });
}

/** How DuckDB ends the message about a text used as a number, or the reverse. */
const TYPE_MISMATCH = /an explicit cast is required|need to add explicit type casts/;

/** The line of `^` under the SQL that DuckDB quotes. */
const POINTER = /\n *\^+$/;

/** `error` without DuckDB's pointer line, and with the next step for a value of the wrong type, where the canvas's own hint is to look for another column. */
function withTypeHint(error: unknown): unknown {
  if (!(error instanceof McpError) || reasonOf(error) !== 'invalid_sql') return error;
  const hint = TYPE_MISMATCH.test(error.message)
    ? 'Convert the value to the type it is used as. Attribute columns are text: TRY_CAST(ch1_age AS DOUBLE) gives a number, or NULL for a value such as 56 years. CAST(x AS VARCHAR) gives text.'
    : undefined;
  const data = { ...error.data, ...(hint && { recovery: { hint } }) };
  return new McpError(error.code, error.message.replace(POINTER, ''), data, { cause: error });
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
  sizesOf: (tables: string[]) => Promise<ReadonlyMap<string, TableSize>>,
  signal: AbortSignal,
): Promise<SqlResult> {
  // DuckDB would read no further, and report an error in SQL the caller did not send.
  if (sql.includes('\0')) {
    throw validationError('The SQL has a NUL character in it.', { reason: 'invalid_sql' });
  }
  // This only parses, so a refused call is known before DuckDB works out any of it.
  const parsed = await canvas.query(
    `SELECT CASE WHEN strlen(tree) <= ${MAX_PARSED_BYTES} THEN tree END AS tree
    FROM (SELECT json_serialize_sql(${quoted(sql)})::VARCHAR AS tree)`,
    { signal },
  );
  const tree = parsed.rows[0]?.tree;
  if (typeof tree !== 'string') {
    throw validationError('This SQL is too long once its CASE expressions are written out.', {
      reason: 'invalid_sql',
      recovery: { hint: 'Write CASE WHEN x = 1 in place of a CASE inside CASE x WHEN 1.' },
    });
  }
  const statements = readParsedSql(tree);
  if (statements.length !== 1) return await refuse(canvas, sql, signal);
  checkSqlSize(statements, await sizesOf(tablesIn(statements)));

  const columns = await columnsOf(canvas, sql, signal);
  const names = columns.map((_, index) => `c${index}`);
  const result = await canvas
    .query(sizedSql({ rowLimit, sql }, columns, names), { rowLimit, signal })
    .catch((error: unknown) => {
      throw withoutQuotedLine(error);
    });
  const sized = SizedRows.parse(result.rows);
  checkBytes(sized.at(-1)?.bytes ?? 0, sized.length);
  const rows = sized.map(({ cells }) => names.map((name) => cells?.[name]));
  // Some values, such as those of a MAP, are longer in the reply than DuckDB writes them.
  const nameBytes = headerBytes(columns) * rows.length;
  checkBytes(nameBytes + Buffer.byteLength(JSON.stringify(rows)), rows.length);
  return { columns, rows, truncated: result.truncated ?? false };
}

function checkBytes(bytes: number, rowCount: number): void {
  if (bytes <= MAX_SQL_BYTES) return;
  throw tooLarge(
    `${rowCount === 1 ? 'This row holds' : `These ${count(rowCount)} rows hold`} ${megabytes(bytes)} MB, and one call returns at most ${megabytes(MAX_SQL_BYTES)} MB.`,
  );
}

const headerBytes = (columns: readonly string[]) =>
  columns.reduce((sum, name) => sum + Buffer.byteLength(name), 0);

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
    if (!truncated) {
      const columns = rows.map(({ column_name }) => String(column_name));
      if (headerBytes(columns) <= MAX_SQL_BYTES) return columns;
      throw tooLarge('The column names of this SELECT are longer than one call returns.');
    }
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
  // A row goes out under the caller's names, and is measured under these.
  const renaming = headerBytes(columns) - headerBytes(names);
  return `
    SELECT CASE WHEN bytes <= ${MAX_SQL_BYTES} THEN cells END AS cells, bytes
    FROM (
      SELECT cells, sum(${renaming} + strlen(to_json(cells)::VARCHAR)) OVER (ROWS UNBOUNDED PRECEDING) AS bytes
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

/** `error` with a short message. DuckDB quotes a value it cannot convert in full. */
function shortened(error: unknown): unknown {
  if (!(error instanceof McpError) || error.message.length <= MAX_MESSAGE_CHARS) return error;
  const message = `${error.message.slice(0, MAX_MESSAGE_CHARS)}… (cut)`;
  const data = Object.fromEntries(
    Object.entries(error.data ?? {}).filter(
      ([, value]) => typeof value !== 'string' || value.length <= MAX_MESSAGE_CHARS,
    ),
  );
  return new McpError(error.code, message, data, { cause: error });
}

function tooLarge(message: string): McpError {
  return validationError(message, { reason: 'result_too_large' });
}

const count = (value: number) => value.toLocaleString('en-US');
const megabytes = (bytes: number) =>
  (bytes / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 1 });
