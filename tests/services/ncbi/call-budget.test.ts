/**
 * @fileoverview Tests for the 50 seconds of a call, and for parts of an answer that it can do without.
 * @module tests/services/ncbi/call-budget.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import {
  configurationError,
  JsonRpcErrorCode,
  McpError,
  notFound,
  rateLimited,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  callSignal,
  callTimedOut,
  checkBudget,
  optionalPart,
  reasonOf,
  remainingMs,
  renameBudgetError,
} from '@/services/ncbi/call-budget.js';
import { STATIC_HOST } from '@/services/ncbi/hosts.js';
import type { Gap } from '@/services/ncbi/types.js';
import { readLimitExceeded, upstreamUnavailable } from '@/services/ncbi/upstream-errors.js';
import { logged, outcome, testContext } from '../../helpers/context.js';
import { START, useFakeClock } from '../../helpers/fake-clock.js';

const clock = useFakeClock();

/** Work that ends only with its call's signal, as a request to a stalled host does. */
const stalls = (ctx: Context) =>
  new Promise<never>((_resolve, reject) => {
    const signal = callSignal(ctx);
    signal.addEventListener('abort', () => reject(renameBudgetError(signal.reason, ctx)), {
      once: true,
    });
  });

describe('the budget of a call', () => {
  it('is 50 seconds from the time in its context', async () => {
    const ctx = testContext();
    expect(remainingMs(ctx)).toBe(50_000);
    await clock.advance(20_000);
    expect(remainingMs(ctx)).toBe(30_000);
    expect(callSignal(ctx).aborted).toBe(false);
    await clock.advance(30_000);
    expect(remainingMs(ctx)).toBe(0);
    expect(callSignal(ctx).aborted).toBe(true);
    await clock.advance(1000);
    expect(remainingMs(ctx)).toBe(0);
  });

  it('counts what passed before anything asked for it', async () => {
    const ctx = testContext();
    await clock.advance(49_000);
    expect(remainingMs(ctx)).toBe(1000);
  });

  it('is over at once for a call that began long ago', () => {
    const ctx = { ...testContext(), timestamp: new Date(START.getTime() - 60_000).toISOString() };
    expect(callSignal(ctx).aborted).toBe(true);
    expect(() => checkBudget(ctx)).toThrow(callTimedOut().message);
  });

  it('is one signal for everything in the call', () => {
    const ctx = testContext();
    expect(callSignal(ctx)).toBe(callSignal(ctx));
    expect(callSignal(testContext())).not.toBe(callSignal(ctx));
  });

  it('ends with the caller’s cancellation, whose reason it keeps', () => {
    const caller = new AbortController();
    const ctx = testContext({ signal: caller.signal });
    const signal = callSignal(ctx);
    const reason = new Error('stopped');
    caller.abort(reason);
    expect(signal.reason).toBe(reason);
  });
});

describe('checkBudget', () => {
  it('lets a loop go on while there is time', () => {
    expect(() => checkBudget(testContext())).not.toThrow();
  });

  it('fails call_timed_out once there is none', async () => {
    const ctx = testContext();
    await clock.advance(50_000);
    expect(() => checkBudget(ctx)).toThrow(
      expect.objectContaining({
        code: JsonRpcErrorCode.Timeout,
        data: { reason: 'call_timed_out' },
      }),
    );
  });

  it('reads the clock too, since no timer fires while a loop is busy', () => {
    const ctx = testContext();
    const signal = callSignal(ctx);
    // The clock moves on and the timer that would end the call has had no turn.
    const now = Date.now;
    Date.now = () => START.getTime() + 50_000;
    try {
      expect(signal.aborted).toBe(false);
      expect(() => checkBudget(ctx)).toThrow('The call ran out of time.');
    } finally {
      Date.now = now;
    }
  });

  it('throws the caller’s own reason after a cancellation', () => {
    const reason = new DOMException('stopped', 'AbortError');
    const ctx = testContext({ signal: AbortSignal.abort(reason) });
    expect(() => checkBudget(ctx)).toThrow(reason);
  });
});

describe('renameBudgetError', () => {
  it('leaves an error alone while the call has time', () => {
    const error = new Error('something else');
    expect(renameBudgetError(error, testContext())).toBe(error);
  });

  it('names an error that the end of the budget caused, and keeps it as the cause', async () => {
    const ctx = testContext();
    await clock.advance(50_000);
    const error = new Error('Query cancelled');
    const renamed = renameBudgetError(error, ctx) as McpError;
    expect(reasonOf(renamed)).toBe('call_timed_out');
    expect(renamed.cause).toBe(error);
    expect(renameBudgetError(renamed, ctx)).toBe(renamed);
  });

  it('leaves the caller’s cancellation alone, even after the budget has ended too', async () => {
    const caller = new AbortController();
    const ctx = testContext({ signal: caller.signal });
    await clock.advance(50_000);
    caller.abort();
    const error = new Error('Query cancelled');
    expect(renameBudgetError(error, ctx)).toBe(error);
  });
});

describe('optionalPart', () => {
  const unavailable = () => upstreamUnavailable(STATIC_HOST, 'did not answer');

  it('gives what was read, and no gap', async () => {
    const gaps: Gap[] = [];
    expect(await optionalPart('names', gaps, testContext(), async () => 5)).toBe(5);
    expect(gaps).toEqual([]);
  });

  it.each([
    ['a host that is down', unavailable, "NCBI's file server did not answer."],
    ['a limit on requests', () => rateLimited('Wait.', { reason: 'rate_limited' }), 'Wait.'],
    [
      'a file over the limit',
      () => readLimitExceeded(300 * 1024 * 1024),
      'The file is over the 300 MB read limit.',
    ],
    ['a rejected key', () => configurationError('Check NCBI_API_KEY.'), 'Check NCBI_API_KEY.'],
    [
      'a call without time',
      () => callTimedOut(),
      'The call ran out of time. One call has 50 seconds.',
    ],
  ])('turns %s into a gap that says why, and logs it', async (_case, failure, reason) => {
    const gaps: Gap[] = [];
    const ctx = testContext();
    const read = optionalPart('curated groups', gaps, ctx, () => Promise.reject(failure()));
    expect(await read).toBeUndefined();
    expect(gaps).toEqual([{ part: 'curated groups', reason }]);
    expect(logged(ctx)).toEqual(['Part of an answer left out']);
  });

  it.each([
    ['a missing record', notFound('gone', { reason: 'accession_not_found' })],
    ['a bad input', validationError('no', { reason: 'unknown_attribute' })],
    ['a programming error', new TypeError('x is not a function')],
  ])('throws %s', async (_case, failure) => {
    const gaps: Gap[] = [];
    const read = optionalPart('names', gaps, testContext(), () => Promise.reject(failure));
    await expect(read).rejects.toBe(failure);
    expect(gaps).toEqual([]);
  });

  it('gives up on a stalled part five seconds before the call ends', async () => {
    const gaps: Gap[] = [];
    const ctx = testContext();
    await clock.advance(10_000);
    let ended = false;
    const read = optionalPart('names', gaps, ctx, stalls).finally(() => {
      ended = true;
    });
    await clock.advance(34_999);
    expect(ended).toBe(false);
    await clock.advance(1);
    expect(await read).toBeUndefined();
    expect(gaps).toHaveLength(1);
    expect(callSignal(ctx).aborted).toBe(false);
    expect(remainingMs(ctx)).toBe(5000);
  });

  it('gives up sooner on a part that something else can stand in for', async () => {
    const gaps: Gap[] = [];
    const read = optionalPart('viewer', gaps, testContext(), stalls, { maxMs: 20_000 });
    await clock.advance(20_000);
    expect(await read).toBeUndefined();
    expect(gaps[0]?.reason).toContain('longer than the time this call keeps for it');
  });

  it('says that the call ran out of time where that, and not the limit of the part, ended it', async () => {
    const gaps: Gap[] = [];
    const ctx = testContext();
    await clock.advance(40_000);
    const read = optionalPart('viewer', gaps, ctx, stalls, { maxMs: 20_000 });
    await clock.advance(5000);
    await read;
    expect(gaps[0]?.reason).toContain('The call ran out of time.');
  });

  it('never gives a part more time than the call has', async () => {
    const ctx = testContext();
    await clock.advance(40_000);
    const lefts: number[] = [];
    const read = async (part: Context) => lefts.push(remainingMs(part));
    await optionalPart('viewer', [], ctx, read, { maxMs: 20_000 });
    expect(lefts).toEqual([5000]);
  });

  it('leaves a part inside a part ten seconds before the end', async () => {
    const lefts: number[] = [];
    await optionalPart('outer', [], testContext(), (outer) =>
      optionalPart('inner', [], outer, async (inner) => lefts.push(remainingMs(inner))),
    );
    expect(lefts).toEqual([40_000]);
  });

  it('throws the caller’s cancellation, and reports no gap for it', async () => {
    const caller = new AbortController();
    const gaps: Gap[] = [];
    const ctx = testContext({ signal: caller.signal });
    const read = outcome(optionalPart('names', gaps, ctx, stalls));
    const reason = new DOMException('stopped', 'AbortError');
    caller.abort(reason);
    expect(await read).toBe(reason);
    expect(gaps).toEqual([]);
  });

  it('throws after a cancellation even when the part failed as an outage', async () => {
    const caller = new AbortController();
    const gaps: Gap[] = [];
    const ctx = testContext({ signal: caller.signal });
    const failure = unavailable();
    const read = optionalPart('names', gaps, ctx, async () => {
      caller.abort();
      throw failure;
    });
    await expect(read).rejects.toBe(failure);
    expect(gaps).toEqual([]);
  });
});

describe('reasonOf', () => {
  it('reads the reason of a typed error alone', () => {
    expect(reasonOf(callTimedOut())).toBe('call_timed_out');
    expect(reasonOf(new McpError(JsonRpcErrorCode.Timeout, 'x'))).toBeUndefined();
    expect(reasonOf(new McpError(JsonRpcErrorCode.Timeout, 'x', { reason: 5 }))).toBeUndefined();
    expect(reasonOf({ data: { reason: 'call_timed_out' } })).toBeUndefined();
  });
});
