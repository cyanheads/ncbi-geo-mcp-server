/**
 * @fileoverview The 50-second budget one tool call shares across every request, queue wait, parse loop, and canvas operation.
 * @module services/ncbi/call-budget
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, timeout } from '@cyanheads/mcp-ts-core/errors';
import { CALL_BUDGET_MS, OPTIONAL_PART_MARGIN_MS } from './limits.js';
import type { Gap } from './types.js';

interface Budget {
  /** The context the call began with, the same for every part of it. */
  call: Context;
  endsAt: number;
  signal: AbortSignal;
}

/** Keyed by the context object, so every service in a call shares one signal and one timer. */
const budgets = new WeakMap<Context, Budget>();

/**
 * A controller and a timer rather than `AbortSignal.any` over `AbortSignal.timeout`: the pending timer keeps
 * the controller reachable for as long as a body streams, where a composed signal can be collected before it fires.
 */
function startBudget(call: Context, parent: AbortSignal, endsAt: number): Budget {
  const controller = new AbortController();
  const expire = () =>
    controller.abort(new DOMException('The call reached its time limit.', 'TimeoutError'));
  const left = endsAt - Date.now();
  if (parent.aborted) {
    controller.abort(parent.reason);
  } else if (left <= 0) {
    expire();
  } else {
    const onParentAbort = () => {
      clearTimeout(timer);
      controller.abort(parent.reason);
    };
    const timer = setTimeout(() => {
      parent.removeEventListener('abort', onParentAbort);
      expire();
    }, left);
    timer.unref();
    parent.addEventListener('abort', onParentAbort, { once: true });
  }
  return { call, endsAt, signal: controller.signal };
}

function budgetFor(ctx: Context): Budget {
  let budget = budgets.get(ctx);
  if (!budget) {
    budget = startBudget(ctx, ctx.signal, Date.parse(ctx.timestamp) + CALL_BUDGET_MS);
    budgets.set(ctx, budget);
  }
  return budget;
}

/** Milliseconds left of the call's budget, never negative. Pass it to `withRetry` as `deadlineMs`. */
export function remainingMs(ctx: Context): number {
  return Math.max(0, budgetFor(ctx).endsAt - Date.now());
}

/**
 * The call's one signal: the caller's cancellation, or the end of the budget. Every fetch, queue wait, parse
 * loop, and canvas operation takes this one, never `ctx.signal`.
 */
export function callSignal(ctx: Context): AbortSignal {
  return budgetFor(ctx).signal;
}

/** One object for the whole of a call, as the key of what its parts share. */
export function callOf(ctx: Context): Context {
  return budgetFor(ctx).call;
}

/** The declared `call_timed_out` failure. */
export function callTimedOut(cause?: unknown): McpError {
  return timeout(
    `The call ran out of time. One call has ${CALL_BUDGET_MS / 1000} seconds.`,
    { reason: 'call_timed_out' },
    { cause },
  );
}

/**
 * Names a failure the budget caused: `call_timed_out` once the budget has ended, and the error itself otherwise,
 * the caller's own cancellation included. For errors of code that was handed {@link callSignal}, such as a
 * canvas operation's `cancelled`.
 */
export function renameBudgetError(error: unknown, ctx: Context): unknown {
  if (ctx.signal.aborted || !callSignal(ctx).aborted) return error;
  return reasonOf(error) === 'call_timed_out' ? error : callTimedOut(error);
}

/**
 * Throws once the call is cancelled or out of time. For parse loops: it reads the clock as well as the signal,
 * whose timer cannot fire while a loop keeps the event loop busy.
 */
export function checkBudget(ctx: Context): void {
  const signal = callSignal(ctx);
  if (signal.aborted) throw renameBudgetError(signal.reason, ctx);
  if (remainingMs(ctx) === 0) throw callTimedOut();
}

/** `data.reason` of a typed error. */
export function reasonOf(error: unknown): string | undefined {
  if (!(error instanceof McpError)) return;
  const reason = error.data?.reason;
  return typeof reason === 'string' ? reason : undefined;
}

const GAP_REASONS: ReadonlySet<string> = new Set([
  'call_timed_out',
  'rate_limited',
  'read_limit_exceeded',
  'upstream_unavailable',
]);

/**
 * Reads a part of an answer that the answer can do without. `read` gets a context whose budget ends five
 * seconds before the call's, so a stalled host leaves time to answer with the rest. When NCBI cannot supply the
 * part, a gap named `part` is added to `gaps` and the result is `undefined`. A cancellation by the caller, a
 * missing record, and a programming error are thrown. `maxMs` ends the part earlier, when something else can stand
 * in for it, and then the gap does not say that the call ran out of time.
 */
export async function optionalPart<T>(
  part: string,
  gaps: Gap[],
  ctx: Context,
  read: (ctx: Context) => Promise<T>,
  { maxMs = CALL_BUDGET_MS }: { maxMs?: number } = {},
): Promise<T | undefined> {
  const partCtx: Context = { ...ctx };
  const budget = budgetFor(ctx);
  const lastEndsAt = budget.endsAt - OPTIONAL_PART_MARGIN_MS;
  const endsAt = Math.min(lastEndsAt, Date.now() + maxMs);
  budgets.set(partCtx, startBudget(budget.call, budget.signal, endsAt));
  try {
    return await read(partCtx);
  } catch (error) {
    if (ctx.signal.aborted || !(error instanceof McpError)) throw error;
    const degrades =
      GAP_REASONS.has(reasonOf(error) ?? '') || error.code === JsonRpcErrorCode.ConfigurationError;
    if (!degrades) throw error;
    const isOwnLimit = endsAt < lastEndsAt && reasonOf(error) === 'call_timed_out';
    const reason = isOwnLimit
      ? 'It took longer than the time this call keeps for it.'
      : error.message;
    ctx.log.warning('Part of an answer left out', { part, reason });
    gaps.push({ part, reason });
    return;
  }
}
