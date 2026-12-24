/**
 * @fileoverview Slots that work of one kind shares over the whole process, with a line in front of them.
 * @module services/ncbi/slot-line
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError, rateLimited } from '@cyanheads/mcp-ts-core/errors';
import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { callSignal, reasonOf, renameBudgetError } from './call-budget.js';
import { MAX_QUEUE_WAIT_MS } from './limits.js';

/**
 * Returns the function that waits for a slot, which is held until disposed: `using slot = await take(ctx);`. It
 * fails `rate_limited` with `busy` as the message after 20 seconds in line.
 */
export function createSlotLine(
  name: string,
  { slots, busy }: { slots: number; busy: string },
): (ctx: Context) => Promise<Disposable> {
  const pacer = createPacer({ name, maxConcurrent: slots });
  return async (ctx) => {
    const { promise: slot, resolve, reject } = Promise.withResolvers<Disposable>();
    const hold = () => {
      const { promise: held, resolve: release } = Promise.withResolvers<void>();
      resolve({ [Symbol.dispose]: release });
      return held;
    };
    pacer.run(hold, { signal: callSignal(ctx), maxWaitMs: MAX_QUEUE_WAIT_MS }).catch(reject);
    try {
      return await slot;
    } catch (error) {
      if (error instanceof McpError && reasonOf(error) === 'pacer_shed') {
        throw rateLimited(
          busy,
          { reason: 'rate_limited', retryAfter: error.data?.retryAfter },
          { cause: error },
        );
      }
      throw renameBudgetError(error, ctx);
    }
  };
}
