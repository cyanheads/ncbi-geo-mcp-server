/**
 * @fileoverview Loads sample sheets, expression matrices, and submitter tables into DuckDB under names a caller can predict, each with a record of its source.
 * @module services/canvas/staging-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { remainingMs } from '@/services/ncbi/call-budget.js';
import type { StagingService } from '@/services/services.js';
import { dropCanvas, withCanvas } from './canvas-accessor.js';
import { fileStage, studyOfFiles } from './file-stage.js';
import { matrixStage, totalsStage } from './matrix-stage.js';
import { sampleSheetStage } from './sample-sheet-stage.js';
import { writeStage } from './stage-writer.js';

/**
 * Builds the staging service. Stages of one canvas take turns, and a matrix opens its own large-read slot, so
 * call no stage while holding a slot. Stage a call's samples first: files of single samples take their study
 * from that table. `MatrixSelection.totals` follow `MatrixSelection.samples`, one for each.
 */
export function createStagingService(): StagingService {
  /** Canvases minted for calls that have not finished. Once such a call has ended, nobody knows the ID. */
  const unfinished = new Map<string, { endsAt: number; tenantId: string | undefined }>();

  /** Frees the places that failed calls hold under the tenant's canvas limit. */
  async function dropAbandoned(ctx: Context): Promise<void> {
    for (const [canvasId, { endsAt, tenantId }] of unfinished) {
      if (tenantId !== ctx.tenantId || endsAt > Date.now()) continue;
      unfinished.delete(canvasId);
      await dropCanvas(canvasId, ctx);
    }
  }

  return {
    async open(canvasId, ctx) {
      if (canvasId === undefined) await dropAbandoned(ctx);
      const opened = await withCanvas(canvasId, ctx, (canvas) => canvas.canvasId);
      if (canvasId === undefined) {
        const endsAt = Date.now() + remainingMs(ctx);
        unfinished.set(opened, { endsAt, tenantId: ctx.tenantId });
      }
      return { canvasId: opened, tables: [], replaced: [] };
    },

    async samples(sheet, samples, target, ctx) {
      await writeStage(sampleSheetStage(sheet, samples, ctx), target, ctx);
    },

    async matrix(ref, selection, annotation, target, ctx) {
      const matrix = matrixStage(ref, selection, annotation, ctx);
      if (!matrix) return;
      const totals = totalsStage(ref, selection, ctx);
      await writeStage(matrix, target, ctx);
      if (totals) await writeStage(totals, target, ctx);
    },

    async file(tables, match, selection, target, ctx) {
      const files = tables.map(({ file }) => file);
      const study = await studyOfFiles(files, target, ctx);
      await writeStage(fileStage(tables, match, selection, study, ctx), target, ctx);
    },

    finish(target, ctx) {
      return withCanvas(target.canvasId, ctx, ({ expiresAt }) => {
        unfinished.delete(target.canvasId);
        return {
          ...target,
          expiresAt,
          next: `Call ncbigeo_dataframe_describe with canvas_id ${target.canvasId} for columns, then ncbigeo_dataframe_query.`,
        };
      });
    },
  };
}
