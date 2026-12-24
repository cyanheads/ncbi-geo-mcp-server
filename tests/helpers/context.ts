/**
 * @fileoverview Contexts of tool calls. Every call has a context of its own, since the 50-second budget is counted per context.
 *
 * ```ts
 * const ctx = testContext({ toolName: 'ncbigeo_get_samples' });
 * const later = laterCall(ctx);                  // another call of the same caller: same state, a new budget
 * const stranger = testContext({ tenantId: 'b' }); // another caller
 * const failure = await outcome(services.records.study('GSE1', ctx)); // the error, for `toMatchObject`
 * ```
 *
 * The budget starts at the context's timestamp, so make the context after {@link useFakeClock} has set the clock.
 * @module tests/helpers/context
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { createMockContext, type MockContextLogger } from '@cyanheads/mcp-ts-core/testing';

export interface TestContextOptions {
  signal?: AbortSignal;
  /** Whose state and canvases the call can reach. */
  tenantId?: string;
  /** What `sourceTool` of a staged table says. */
  toolName?: string;
}

/** The context of a call that starts now. */
export function testContext({ toolName, ...options }: TestContextOptions = {}): Context {
  return { ...createMockContext(options), ...(toolName && { extra: { toolName } }) };
}

/** Another call by the same caller, starting now, with the state the first one left. */
export function laterCall(ctx: Context, options: TestContextOptions = {}): Context {
  const { tenantId } = ctx;
  return { ...testContext({ ...(tenantId && { tenantId }), ...options }), state: ctx.state };
}

/** The messages a call logged, at any level. */
export function logged(ctx: Context): string[] {
  return (ctx.log as MockContextLogger).calls.map(({ msg }) => msg);
}

/** What a promise ends with, its value or its error, so that a failure can be waited for like a result. */
export function outcome<T>(work: Promise<T>): Promise<T | unknown> {
  return work.catch((error: unknown) => error);
}

/** The first `count` items of a generator, which is then closed as leaving a loop over it does. */
export async function take<T>(
  items: AsyncIterable<T>,
  count = Number.POSITIVE_INFINITY,
): Promise<T[]> {
  const taken: T[] = [];
  for await (const item of items) {
    taken.push(item);
    if (taken.length >= count) break;
  }
  return taken;
}
