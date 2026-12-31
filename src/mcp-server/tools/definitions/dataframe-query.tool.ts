/**
 * @fileoverview `ncbigeo_dataframe_query`: one read-only SELECT over the tables on a canvas.
 * @module mcp-server/tools/definitions/dataframe-query
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, validationError } from '@cyanheads/mcp-ts-core/errors';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import { dataframeError } from '@/mcp-server/tools/dataframe-errors.js';
import { planPage } from '@/mcp-server/tools/dataframe-page.js';
import { requiredCanvasIdInput } from '@/mcp-server/tools/inputs.js';
import { Notices, noticeEnrichment, noticeTrailer } from '@/mcp-server/tools/notices.js';
import { blocks, type Cell, table } from '@/mcp-server/tools/shared-output.js';
import { cell, DATA_NOTICE, dataNoticeField } from '@/mcp-server/tools/submitter-text.js';
import { readSql } from '@/services/canvas/caller-sql.js';

const ROW_CAP = 10_000;
const SQL_CAP = 50_000;

const rowLimit = countLimit({
  field: 'limit',
  default: 100,
  cap: ROW_CAP,
  description: 'Rows to return.',
});

/** Reserve explicit aliases before assigning suffixes so a later `gsm:1` cannot overwrite a second `gsm`. */
function rowKeys(columns: readonly string[]): string[] {
  const reserved = new Set(columns);
  const next = new Map<string, number>();
  return columns.map((name) => {
    let suffix = next.get(name) ?? 0;
    while (suffix > 0 && reserved.has(`${name}:${suffix}`)) suffix++;
    next.set(name, suffix + 1);
    return suffix === 0 ? name : `${name}:${suffix}`;
  });
}

/** A value in `content[]`. `NULL` is set in italics, apart from a text that reads `null`. */
function valueCell(value: unknown): Cell {
  if (value === null || value === undefined) return { markdown: '_null_' };
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

export const dataframeQueryTool = tool('ncbigeo_dataframe_query', {
  description:
    'Run one read-only SQL SELECT (DuckDB) over the tables on a canvas. Attribute columns are text, so use TRY_CAST(ch1_age AS DOUBLE) for numbers; a value such as 56 years becomes NULL and drops out of an average without a warning. COUNT and other 64-bit integers come back as strings. When truncated is true, add ORDER BY with LIMIT and OFFSET to read on.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },

  errors: [
    {
      reason: 'canvas_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'This deployment has no SQL tables',
      recovery:
        'This deployment has no SQL tables. Page the results of ncbigeo_get_samples, ncbigeo_get_expression, or ncbigeo_read_file without stage.',
      thrownBy: 'service',
    },
    {
      reason: 'canvas_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'Unknown or expired canvas ID',
      recovery: 'Repeat the call that staged the data without canvas_id to get a new canvas.',
      thrownBy: 'service',
    },
    {
      reason: 'missing_table',
      code: JsonRpcErrorCode.NotFound,
      when: 'The SQL names a table the canvas does not have',
      recovery:
        "List the canvas's tables with ncbigeo_dataframe_describe, or stage the data again.",
      thrownBy: 'service',
    },
    {
      reason: 'invalid_sql',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Syntax error, an unknown column or function, SQL over a size limit that the message names, or a result column named __proto__',
      recovery: 'Fix the SQL the message names. Column names are in ncbigeo_dataframe_describe.',
      thrownBy: 'service',
    },
    {
      reason: 'sql_execution_error',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SELECT failed on a value it read, such as a CAST of text',
      recovery:
        'Wrap the failing conversion in TRY_CAST, or filter out the rows the message names.',
      thrownBy: 'service',
    },
    {
      reason: 'non_select_statement',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The statement is not a SELECT',
      recovery: 'Send exactly one SELECT statement over the staged tables.',
      thrownBy: 'service',
    },
    {
      reason: 'multi_statement',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SQL holds more than one statement',
      recovery: 'Send exactly one SELECT statement over the staged tables.',
      thrownBy: 'service',
    },
    {
      reason: 'denied_function',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SQL calls a function that reads files or settings, runs SQL from a string, or is not available here',
      recovery:
        'Query only the staged tables, without the function the message names; files and settings are not readable.',
      thrownBy: 'service',
    },
    {
      reason: 'denied_function_in_plan',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The query plan calls a function that reads files',
      recovery:
        'Query only the staged tables with ordinary SELECT features; files and settings are not readable.',
      thrownBy: 'service',
    },
    {
      reason: 'sql_read_only',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SQL names a file as a table',
      recovery:
        'Query only the staged tables with ordinary SELECT features; files and settings are not readable.',
      thrownBy: 'service',
    },
    {
      reason: 'plan_operator_not_allowed',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The query plan uses an operator outside read-only SELECT features',
      recovery:
        'Query only the staged tables with ordinary SELECT features; files and settings are not readable.',
      thrownBy: 'service',
    },
    {
      reason: 'result_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The rows hold more than 8 MB, or there are more than 2,000 columns',
      recovery:
        'Name the columns you need, lower limit, or aggregate in SQL. A staged matrix also has a table with one row per value.',
      thrownBy: 'service',
    },
    {
      reason: 'out_of_memory',
      code: JsonRpcErrorCode.DatabaseError,
      when: 'The query needs more memory than one canvas has',
      recovery:
        'Filter the rows, select only the columns you need, and aggregate a table before joining it. For a median or another quantile, approx_quantile needs far less memory.',
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Other queries kept this one waiting for 20 seconds',
      retryable: true,
      recovery: 'Wait the number of seconds in retryAfter, then repeat the same call.',
      thrownBy: 'service',
    },
    {
      reason: 'call_timed_out',
      code: JsonRpcErrorCode.Timeout,
      when: 'The query reached the 50-second limit of one call',
      recovery:
        'Filter or aggregate each table before joining it, or query fewer genes and samples at a time.',
      thrownBy: 'service',
    },
  ],

  input: z.object({
    canvas_id: requiredCanvasIdInput,
    sql: z
      .string()
      .max(SQL_CAP, 'At most 50,000 characters. Join a staged table instead of listing its values.')
      .describe(
        'One SELECT over the tables of the canvas. Table and column names come from ncbigeo_dataframe_describe. DESCRIBE and SUMMARIZE of one table work too.',
      ),
    limit: rowLimit.schema,
  }),

  output: z.object({
    columns: z
      .array(z.string())
      .describe(
        'Row keys in SELECT order. Repeated names get :1, :2 and so on, skipping names already in the SELECT.',
      ),
    rows: z
      .array(z.looseObject({}).describe('One row, by column name.'))
      .describe('The rows. 64-bit integers and decimals are strings; NULL is null.'),
    rowCount: z.number().int().describe('Rows returned.'),
    truncated: z
      .boolean()
      .describe('true when more rows follow these, cut by limit or by a LIMIT that ends the SQL.'),
    dataNotice: dataNoticeField,
  }),

  enrichment: noticeEnrichment,
  enrichmentTrailer: noticeTrailer,

  async handler(input, ctx) {
    const notices = new Notices();
    const limit = rowLimit.apply(input.limit, notices);
    const page = planPage(input.sql, limit);
    const { columns, truncated, ...result } = await readSql(input.canvas_id, page, ctx).catch(
      (error: unknown) => {
        throw dataframeError(error);
      },
    );
    // A row is returned as an object, where a value under this name is lost.
    if (columns.includes('__proto__')) {
      throw validationError(
        'A column of the result is named __proto__, and its values cannot be returned.',
        {
          reason: 'invalid_sql',
          recovery: { hint: 'Give the column another name with AS.' },
        },
      );
    }
    const keys = rowKeys(columns);
    const rows = result.rows.map((values) =>
      Object.fromEntries(keys.map((key, index) => [key, values[index]])),
    );

    if (truncated) {
      notices.add(
        `More rows follow the ${rows.length} returned. To read on, repeat the query with ORDER BY, LIMIT ${page.rowLimit}, and OFFSET ${page.nextOffset}.`,
      );
      if (!page.hasOwnLimit && limit < ROW_CAP) {
        notices.add(`Or raise limit, which goes up to ${ROW_CAP}.`);
      }
    } else if (rows.length === 0) {
      notices.add(
        'The query returned no rows. Text is compared as written, case included; SELECT DISTINCT on a column lists its values.',
      );
      if (/\btry_cast\b/i.test(input.sql)) {
        notices.add(
          "TRY_CAST gives NULL for a value with other text in it, and no comparison keeps a NULL. For values such as 61 years, take the number out first: TRY_CAST(regexp_extract(ch1_age, '[0-9.]+') AS DOUBLE).",
        );
      }
    }
    notices.write(ctx);
    return {
      columns: keys,
      rows,
      rowCount: rows.length,
      truncated,
      dataNotice: DATA_NOTICE,
    };
  },

  format: ({ columns, rows, rowCount, truncated, dataNotice }) => {
    const text = blocks(
      dataNotice,
      `Rows: ${rowCount}. Truncated: ${truncated}.`,
      rows.length > 0
        ? table(
            columns,
            rows.map((row) => columns.map((column) => valueCell(row[column]))),
          )
        : `Columns: ${columns.map(cell).join(', ')}`,
    );
    return [{ type: 'text', text }];
  },
});
