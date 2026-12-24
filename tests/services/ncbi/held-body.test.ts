/**
 * @fileoverview Tests for a response body that says when its reader is done with it.
 * @module tests/services/ncbi/held-body.test
 */

import { describe, expect, it } from 'vitest';
import { type HeldBody, holdBody } from '@/services/ncbi/held-body.js';
import { outcome } from '../../helpers/context.js';

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

interface Source {
  aborted: unknown[];
  caller: AbortController;
  cancelled: unknown[];
  held: HeldBody;
  isClosed(): Promise<boolean>;
}

/** A held body over `chunks`, after which the source closes, fails, or stays silent. */
function hold(chunks: string[], then: 'close' | 'fail' | 'stall' = 'close'): Source {
  const cancelled: unknown[] = [];
  const aborted: unknown[] = [];
  const caller = new AbortController();
  const left = [...chunks];
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = left.shift();
      if (next !== undefined) return controller.enqueue(new Uint8Array(Buffer.from(next)));
      if (then === 'close') return controller.close();
      if (then === 'fail') return controller.error(new TypeError('terminated'));
      return new Promise<void>(() => undefined);
    },
    cancel(reason) {
      cancelled.push(reason);
    },
  });
  const response = new Response(body, { status: 206, headers: { 'content-length': '9' } });
  Object.defineProperty(response, 'url', { value: 'https://ftp.ncbi.nlm.nih.gov/geo/a' });
  const held = holdBody(response, {
    signal: caller.signal,
    abortExchange: (reason) => aborted.push(reason),
    rename: (error) => new Error('renamed', { cause: error }),
  });
  let closed = false;
  held.closed.then(() => {
    closed = true;
  });
  const isClosed = async () => {
    await turn();
    return closed;
  };
  return { held, caller, cancelled, aborted, isClosed };
}

describe('holdBody', () => {
  it('keeps the status, the headers, the address, and the bytes', async () => {
    const { held, isClosed } = hold(['one ', 'two']);
    expect(held.response.status).toBe(206);
    expect(held.response.headers.get('content-length')).toBe('9');
    expect(held.response.url).toBe('https://ftp.ncbi.nlm.nih.gov/geo/a');
    expect(await isClosed()).toBe(false);
    expect(await held.response.text()).toBe('one two');
    expect(await isClosed()).toBe(true);
  });

  it('is over at once for an answer without a body', async () => {
    const response = new Response(null, { status: 204 });
    const held = holdBody(response, {
      signal: new AbortController().signal,
      abortExchange: () => undefined,
      rename: (error) => error,
    });
    await held.closed;
    expect(held.response).toBe(response);
  });

  it('is over when the reader cancels, which ends the request behind it', async () => {
    const { held, cancelled, aborted, isClosed } = hold(['one', 'two'], 'stall');
    await held.response.body?.cancel('enough');
    expect(await isClosed()).toBe(true);
    expect([cancelled, aborted]).toEqual([['enough'], ['enough']]);
  });

  it('is over when the source fails, and the reader sees the renamed error', async () => {
    const { held, isClosed } = hold(['one'], 'fail');
    expect(await outcome(held.response.text())).toMatchObject({
      message: 'renamed',
      cause: { message: 'terminated' },
    });
    expect(await isClosed()).toBe(true);
  });

  it('is over when the signal fires, a silent read included', async () => {
    const { held, caller, cancelled, aborted, isClosed } = hold([], 'stall');
    const read = outcome(held.response.text());
    await turn();
    const reason = new Error('budget');
    caller.abort(reason);
    expect(await read).toMatchObject({ message: 'renamed', cause: reason });
    expect(await isClosed()).toBe(true);
    expect([cancelled, aborted]).toEqual([[reason], [reason]]);
  });

  it('is over when the signal fires and nothing reads the body', async () => {
    const { held, caller, isClosed } = hold(['one'], 'stall');
    caller.abort();
    expect(await isClosed()).toBe(true);
    expect(await outcome(held.response.text())).toMatchObject({ message: 'renamed' });
  });

  it('is over from the start when the signal had fired before', async () => {
    const response = new Response('late');
    const held = holdBody(response, {
      signal: AbortSignal.abort(new Error('budget')),
      abortExchange: () => undefined,
      rename: (error) => error,
    });
    await held.closed;
    expect(await outcome(held.response.text())).toMatchObject({ message: 'budget' });
  });
});
