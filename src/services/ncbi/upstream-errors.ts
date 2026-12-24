/**
 * @fileoverview The declared failures of an NCBI host, and the mapping of the framework's fetch, pacer, and retry errors onto them.
 * @module services/ncbi/upstream-errors
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import {
  JsonRpcErrorCode,
  McpError,
  rateLimited,
  serviceUnavailable,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { callSignal, callTimedOut, reasonOf, renameBudgetError } from './call-budget.js';
import type { NcbiHost } from './hosts.js';

/**
 * The declared `upstream_unavailable` failure. `problem` finishes the sentence `NCBI's {label} …` and never
 * quotes the upstream's own text.
 */
export function upstreamUnavailable(
  host: NcbiHost,
  problem: string,
  details: { status?: number; retryAfter?: number } = {},
  cause?: unknown,
): McpError {
  return serviceUnavailable(
    `NCBI's ${host.label} ${problem}.`,
    { reason: 'upstream_unavailable', host: host.hostname, part: host.label, ...details },
    { cause },
  );
}

/** `upstream_unavailable` for an answer that arrived whole and is not what the host sends for this request. */
export function unrecognizedAnswer(host: NcbiHost, cause?: unknown): McpError {
  return upstreamUnavailable(host, 'sent an answer this server does not recognize', {}, cause);
}

/**
 * `upstream_unavailable` for an answer that broke off or ended early. `retryRead` repeats a read that fails
 * with it; the request itself has already succeeded, so nothing else does.
 */
export function incompleteAnswer(host: NcbiHost, cause?: unknown): McpError {
  return serviceUnavailable(
    `NCBI's ${host.label} stopped sending before its answer was complete.`,
    {
      reason: 'upstream_unavailable',
      host: host.hostname,
      part: host.label,
      incomplete: true,
    },
    { cause },
  );
}

/** Whether an error is an {@link incompleteAnswer}. */
export function isIncompleteAnswer(error: unknown): boolean {
  return error instanceof McpError && error.data?.incomplete === true;
}

/**
 * A file over one of the read limits. Internal: a caller turns it into the `too_large` outcome or a gap.
 * `sizeBytes` is present when the size was known before reading.
 */
export function readLimitExceeded(limitBytes: number, sizeBytes?: number): McpError {
  const limit = `${Math.round(limitBytes / (1024 * 1024))} MB`;
  return validationError(`The file is over the ${limit} read limit.`, {
    reason: 'read_limit_exceeded',
    limitBytes,
    ...(sizeBytes !== undefined && { sizeBytes }),
  });
}

/** A Series Matrix whose cells hold text. Internal: a caller turns it into the `not_numeric` outcome. */
export function matrixNotNumeric(gsm: string, rowNumber: number): McpError {
  return validationError(
    `The matrix holds text where values belong, such as genotype calls. The first is that of ${gsm} in table row ${rowNumber}.`,
    { reason: 'matrix_not_numeric' },
  );
}

/** Seconds to wait, from delta-seconds or an HTTP date. */
function retryAfterSeconds(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.ceil(value) : undefined;
  if (typeof value !== 'string') return;
  if (/^\s*\d+\s*$/.test(value)) return Number(value);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

/**
 * The declared failure for an error the framework's fetch, pacer, or retry raised on a request to `host`.
 * A caller's cancellation, an error that is already declared, and a programming error come back unchanged.
 * `gateMs` is how long this process holds back its own requests to the host, for a 429 that names no wait.
 */
export function renameUpstreamError(
  error: unknown,
  host: NcbiHost,
  ctx: Context,
  gateMs = 0,
): unknown {
  if (ctx.signal.aborted) return error;
  if (callSignal(ctx).aborted) return renameBudgetError(error, ctx);
  if (!(error instanceof McpError)) return error;

  const { data } = error;
  const reason = reasonOf(error);
  if (reason === 'retry_deadline_exceeded') return callTimedOut(error);
  const retryAfter = retryAfterSeconds(data?.retryAfter);

  if (reason === 'pacer_shed') {
    return rateLimited(
      `Requests to NCBI's ${host.label} are queued for longer than this call can wait.`,
      { reason: 'rate_limited', host: host.hostname, retryAfter: Math.max(1, retryAfter ?? 1) },
      { cause: error },
    );
  }
  if (reason !== undefined) return error;
  if (error.code === JsonRpcErrorCode.RateLimited) {
    return rateLimited(
      `NCBI's ${host.label} is limiting requests.`,
      {
        reason: 'rate_limited',
        host: host.hostname,
        retryAfter: Math.max(1, retryAfter ?? Math.ceil(gateMs / 1000)),
      },
      { cause: error },
    );
  }
  const status = data?.status;
  if (typeof status === 'number') {
    return upstreamUnavailable(
      host,
      `answered with HTTP status ${status}`,
      { status, ...(retryAfter !== undefined && { retryAfter }) },
      error,
    );
  }
  if (
    error.code === JsonRpcErrorCode.ServiceUnavailable ||
    error.code === JsonRpcErrorCode.Timeout
  ) {
    return upstreamUnavailable(host, 'did not answer', {}, error);
  }
  return error;
}
