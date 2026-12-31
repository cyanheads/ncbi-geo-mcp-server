/**
 * @fileoverview Reading a streamed GEO file: gunzip, size limits, early stops, and lines.
 * @module services/ncbi/read-body
 */

import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setImmediate as eventLoopTurn } from 'node:timers/promises';
import { createGunzip } from 'node:zlib';
import type { Context } from '@cyanheads/mcp-ts-core';
import { checkBudget } from './call-budget.js';
import { STATIC_HOST } from './hosts.js';
import type { ByteLimits } from './limits.js';
import { incompleteAnswer, readLimitExceeded } from './upstream-errors.js';

/** How long a read works before other calls get a turn. */
const WORK_MS = 50;

/** The same items, with a turn of the event loop between two of them whenever the work on those before took long. */
export async function* withTurns<T>(items: AsyncIterable<T>): AsyncGenerator<T> {
  let turnAt = Date.now();
  for await (const item of items) {
    if (Date.now() - turnAt > WORK_MS) {
      await eventLoopTurn();
      turnAt = Date.now();
    }
    yield item;
  }
}

/** `Content-Length`: the stored bytes of a static file. */
export function contentLength(response: Response): number | undefined {
  const header = response.headers.get('content-length');
  return header === null ? undefined : Number(header);
}

/**
 * A file's bytes, gunzipped when its first two bytes say so, whatever its name. Leaving the loop early ends the
 * download. Fails with `read_limit_exceeded` before the body when `Content-Length` is over the limit, and while
 * reading otherwise; with `upstream_unavailable` when the gzip data ends early or is damaged; and with
 * `call_timed_out` when the budget ends. A prefix read ignores the full file's size but counts both streams.
 */
export async function* decodedChunks(
  response: Response,
  limits: ByteLimits,
  ctx: Context,
  extent: 'whole' | 'prefix' = 'whole',
): AsyncGenerator<Uint8Array> {
  if (!response.body) return;
  const reader = response.body.getReader();
  let storedBytes = 0;
  let decodedBytes = 0;

  async function* stored(): AsyncGenerator<Uint8Array> {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      storedBytes += value.byteLength;
      if (storedBytes > limits.storedBytes) throw readLimitExceeded(limits.storedBytes);
      yield value;
    }
  }

  try {
    const size = contentLength(response);
    if (extent === 'whole' && size !== undefined && size > limits.storedBytes) {
      throw readLimitExceeded(limits.storedBytes, size);
    }
    const { head, rest } = await splitHead(stored(), 2);
    const isGzip = head[0] === 0x1f && head[1] === 0x8b;
    for await (const chunk of withTurns(isGzip ? gunzip(head, rest) : prepend(head, rest))) {
      checkBudget(ctx);
      decodedBytes += chunk.byteLength;
      if (decodedBytes > limits.decodedBytes) throw readLimitExceeded(limits.decodedBytes);
      yield chunk;
    }
  } finally {
    // Also settles a read still in flight, which the generators above would otherwise wait for.
    await reader.cancel().catch(() => undefined);
  }
}

/** Lines of UTF-8 text, without their `\n` or `\r\n`. A last line without an ending is a line; an empty rest is not. */
export async function* textLines(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of chunks) {
    const lines = decoder.decode(chunk, { stream: true }).split('\n');
    lines[0] = rest + (lines[0] ?? '');
    rest = lines.pop() ?? '';
    for (const line of lines) yield line.endsWith('\r') ? line.slice(0, -1) : line;
  }
  rest += decoder.decode();
  if (rest !== '') yield rest;
}

/** The first `length` bytes, or fewer when there are no more, and what follows. */
async function splitHead(
  chunks: AsyncGenerator<Uint8Array>,
  length: number,
): Promise<{ head: Uint8Array; rest: AsyncGenerator<Uint8Array> }> {
  let head = new Uint8Array();
  while (head.byteLength < length) {
    const { done, value } = await chunks.next();
    if (done) break;
    head = Buffer.concat([head, value]);
  }
  return { head, rest: chunks };
}

async function* prepend(
  head: Uint8Array,
  rest: AsyncGenerator<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  if (head.byteLength > 0) yield head;
  yield* rest;
}

/** Gunzips every member of the file, and fails when the last one is cut short. */
async function* gunzip(
  head: Uint8Array,
  rest: AsyncGenerator<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  const decoder = createGunzip({ chunkSize: 256 * 1024 });
  let sourceFailure: { error: unknown } | undefined;
  async function* source(): AsyncGenerator<Uint8Array> {
    try {
      yield* prepend(head, rest);
    } catch (error) {
      sourceFailure = { error };
      throw error;
    }
  }
  const piped = pipeline(Readable.from(source()), decoder);
  // The loop below reports the failure; this keeps an early stop from being an unhandled one.
  piped.catch(() => undefined);
  try {
    for await (const chunk of decoder) yield chunk;
  } catch (error) {
    // A failure of the download keeps its own error, such as the caller's cancellation. What is left is zlib's.
    throw sourceFailure ? sourceFailure.error : incompleteAnswer(STATIC_HOST, error);
  } finally {
    decoder.destroy();
  }
}
