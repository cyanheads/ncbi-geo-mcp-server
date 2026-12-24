/**
 * @fileoverview Tests for repeating a whole read when its body breaks off.
 * @module tests/services/ncbi/retry-read.test
 */

import { describe, expect, it } from 'vitest';
import { STATIC_HOST } from '@/services/ncbi/hosts.js';
import { retryRead } from '@/services/ncbi/retry-read.js';
import {
  incompleteAnswer,
  readLimitExceeded,
  unrecognizedAnswer,
  upstreamUnavailable,
} from '@/services/ncbi/upstream-errors.js';
import { outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';

const clock = useFakeClock();

/** A read that fails with each of `failures` in turn and then gives `done`. */
function failing(...failures: unknown[]) {
  const read = async () => {
    read.runs++;
    if (read.runs <= failures.length) throw failures[read.runs - 1];
    return 'done';
  };
  read.runs = 0;
  return read;
}

describe('retryRead', () => {
  it('starts over when the body broke off, up to three runs', async () => {
    const read = failing(incompleteAnswer(STATIC_HOST), incompleteAnswer(STATIC_HOST));
    expect(await clock.settle(retryRead('x', testContext(), read))).toBe('done');
    expect(read.runs).toBe(3);
  });

  it('throws the last failure as it was, without the count of runs', async () => {
    const last = incompleteAnswer(STATIC_HOST);
    const read = failing(incompleteAnswer(STATIC_HOST), incompleteAnswer(STATIC_HOST), last);
    expect(await clock.settle(outcome(retryRead('x', testContext(), read)))).toBe(last);
    expect(read.runs).toBe(3);
  });

  it.each([
    ['a request that already failed three times', upstreamUnavailable(STATIC_HOST, 'was down')],
    ['an answer of no known kind', unrecognizedAnswer(STATIC_HOST)],
    ['a file over the limit', readLimitExceeded(1)],
    ['a programming error', new TypeError('x')],
  ])('does not repeat %s', async (_case, failure) => {
    const read = failing(failure);
    expect(await outcome(retryRead('x', testContext(), read))).toBe(failure);
    expect(read.runs).toBe(1);
  });

  it('is call_timed_out when there is no time for another run', async () => {
    const ctx = testContext();
    await clock.advance(49_990);
    const read = failing(incompleteAnswer(STATIC_HOST));
    expect(await clock.settle(outcome(retryRead('x', ctx, read)))).toMatchObject({
      data: { reason: 'call_timed_out' },
    });
    expect(read.runs).toBe(1);
  });

  it('ends the wait between two runs when the caller cancels', async () => {
    const caller = new AbortController();
    const read = failing(incompleteAnswer(STATIC_HOST));
    const work = outcome(retryRead('x', testContext({ signal: caller.signal }), read));
    await clock.tick();
    const reason = new DOMException('stopped', 'AbortError');
    caller.abort(reason);
    expect(await work).toBe(reason);
    expect(read.runs).toBe(1);
  });
});
