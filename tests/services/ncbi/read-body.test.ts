/**
 * @fileoverview Tests for reading file bodies: gunzip, both size limits, early stops, and lines.
 * @module tests/services/ncbi/read-body.test
 */

import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { ByteLimits } from '@/services/ncbi/limits.js';
import { contentLength, decodedChunks, textLines } from '@/services/ncbi/read-body.js';
import { outcome, take, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { gz } from '../../helpers/fixtures.js';

const clock = useFakeClock();

const LIMITS: ByteLimits = { storedBytes: 100_000, decodedBytes: 1_000_000 };

/** A body in chunks of `size`, which says whether it was cancelled and how much was asked for. */
function body(bytes: Uint8Array, size = bytes.byteLength, headers: Record<string, string> = {}) {
  const state = { cancelled: false, sent: 0 };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (state.sent >= bytes.byteLength) return controller.close();
        controller.enqueue(new Uint8Array(bytes.subarray(state.sent, state.sent + size)));
        state.sent += size;
      },
      cancel() {
        state.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { response: new Response(stream, { headers }), state };
}

/** 2 MB that do not pack into less. */
const dense = Buffer.concat(
  Array.from({ length: 65_536 }, (_, index) => createHash('sha256').update(`${index}`).digest()),
);

const text = async (response: Response, limits = LIMITS) =>
  Buffer.concat(await take(decodedChunks(response, limits, testContext()))).toString();

const linesOf = (content: string, size?: number) =>
  take(textLines(decodedChunks(body(Buffer.from(content), size).response, LIMITS, testContext())));

describe('decodedChunks', () => {
  it('passes plain text through', async () => {
    expect(await text(body(Buffer.from('one two'), 2).response)).toBe('one two');
  });

  it('unpacks by the first two bytes, even when they come apart', async () => {
    expect(await text(body(gz('one two three'), 1).response)).toBe('one two three');
  });

  it('unpacks every member of a file made of several', async () => {
    const joined = Buffer.concat([gz('one '), gz('two '), gz('three')]);
    expect(await text(body(joined, 7).response)).toBe('one two three');
  });

  it.each([
    ['nothing', ''],
    ['one byte', 'x'],
  ])('reads a file of %s', async (_case, content) => {
    expect(await text(body(Buffer.from(content), 1).response)).toBe(content);
    expect(await text(new Response(content))).toBe(content);
    expect(await text(new Response(null))).toBe('');
  });

  it.each([
    ['cut short', (whole: Buffer) => whole.subarray(0, -6)],
    ['cut inside its head', (whole: Buffer) => whole.subarray(0, 5)],
    ['damaged', (whole: Buffer) => Buffer.from(whole).fill(0xff, 20, 40)],
  ])('fails on gzip data that is %s, and never as a shorter file', async (_case, change) => {
    const whole = gz('a line of text that packs into more than forty bytes, 0123456789\n');
    expect(await outcome(text(body(change(whole)).response))).toMatchObject({
      message: "NCBI's file server stopped sending before its answer was complete.",
      data: { reason: 'upstream_unavailable', incomplete: true },
    });
  });

  it('refuses a file by its Content-Length before reading any of it', async () => {
    const { response, state } = body(Buffer.from('x'), 1, { 'content-length': '100001' });
    expect(await outcome(text(response))).toMatchObject({
      data: { reason: 'read_limit_exceeded', limitBytes: 100_000, sizeBytes: 100_001 },
    });
    expect(state).toEqual({ cancelled: true, sent: 0 });
  });

  it('reads a file of exactly the limit', async () => {
    const limits = { storedBytes: 10, decodedBytes: 10 };
    const { response } = body(Buffer.from('0123456789'), 3, { 'content-length': '10' });
    expect(await text(response, limits)).toBe('0123456789');
  });

  it('counts a prefix as it streams, even when the full file is larger', async () => {
    const { response } = body(Buffer.from('0123456789'), 5, { 'content-length': '50000000000' });
    const chunks = decodedChunks(
      response,
      { storedBytes: 5, decodedBytes: 5 },
      testContext(),
      'prefix',
    );
    expect((await chunks.next()).value).toEqual(Buffer.from('01234'));
    expect(await outcome(chunks.next())).toMatchObject({
      data: { reason: 'read_limit_exceeded', limitBytes: 5 },
    });
  });

  it('stops at the limit of stored bytes when no length was given', async () => {
    const { response, state } = body(Buffer.alloc(50_000, 'x'), 1000);
    const limits = { storedBytes: 10_000, decodedBytes: 1_000_000 };
    expect(await outcome(text(response, limits))).toMatchObject({
      data: { reason: 'read_limit_exceeded', limitBytes: 10_000 },
    });
    expect(state).toEqual({ cancelled: true, sent: 11_000 });
  });

  it('stops at the limit of unpacked bytes, however small the file is', async () => {
    const packed = gz(Buffer.alloc(5_000_000, 'x'));
    expect(packed.byteLength).toBeLessThan(LIMITS.storedBytes);
    const { response } = body(packed);
    expect(await outcome(text(response))).toMatchObject({
      data: { reason: 'read_limit_exceeded', limitBytes: 1_000_000 },
    });
  });

  it.each([
    ['plain', dense],
    ['packed', gz(dense)],
  ])('ends the download of a %s file when the reader stops early', async (_case, bytes) => {
    const { response, state } = body(bytes, 10_000);
    const limits = { storedBytes: 4_000_000, decodedBytes: 4_000_000 };
    const [first] = await take(decodedChunks(response, limits, testContext()), 1);
    expect(first?.byteLength).toBeGreaterThan(0);
    expect(state.cancelled).toBe(true);
    expect(state.sent).toBeLessThan(bytes.byteLength / 2);
  });

  it('passes on what a failing download says', async () => {
    const failure = new Error('the caller stopped');
    const failing = (first: Uint8Array) => {
      let isSent = false;
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (isSent) return controller.error(failure);
            isSent = true;
            controller.enqueue(new Uint8Array(first));
          },
        }),
      );
    };
    expect(await outcome(text(failing(Buffer.from('half'))))).toBe(failure);
    expect(await outcome(text(failing(gz('whole').subarray(0, 12))))).toBe(failure);
  });

  it('lets other calls run between chunks of a file that takes long to work through', async () => {
    const { response } = body(Buffer.from('x'.repeat(50)), 1);
    let isServed = false;
    setImmediate(() => {
      isServed = true;
    });
    let chunks = 0;
    for await (const _ of decodedChunks(response, LIMITS, testContext())) {
      if (isServed) break;
      chunks++;
      vi.setSystemTime(Date.now() + 30);
    }
    expect(chunks).toBeLessThan(5);
  });

  it('fails call_timed_out when the call’s time ends between two chunks', async () => {
    const { response, state } = body(Buffer.alloc(5000, 'x'), 1000);
    const chunks = decodedChunks(response, LIMITS, testContext());
    await chunks.next();
    await clock.advance(50_000);
    expect(await outcome(chunks.next())).toMatchObject({ data: { reason: 'call_timed_out' } });
    expect(state.cancelled).toBe(true);
  });
});

describe('textLines', () => {
  it.each([
    ['a last line with an ending', 'a\nb\n', ['a', 'b']],
    ['a last line without one', 'a\nb', ['a', 'b']],
    ['Windows line endings', 'a\r\nb\r\n', ['a', 'b']],
    ['blank lines', 'a\n\n\r\nb', ['a', '', '', 'b']],
    ['a carriage return inside a line', 'a\rb\n', ['a\rb']],
    ['no text', '', []],
  ])('reads %s', async (_case, content, expected) => {
    expect(await linesOf(content)).toEqual(expected);
  });

  it('puts lines, endings, and characters back together across chunks', async () => {
    const content = 'naïve β-cell\r\n肝臓 🧬 done\r\nlast';
    for (let size = 1; size <= 7; size++) {
      expect(await linesOf(content, size)).toEqual(['naïve β-cell', '肝臓 🧬 done', 'last']);
    }
  });
});

it('puts a very long line back together from very many chunks', async () => {
  const chunk = Buffer.from('0123456789abcdef');
  async function* chunks() {
    for (let sent = 0; sent < 150_000; sent++) yield chunk;
    yield Buffer.from('\r\nlast');
  }
  const [line = '', ...others] = await take(textLines(chunks()));
  expect(line).toHaveLength(2_400_000);
  expect(line.endsWith('def')).toBe(true);
  expect(others).toEqual(['last']);
});

describe('contentLength', () => {
  it('is what the header says, and nothing without one', () => {
    expect(contentLength(new Response('x', { headers: { 'content-length': '12' } }))).toBe(12);
    expect(contentLength(new Response('x', { headers: { 'content-length': '0' } }))).toBe(0);
    expect(contentLength(new Response(null))).toBeUndefined();
  });
});
