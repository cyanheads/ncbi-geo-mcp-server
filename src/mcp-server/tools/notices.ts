/**
 * @fileoverview The `notice` every tool declares: collected in parts, written once.
 * @module mcp-server/tools/notices
 */

import { z } from '@cyanheads/mcp-ts-core';
import { quoted } from './submitter-text.js';

/** A tool's `enrichment` block. */
export const noticeEnrichment = {
  notice: z
    .string()
    .optional()
    .describe('What to know before using this result. Absent when there is nothing to add.'),
};

/**
 * A tool's `enrichmentTrailer`, declared beside {@link noticeEnrichment}. A notice can hold submitter text and
 * the framework writes it as live Markdown, so this encodes it for `content[]` alone.
 */
export const noticeTrailer = {
  notice: { render: (notice: string | undefined) => quoted(notice ?? '') },
};

/** Collects the parts of a call's notice, in plain text. `ctx.enrich.notice` keeps only its last call. */
export class Notices {
  readonly #parts: string[] = [];

  add(part: string): void {
    this.#parts.push(part);
  }

  /** Writes every part as one notice, or nothing when there are none. Call it once, before the handler returns. */
  write(ctx: { enrich: { notice(text: string): void } }): void {
    if (this.#parts.length > 0) ctx.enrich.notice(this.#parts.join(' '));
  }
}
