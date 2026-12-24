/**
 * @fileoverview Retries bounded by the call's budget, for a single request and for a whole streamed read.
 * @module services/ncbi/retry-read
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { withRetry } from '@cyanheads/mcp-ts-core/utils';
import {
  callSignal,
  callTimedOut,
  reasonOf,
  remainingMs,
  renameBudgetError,
} from './call-budget.js';
import { isIncompleteAnswer } from './upstream-errors.js';

/**
 * Runs `attempt` up to three times while `isTransient` accepts its typed error. Throws the last attempt's own
 * error, without the retry helper's additions, or the helper's `retry_deadline_exceeded`.
 */
export async function retryWithinBudget<T>(
  operation: string,
  ctx: Context,
  isTransient: (error: McpError) => boolean,
  attempt: () => Promise<T>,
): Promise<T> {
  try {
    return await withRetry(attempt, {
      maxRetries: 2,
      baseDelayMs: 500,
      operation,
      context: ctx,
      signal: callSignal(ctx),
      deadlineMs: remainingMs(ctx),
      isTransient: (error) => error instanceof McpError && isTransient(error),
    });
  } catch (error) {
    const exhausted =
      error instanceof McpError &&
      error.data?.retryAttempts !== undefined &&
      reasonOf(error) !== 'retry_deadline_exceeded';
    throw exhausted ? error.cause : error;
  }
}

/**
 * Repeats a whole read, request and parsing together, when its body breaks off or ends early. Wrap every read of
 * an `NcbiHttp.staticFile` or `NcbiHttp.viewer` body in it, except rows streaming into a canvas. A request that
 * fails before its body has already been retried and is not repeated here. `read` must start over on each run.
 */
export async function retryRead<T>(
  operation: string,
  ctx: Context,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await retryWithinBudget(operation, ctx, isIncompleteAnswer, read);
  } catch (error) {
    if (reasonOf(error) === 'retry_deadline_exceeded') throw callTimedOut(error);
    throw renameBudgetError(error, ctx);
  }
}
