/**
 * @fileoverview Tests for the two slots that large reads share across the process.
 * @module tests/services/ncbi/large-reads.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it } from 'vitest';
import { largeReadSlot } from '@/services/ncbi/large-reads.js';
import { outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { expectFreeLargeReads } from '../../helpers/services.js';

const clock = useFakeClock();

afterEach(() => expectFreeLargeReads());

/** Whether a slot came without waiting for anything. */
async function isServed(slot: Promise<Disposable>): Promise<boolean> {
  let served = false;
  slot.then(
    () => {
      served = true;
    },
    () => undefined,
  );
  await clock.tick();
  return served;
}

describe('largeReadSlot', () => {
  it('serves two readers, and a third when one of them is done', async () => {
    const first = await largeReadSlot(testContext());
    const second = await largeReadSlot(testContext());
    const third = largeReadSlot(testContext());
    expect(await isServed(third)).toBe(false);
    first[Symbol.dispose]();
    expect(await isServed(third)).toBe(true);
    second[Symbol.dispose]();
    (await third)[Symbol.dispose]();
  });

  it('is given back when the scope that holds it throws', async () => {
    const read = async () => {
      using _slot = await largeReadSlot(testContext());
      throw new Error('damaged file');
    };
    for (let turn = 0; turn < 3; turn++) await expect(read()).rejects.toThrow('damaged file');
    await expectFreeLargeReads();
  });

  it('fails rate_limited after 20 seconds in line, with a wait to pass on', async () => {
    const holders = await Promise.all([largeReadSlot(testContext()), largeReadSlot(testContext())]);
    const third = outcome(largeReadSlot(testContext()));
    await clock.advance(20_000);
    expect(await third).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      message: 'Other large files are being read, and the line is longer than this call can wait.',
      data: { reason: 'rate_limited', retryAfter: 20 },
    });
    for (const holder of holders) holder[Symbol.dispose]();
  });

  it('fails call_timed_out when the call ends first', async () => {
    const late = testContext();
    await clock.advance(40_000);
    const holders = await Promise.all([largeReadSlot(testContext()), largeReadSlot(testContext())]);
    const third = outcome(largeReadSlot(late));
    await clock.advance(10_000);
    expect(await third).toMatchObject({ data: { reason: 'call_timed_out' } });
    for (const holder of holders) holder[Symbol.dispose]();
  });

  it('leaves the line when the caller cancels, and takes no slot', async () => {
    const holders = await Promise.all([largeReadSlot(testContext()), largeReadSlot(testContext())]);
    const caller = new AbortController();
    const third = outcome(largeReadSlot(testContext({ signal: caller.signal })));
    await clock.tick();
    caller.abort(new DOMException('stopped', 'AbortError'));
    expect(await third).not.toHaveProperty('data.reason');
    for (const holder of holders) holder[Symbol.dispose]();
  });
});
