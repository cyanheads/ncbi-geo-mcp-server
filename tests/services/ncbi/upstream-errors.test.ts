/**
 * @fileoverview Tests for naming the framework's request failures by the reasons tools declare.
 * @module tests/services/ncbi/upstream-errors.test
 */

import {
  JsonRpcErrorCode,
  McpError,
  rateLimited,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { httpErrorFromResponse } from '@cyanheads/mcp-ts-core/utils';
import { describe, expect, it } from 'vitest';
import { STATIC_HOST, VIEWER_HOST } from '@/services/ncbi/hosts.js';
import {
  incompleteAnswer,
  isIncompleteAnswer,
  readLimitExceeded,
  renameUpstreamError,
  unrecognizedAnswer,
} from '@/services/ncbi/upstream-errors.js';
import { testContext } from '../../helpers/context.js';
import { START, useFakeClock } from '../../helpers/fake-clock.js';

const clock = useFakeClock();

const rename = (error: unknown, gateMs?: number) =>
  renameUpstreamError(error, VIEWER_HOST, testContext(), gateMs);

describe('renameUpstreamError', () => {
  it('calls a full queue rate_limited, with a wait of at least a second', () => {
    const shed = rateLimited('No slot.', { reason: 'pacer_shed', retryAfter: 0 });
    expect(rename(shed)).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', host: 'www.ncbi.nlm.nih.gov', retryAfter: 1 },
    });
  });

  it('calls the end of the repeats’ time call_timed_out', () => {
    const late = timeout('x', { reason: 'retry_deadline_exceeded', retryAttempts: 2 });
    expect(rename(late)).toMatchObject({ data: { reason: 'call_timed_out' } });
  });

  it.each([
    ['12', 12],
    [' 12 ', 12],
    [new Date(START.getTime() + 30_500).toUTCString(), 30],
    [new Date(START.getTime() - 30_000).toUTCString(), 1],
    ['soon', 7],
    [undefined, 7],
  ])('uses Retry-After %j or its own pause (%i s)', async (retryAfter, expected) => {
    const headers = retryAfter ? { 'Retry-After': retryAfter } : {};
    const limited = await httpErrorFromResponse(new Response(null, { status: 429, headers }));
    expect(rename(limited, 6400)).toMatchObject({
      data: { reason: 'rate_limited', retryAfter: expected },
    });
  });

  it('keeps the wait that comes with a 503', () => {
    const busy = new McpError(JsonRpcErrorCode.ServiceUnavailable, 'x', {
      status: 503,
      retryAfter: 30,
    });
    expect(rename(busy)).toMatchObject({
      message: "NCBI's record viewer answered with HTTP status 503.",
      data: { reason: 'upstream_unavailable', status: 503, retryAfter: 30 },
    });
  });

  it('rounds a fractional pause up to the next second', () => {
    expect(rename(rateLimited('x', { retryAfter: 2.2 }))).toMatchObject({
      data: { reason: 'rate_limited', retryAfter: 3 },
    });
  });

  it('calls a failed connection upstream_unavailable', () => {
    expect(rename(serviceUnavailable('Network error: ECONNRESET'))).toMatchObject({
      message: "NCBI's record viewer did not answer.",
      data: { reason: 'upstream_unavailable', part: 'record viewer' },
    });
  });

  it.each([
    ['a declared failure', unrecognizedAnswer(STATIC_HOST)],
    ['a programming error', new TypeError('x is undefined')],
    ['a failure of another kind', validationError('bad')],
  ])('leaves %s as it is', (_case, error) => {
    expect(rename(error)).toBe(error);
  });

  it('leaves everything as it is once the caller has cancelled', () => {
    const ctx = testContext({ signal: AbortSignal.abort() });
    const error = serviceUnavailable('Network error');
    expect(renameUpstreamError(error, VIEWER_HOST, ctx)).toBe(error);
  });

  it('puts the end of the call before whatever else went wrong', async () => {
    const ctx = testContext();
    await clock.advance(50_000);
    const error = new McpError(JsonRpcErrorCode.RateLimited, 'x', { status: 429 });
    expect(renameUpstreamError(error, VIEWER_HOST, ctx)).toMatchObject({
      data: { reason: 'call_timed_out' },
    });
  });
});

describe('the declared failures', () => {
  it('tell an answer that broke off from one that is of no known kind', () => {
    expect(isIncompleteAnswer(incompleteAnswer(STATIC_HOST))).toBe(true);
    expect(isIncompleteAnswer(unrecognizedAnswer(STATIC_HOST))).toBe(false);
    expect(isIncompleteAnswer(new Error('x'))).toBe(false);
  });

  it('name a read limit in megabytes, and the file’s size when it is known', () => {
    expect(readLimitExceeded(300 * 1024 * 1024, 400_000_000)).toMatchObject({
      message: 'The file is over the 300 MB read limit.',
      data: { reason: 'read_limit_exceeded', limitBytes: 314_572_800, sizeBytes: 400_000_000 },
    });
    expect(readLimitExceeded(1).data).not.toHaveProperty('sizeBytes');
  });
});
