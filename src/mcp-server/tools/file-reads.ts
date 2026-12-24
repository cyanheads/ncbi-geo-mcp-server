/**
 * @fileoverview From the file names a caller gives to open tables, and what became of the files that did not open.
 * @module mcp-server/tools/file-reads
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { FileOutcome } from '@/services/files/file-errors.js';
import { submitterFile } from '@/services/files/file-url.js';
import { reasonOf, remainingMs } from '@/services/ncbi/call-budget.js';
import type { Gap, OpenTable, RemoteFile } from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';

/** A file a caller asked for, with the words it was asked for by. */
export interface AskedFile {
  file: RemoteFile;
  input: string;
}

/** A file that was not read, however often it is asked for. */
export interface RefusedFile {
  file: Pick<RemoteFile, 'name' | 'url' | 'gsm'>;
  outcome: FileOutcome;
  reason: string;
}

/** The files named, each once, and the names no file of GEO can have. */
export function askedFiles(inputs: readonly string[]): {
  asked: AskedFile[];
  invalid: RefusedFile[];
} {
  const asked = new Map<string, AskedFile>();
  const invalid: RefusedFile[] = [];
  for (const input of inputs) {
    try {
      const file = submitterFile(input);
      const address = file.url ?? file.name;
      if (!asked.has(address)) asked.set(address, { input, file });
    } catch (error) {
      if (!(error instanceof Error && reasonOf(error) === 'invalid_file')) throw error;
      invalid.push({ file: { name: input }, outcome: 'failed', reason: error.message });
    }
  }
  return { asked: [...asked.values()], invalid };
}

/** No file is started with less of the call left, so that the rows of those already read can still be returned. */
const TIME_FOR_ANSWER_MS = 20_000;

const OUTCOMES: ReadonlySet<string> = new Set<FileOutcome>([
  'unsupported_format',
  'too_large',
  'not_found',
  'failed',
]);

const isOutcome = (reason: string | undefined): reason is FileOutcome =>
  reason !== undefined && OUTCOMES.has(reason);

/** Failures of NCBI, after which the next file may still arrive. */
const OUTAGES: ReadonlySet<string | undefined> = new Set(['upstream_unavailable', 'rate_limited']);

export interface FileReads {
  /** Files there was no time for, as the caller named them. */
  deferred: string[];
  /** One for each file NCBI did not deliver. */
  gaps: Gap[];
  /** The first failure behind {@link gaps}. */
  outage?: unknown;
  refused: RefusedFile[];
  tables: OpenTable[];
}

/**
 * Opens files one after the other, so that when they do not all fit under the limits they share, it is the later
 * ones that are refused. Throws `unknown_sheet`, `call_timed_out`, and the caller's cancellation.
 */
export async function openFiles(
  asked: readonly AskedFile[],
  options: { sheet?: string; headerRow?: number },
  ctx: Context,
): Promise<FileReads> {
  const reads: FileReads = { tables: [], refused: [], deferred: [], gaps: [] };
  for (const [place, { file, input }] of asked.entries()) {
    if (place > 0 && remainingMs(ctx) < TIME_FOR_ANSWER_MS) {
      reads.deferred.push(input);
      continue;
    }
    try {
      reads.tables.push(await getServices().tables.open(file, options, ctx));
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const reason = reasonOf(error);
      if (isOutcome(reason)) {
        reads.refused.push({ file, outcome: reason, reason: error.message });
      } else if (OUTAGES.has(reason)) {
        reads.outage ??= error;
        reads.gaps.push({ part: file.name, reason: error.message });
      } else {
        throw error;
      }
    }
  }
  return reads;
}
