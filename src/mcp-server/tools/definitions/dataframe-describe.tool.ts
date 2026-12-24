/**
 * @fileoverview `ncbigeo_dataframe_describe`: the tables on a canvas, with their columns and where each came from.
 * @module mcp-server/tools/definitions/dataframe-describe
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import {
  CANVAS_IDENTIFIER_REGEX,
  CanvasIdSchema,
  type CanvasInstance,
  type TableInfo,
} from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import { dataframeError } from '@/mcp-server/tools/dataframe-errors.js';
import { clean } from '@/mcp-server/tools/inputs.js';
import { Notices, noticeEnrichment, noticeTrailer } from '@/mcp-server/tools/notices.js';
import { blocks, code, link, table } from '@/mcp-server/tools/shared-output.js';
import { DATA_NOTICE, dataNoticeField, inline } from '@/mcp-server/tools/submitter-text.js';
import { withCanvas } from '@/services/canvas/canvas-accessor.js';
import { type TableRecord, tableRecords } from '@/services/canvas/table-metadata.js';
import { reasonOf } from '@/services/ncbi/call-budget.js';

const COLUMN_CAP = 5_000;

const columnLimit = countLimit({
  field: 'column_limit',
  default: 50,
  cap: COLUMN_CAP,
  description: 'Columns to list for each table.',
});

const describedTable = z
  .object({
    name: z.string().describe('Name to use in SQL.'),
    kind: z.enum(['table', 'view']).describe('A stored table, or a view over one.'),
    rowCount: z.number().int().describe('Rows in the table.'),
    columnCount: z.number().int().describe('Columns in the table, listed here or not.'),
    columns: z
      .array(
        z
          .object({
            name: z.string().describe('Name to use in SQL.'),
            type: z.string().describe('DuckDB type, such as VARCHAR or DOUBLE.'),
            label: z
              .string()
              .optional()
              .describe("The submitter's own attribute or header name for the column."),
          })
          .describe('One column.'),
      )
      .describe('Columns in table order, up to column_limit.'),
    columnsOmitted: z.number().int().describe('Columns left out by column_limit.'),
    study: z.string().optional().describe('The study (GSE) the rows belong to, when it is one.'),
    platform: z.string().optional().describe('The platform (GPL), when it is one.'),
    sourceTool: z.string().optional().describe('The tool whose call staged the table.'),
    sourceFile: z.string().optional().describe('The file the rows were read from, when it is one.'),
    sourceUrl: z.string().optional().describe('Download URL of that file.'),
    sourceDate: z.string().optional().describe('Date of the source file, YYYY-MM-DD.'),
    valueType: z
      .enum(['tpm', 'fpkm', 'raw_count', 'submitter'])
      .optional()
      .describe(
        'What the values are. tpm, fpkm, and raw_count were computed by NCBI; submitter values are as deposited.',
      ),
    scale: z
      .enum(['linear', 'unknown'])
      .optional()
      .describe(
        'unknown: the values may be logged. columnDefinitions and dataProcessing in ncbigeo_get_expression may say.',
      ),
    narrowedBy: z
      .string()
      .optional()
      .describe('What part of the source was loaded. Absent when all of it was.'),
  })
  .describe('One table or view.');

type DescribedTable = z.infer<typeof describedTable>;

/** The table or view called `name`. When the canvas has none, all it has, for the message that says so. */
async function describeNamed(
  canvas: CanvasInstance,
  name: string,
  signal: AbortSignal,
): Promise<TableInfo[]> {
  // Staged names are lower case, and SQL reads a name in any.
  const tableName = name.toLowerCase();
  if (CANVAS_IDENTIFIER_REGEX.test(tableName)) {
    const found = await canvas.describe({ signal, tableName }).catch((error: unknown) => {
      // `order` and other SQL keywords, which no table can be called.
      if (reasonOf(error) === 'identifier_reserved') return [];
      throw error;
    });
    if (found.length > 0) return found;
  }
  return await canvas.describe({ signal });
}

/** `record` is absent for a table whose stage is still running. */
function describeTable(
  { name, kind, rowCount, columns }: TableInfo,
  record: TableRecord | undefined,
  columnLimit: number,
): DescribedTable {
  const { labels: pairs, identity, partner, ...source }: Partial<TableRecord> = record ?? {};
  const labels = new Map(pairs);
  return {
    ...source,
    name,
    kind,
    rowCount,
    columnCount: columns.length,
    columns: columns.slice(0, columnLimit).map(({ name: column, type, engineType = type }) => {
      const label = labels.get(column);
      return { name: column, type: engineType, ...(label !== undefined && { label }) };
    }),
    columnsOmitted: Math.max(0, columns.length - columnLimit),
  };
}

function renderTable(described: DescribedTable): string {
  const { name, kind, rowCount, columnCount, columns, columnsOmitted } = described;
  const { study, platform, sourceTool, sourceFile, sourceUrl, sourceDate } = described;
  const { valueType, scale, narrowedBy } = described;
  const facts = [
    `Kind: ${kind}`,
    `Rows: ${rowCount}`,
    `Columns: ${columnCount}, left out here: ${columnsOmitted}`,
    study && `Study: ${inline(study)}`,
    platform && `Platform: ${inline(platform)}`,
    sourceTool && `Staged by: ${code(sourceTool)}`,
    sourceUrl
      ? `Source file: ${link(sourceFile ?? sourceUrl, sourceUrl).markdown}`
      : sourceFile && `Source file: ${inline(sourceFile)}`,
    sourceDate && `Source date: ${inline(sourceDate)}`,
    valueType && `Value type: ${valueType}`,
    scale && `Scale: ${scale}`,
    narrowedBy && `Loaded: ${inline(narrowedBy).replaceAll('\n', '\n  ')}`,
  ];
  return blocks(
    `### ${code(name)}`,
    facts
      .filter(Boolean)
      .map((fact) => `- ${fact}`)
      .join('\n'),
    table(
      ['Column', 'Type', "Submitter's name"],
      columns.map((column) => [{ markdown: code(column.name) }, column.type, column.label]),
    ),
  );
}

export const dataframeDescribeTool = tool('ncbigeo_dataframe_describe', {
  description:
    'Describe the tables staged on a canvas: columns, row counts, study, platform, source file and date, value type, and expiry. Needs the canvas_id a staging call returned. Read the column names here before writing SQL.',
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
      when: 'The canvas has no table or view of the name in table',
      recovery:
        "List the canvas's tables with ncbigeo_dataframe_describe, or stage the data again.",
    },
    {
      reason: 'view_unreadable',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A view was removed while the canvas was being read',
      retryable: true,
      recovery: 'The tables changed while they were being read. Repeat the same call.',
      thrownBy: 'service',
    },
    {
      reason: 'call_timed_out',
      code: JsonRpcErrorCode.Timeout,
      when: 'Counting the rows reached the 50-second limit of one call',
      recovery: 'Describe one table at a time by passing its name as table.',
      thrownBy: 'service',
    },
  ],

  input: z.object({
    canvas_id: CanvasIdSchema.describe(
      'The canvasId a call with stage returned: 10 characters. Not a table name.',
    ),
    table: z
      .string()
      .optional()
      .describe('One table or view, by the name a staging call returned. Omit for all of them.'),
    column_limit: columnLimit.schema,
  }),

  output: z.object({
    canvasId: z.string().describe('The canvas. Pass as canvas_id to ncbigeo_dataframe_query.'),
    expiresAt: z.string().describe('When the canvas expires unless it is used again, in UTC.'),
    tables: z.array(describedTable).describe('Tables and views on the canvas, by name.'),
    truncated: z.boolean().describe('true when a table has more columns than column_limit.'),
    dataNotice: dataNoticeField,
  }),

  enrichment: noticeEnrichment,
  enrichmentTrailer: noticeTrailer,

  async handler(input, ctx) {
    const notices = new Notices();
    const limit = columnLimit.apply(input.column_limit, notices);
    const wanted = clean(input.table)?.trim();

    const { canvasId, expiresAt, found } = await withCanvas(
      input.canvas_id,
      ctx,
      async (canvas, signal) => {
        const found = wanted
          ? await describeNamed(canvas, wanted, signal)
          : await canvas.describe({ signal });
        // Each use of the canvas moves its expiry, so this is read after the last one.
        const { canvasId, expiresAt } = canvas;
        return { canvasId, expiresAt, found };
      },
    ).catch((error: unknown) => {
      throw dataframeError(error);
    });

    const names = found.map(({ name }) => name);
    if (wanted && !names.includes(wanted.toLowerCase())) {
      throw ctx.fail(
        'missing_table',
        `The canvas has no table named "${wanted}". Its tables: ${names.join(', ') || 'none'}.`,
        {},
        { literals: names },
      );
    }

    const records = await tableRecords(canvasId, names, ctx);
    const tables = found.map((info) => describeTable(info, records.get(info.name), limit));

    const truncated = tables.some(({ columnsOmitted }) => columnsOmitted > 0);
    if (truncated) {
      notices.add(
        `Some columns are left out; columnsOmitted counts them. Raise column_limit, which goes up to ${COLUMN_CAP}, or run DESCRIBE with the table's name in ncbigeo_dataframe_query.`,
      );
    }
    if (tables.length === 0) {
      notices.add(
        'This canvas has no tables. Make a call with stage set to true and this canvas_id to add some.',
      );
    }
    notices.write(ctx);
    return { canvasId, expiresAt, tables, truncated, dataNotice: DATA_NOTICE };
  },

  format: ({ canvasId, expiresAt, tables, truncated, dataNotice }) => {
    const text = blocks(
      dataNotice,
      `**Canvas** ${code(canvasId)}, which expires ${inline(expiresAt)} unless it is used again. Tables: ${tables.length}. Truncated: ${truncated}.`,
      ...tables.map(renderTable),
    );
    return [{ type: 'text', text }];
  },
});
