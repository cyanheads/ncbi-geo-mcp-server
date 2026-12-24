/**
 * @fileoverview `ncbigeo_dataframe_drop`: deletes a staged table. Clients see it only when the operator turns it on.
 * @module mcp-server/tools/definitions/dataframe-drop
 */

import { disabledTool, tool, z } from '@cyanheads/mcp-ts-core';
import { CanvasIdSchema } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getToolSwitches } from '@/config/server-config.js';
import { dataframeError } from '@/mcp-server/tools/dataframe-errors.js';
import { Notices, noticeEnrichment, noticeTrailer } from '@/mcp-server/tools/notices.js';
import { code } from '@/mcp-server/tools/shared-output.js';
import { inline } from '@/mcp-server/tools/submitter-text.js';
import { dropTable } from '@/services/canvas/canvas-accessor.js';

const definition = tool('ncbigeo_dataframe_drop', {
  description:
    'Delete a staged table before its canvas expires. Returns dropped: false when nothing matched.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },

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
      reason: 'call_timed_out',
      code: JsonRpcErrorCode.Timeout,
      when: 'Another call kept writing to the canvas until the 50-second limit of this one',
      retryable: true,
      recovery: 'Another call is still staging data on this canvas. Repeat this call when it ends.',
      thrownBy: 'service',
    },
  ],

  input: z.object({
    canvas_id: CanvasIdSchema.describe(
      'The canvasId a call with stage returned: 10 characters. Not a table name.',
    ),
    table: z
      .string()
      .describe('The table or view to delete, by its name in ncbigeo_dataframe_describe.'),
  }),

  output: z.object({
    table: z.string().describe('The name that was passed.'),
    dropped: z.boolean().describe('Whether anything was deleted.'),
    removed: z
      .array(z.string())
      .describe('Names deleted: a view goes with its _wide table, and the reverse.'),
  }),

  enrichment: noticeEnrichment,
  enrichmentTrailer: noticeTrailer,

  async handler({ canvas_id: canvasId, table }, ctx) {
    const removed = await dropTable(canvasId, table.trim(), ctx).catch((error: unknown) => {
      throw dataframeError(error);
    });
    const dropped = removed.length > 0;
    const notices = new Notices();
    if (!dropped) {
      notices.add('Nothing was deleted: the canvas has expired, or has no table of this name.');
    }
    notices.write(ctx);
    return { table, dropped, removed };
  },

  format: ({ table, dropped, removed }) => [
    {
      type: 'text',
      text: `Table: ${inline(table)}\n\nDropped: ${dropped}. Removed: ${removed.map(code).join(', ') || 'nothing'}.`,
    },
  ],
});

/** The definition as this deployment registers it. */
export const dataframeDropTool = getToolSwitches().dataframeDropEnabled
  ? definition
  : disabledTool(definition, {
      reason: 'Dropping tables is turned off in this deployment. Tables expire with their canvas.',
      hint: 'NCBIGEO_DATAFRAME_DROP_ENABLED=true',
    });
