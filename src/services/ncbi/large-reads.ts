/**
 * @fileoverview The two slots all large file reads in the process share.
 * @module services/ncbi/large-reads
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError, rateLimited } from '@cyanheads/mcp-ts-core/errors';
import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { callSignal, reasonOf, renameBudgetError } from './call-budget.js';
import { MAX_LARGE_READS, MAX_QUEUE_WAIT_MS } from './limits.js';

const slots = createPacer({ name: 'large-reads', maxConcurrent: MAX_LARGE_READS });

/**
 * Waits for one of the process's large-read slots and holds it until disposed:
 * `using slot = await largeReadSlot(ctx);` before opening a matrix, a submitter file, or a platform table, in the
 * scope that reads it to its end. Fails `rate_limited` after 20 seconds in line. Never wait for a second slot
 * while holding one: two calls doing so would each hold what the other needs.
 */
export async function largeReadSlot(ctx: Context): Promise<Disposable> {
  const { promise: slot, resolve, reject } = Promise.withResolvers<Disposable>();
  const hold = () => {
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    resolve({ [Symbol.dispose]: release });
    return held;
  };
  slots.run(hold, { signal: callSignal(ctx), maxWaitMs: MAX_QUEUE_WAIT_MS }).catch(reject);
  try {
    return await slot;
  } catch (error) {
    if (error instanceof McpError && reasonOf(error) === 'pacer_shed') {
      throw rateLimited(
        'Other large files are being read, and the line is longer than this call can wait.',
        { reason: 'rate_limited', retryAfter: error.data?.retryAfter },
        { cause: error },
      );
    }
    throw renameBudgetError(error, ctx);
  }
}
