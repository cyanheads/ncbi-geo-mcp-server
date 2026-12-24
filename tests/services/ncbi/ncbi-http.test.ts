/**
 * @fileoverview Tests for the only caller of `fetch`: what it sends, how it paces and repeats requests, the call's budget, and what a failure says.
 * @module tests/services/ncbi/ncbi-http.test
 */

import { readFileSync } from 'node:fs';
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerConfig } from '@/config/server-config.js';
import { createNcbiHttp, type NcbiHttpClient } from '@/services/ncbi/ncbi-http.js';
import { retryRead } from '@/services/ncbi/retry-read.js';
import { useCapturedLog, wholeText } from '../../helpers/captured-log.js';
import { outcome, testContext } from '../../helpers/context.js';
import { START, useFakeClock } from '../../helpers/fake-clock.js';
import {
  brokenOff,
  type Reply,
  stalled,
  status,
  unreachable,
  useNcbi,
} from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

const KEY = 'abc123DEF456abc123DEF456';
const EMAIL = 'admin@example.org';
const FILE = 'series/GSEnnn/GSE1/suppl/a.txt';

const Count = z.object({ count: z.string() });
const answer = { count: '3' };
const search = (ctx: Context = testContext()) =>
  services.http.eutils('esearch', { db: 'gds', term: 'x' }, Count, ctx);

/** A JSON answer that stops halfway. As `fetch` has it, the body fails once the request is aborted. */
const halfAnAnswer: Reply = ({ signal }) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(Buffer.from('{"cou')));
        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
      },
    }),
  );

/** The file's text, or its failure. Fails a test whose file is missing. */
const readFile = async (ctx: Context = testContext()) => {
  const response = await services.http.staticFile(FILE, {}, ctx);
  return (response as Response).text();
};

/** Seconds from the start of the test to each request. */
const sentAfter = () => ncbi.requests().map(({ sentAt }) => (sentAt - START.getTime()) / 1000);

const clients: NcbiHttpClient[] = [];
/** A client of its own, for a test of a configured key or address. */
function client(config: Partial<ServerConfig>): NcbiHttpClient {
  const http = createNcbiHttp({
    config: { clampLimits: true, dataframeDropEnabled: false, ...config },
  });
  clients.push(http);
  return http;
}
afterEach(() => {
  for (const http of clients.splice(0)) http.dispose();
});

describe('what is sent', () => {
  it('posts a search as a form, with the tool name and nothing about the operator', async () => {
    ncbi.eutils('esearch', {}, answer);
    await clock.settle(search());
    const [request] = ncbi.requests();
    expect(request).toMatchObject({
      method: 'POST',
      url: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi',
      params: { db: 'gds', term: 'x', retmode: 'json', tool: 'ncbi-geo-mcp-server' },
    });
    expect(Object.keys(request?.params ?? {})).toHaveLength(4);
  });

  it('names the server, its version, and its home in the User-Agent of every host', async () => {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
    ncbi.eutils('esearch', {}, answer);
    ncbi.datasets('gene/id/1', answer);
    ncbi.viewer({}, 'x');
    ncbi.file(FILE, 'x');
    const ctx = testContext();
    await clock.settle(
      Promise.all([
        search(ctx),
        services.http.datasets('gene/id/1', Count, ctx),
        services.http.viewer({ acc: 'GSE1' }, ctx).then((response) => response.text()),
        readFile(ctx),
      ]),
    );
    const agents = ncbi.requests().map(({ headers }) => headers.get('user-agent'));
    expect(new Set(agents)).toEqual(
      new Set([
        `ncbi-geo-mcp-server/${version} (+https://github.com/cyanheads/ncbi-geo-mcp-server)`,
      ]),
    );
    expect(agents).toHaveLength(4);
  });

  it('puts the key and the address in the form for E-utilities, and in no address', async () => {
    ncbi.eutils('esearch', {}, answer);
    const http = client({ ncbiApiKey: KEY, ncbiAdminEmail: EMAIL });
    await clock.settle(http.eutils('esearch', { term: 'x' }, Count, testContext()));
    const [request] = ncbi.requests();
    expect(request?.params).toMatchObject({ api_key: KEY, email: EMAIL });
    expect(request?.url).toBe('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi');
  });

  it('puts the key in a header for the gene service, and gives the other two hosts none', async () => {
    ncbi.datasets('gene/id/1', answer);
    ncbi.viewer({}, 'x');
    ncbi.file(FILE, 'x');
    const http = client({ ncbiApiKey: KEY, ncbiAdminEmail: EMAIL });
    const ctx = testContext();
    const read = async (response: Promise<Response | undefined>) => (await response)?.text();
    await clock.settle(
      Promise.all([
        http.datasets('gene/id/1', Count, ctx),
        read(http.viewer({ acc: 'GSE1' }, ctx)),
        read(http.staticFile(FILE, {}, ctx)),
      ]),
    );
    const [datasets, ...others] = ['datasets', 'viewer', 'static'].map((host) =>
      ncbi.requests().find((request) => request.host === host),
    );
    expect(datasets?.headers.get('api-key')).toBe(KEY);
    expect(datasets?.url).toBe('https://api.ncbi.nlm.nih.gov/datasets/v2/gene/id/1');
    const sent = others.map((request) => [request?.url, ...(request?.headers ?? [])].join(' '));
    expect(sent.join(' ')).not.toMatch(new RegExp(`${KEY}|${EMAIL}`));
  });

  it('asks for the stored bytes of a file, and for the range it is given', async () => {
    ncbi.file(FILE, '0123456789');
    const read = services.http.staticFile(FILE, { range: 'bytes=2-5' }, testContext());
    const response = await clock.settle(read);
    expect(response?.status).toBe(206);
    expect(await response?.text()).toBe('2345');
    const [request] = ncbi.requests();
    expect(request?.headers.get('accept-encoding')).toBe('identity');
    expect(request?.headers.get('range')).toBe('bytes=2-5');
  });

  it('takes a file by its whole address too', async () => {
    ncbi.file(FILE, 'whole');
    const url = `https://ftp.ncbi.nlm.nih.gov/geo/${FILE}`;
    const response = await clock.settle(services.http.staticFile(url, {}, testContext()));
    expect(await response?.text()).toBe('whole');
    expect(ncbi.requests()[0]?.url).toBe(url);
  });

  it.each([
    'https://example.org/geo/a.txt',
    '//example.org/geo/a.txt',
    '../pub/a.txt',
    'series/../../pub/a.txt',
    'https://ftp.ncbi.nlm.nih.gov.example.org/geo/a.txt',
    'https://ftp.ncbi.nlm.nih.gov@example.org/geo/a.txt',
    'http://ftp.ncbi.nlm.nih.gov/geo/a.txt',
    'file:///etc/hosts',
  ])('sends nothing for a file outside the static root: %s', async (url) => {
    await expect(services.http.staticFile(url, {}, testContext())).rejects.toThrow(
      'Refusing a URL outside',
    );
    expect(ncbi.requests()).toEqual([]);
  });

  it('does not let a path leave the gene service', () => {
    const ask = () => services.http.datasets('../../gene/id/1', Count, testContext());
    expect(ask).toThrow('Refusing a URL outside');
    expect(ncbi.requests()).toEqual([]);
  });

  it('does not follow a redirect of a request that can carry the key', async () => {
    const redirect: Reply = () =>
      new Response(null, { status: 302, headers: { location: 'https://example.org/' } });
    ncbi.eutils('esearch', {}, [redirect]);
    expect(await clock.settle(outcome(search()))).toMatchObject({
      data: { reason: 'upstream_unavailable', status: 302 },
    });
    expect(ncbi.requests()).toHaveLength(1);
  });
});

describe('failures', () => {
  it.each([
    ['a 500', status(500)],
    ['a 503', status(503)],
    ['a connection that fails', unreachable],
    ['a page of HTML', () => new Response('<html>Maintenance</html>')],
    ['an answer that breaks off', brokenOff('{"cou')],
    ['a failure reported inside a 200', () => Response.json({ esearchresult: { ERROR: 'x' } })],
    ['a failure with another key', () => Response.json({ error: 'x' })],
  ] satisfies [string, Reply][])('repeats a search after %s', async (_case, failure) => {
    ncbi.eutils('esearch', {}, [failure, failure, () => Response.json(answer)]);
    expect(await clock.settle(search())).toEqual(answer);
    expect(ncbi.requests()).toHaveLength(3);
  });

  it.each([
    ['a 503', status(503), 'answered with HTTP status 503', { status: 503 }],
    ['a connection that fails', unreachable, 'did not answer', {}],
    [
      'a page of HTML',
      () => new Response('<html>Maintenance</html>'),
      'sent an answer this server does not recognize',
      {},
    ],
    [
      'a failure inside a 200',
      () => Response.json({ esearchresult: { ERROR: 'Search Backend failed' } }),
      'reported a failure of its own',
      {},
    ],
  ] satisfies [string, Reply, string, object][])(
    'gives up on %s after three requests, and says so in words of its own',
    async (_case, failure, problem, details) => {
      ncbi.eutils('esearch', {}, [failure]);
      const error = await clock.settle(outcome(search()));
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        message: `NCBI's search service ${problem}.`,
        data: {
          reason: 'upstream_unavailable',
          host: 'eutils.ncbi.nlm.nih.gov',
          part: 'search service',
          ...details,
        },
      });
      expect(ncbi.requests()).toHaveLength(3);
      expect(wholeText(error)).not.toMatch(/Maintenance|Search Backend/);
    },
  );

  it.each([400, 403, 404, 414])('does not repeat a request answered with %i', async (code) => {
    ncbi.eutils('esearch', {}, [status(code)]);
    expect(await clock.settle(outcome(search()))).toMatchObject({
      message: `NCBI's search service answered with HTTP status ${code}.`,
      data: { reason: 'upstream_unavailable', status: code },
    });
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('does not repeat an answer of another shape', async () => {
    ncbi.eutils('esearch', {}, { count: 3 });
    expect(await clock.settle(outcome(search()))).toMatchObject({
      message: "NCBI's search service sent an answer this server does not recognize.",
      data: { reason: 'upstream_unavailable' },
    });
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('names the host that failed', async () => {
    ncbi.datasets('gene/id/1', [status(500)]);
    ncbi.viewer({}, [status(500)]);
    ncbi.file(FILE, [status(500)]);
    const ctx = testContext();
    const failures = await clock.settle(
      Promise.all([
        outcome(services.http.datasets('gene/id/1', Count, ctx)),
        outcome(services.http.viewer({ acc: 'GSE1' }, ctx)),
        outcome(services.http.staticFile(FILE, {}, ctx)),
      ]),
    );
    expect(failures.map((error) => (error as McpError).message)).toEqual([
      "NCBI's gene service answered with HTTP status 500.",
      "NCBI's record viewer answered with HTTP status 500.",
      "NCBI's file server answered with HTTP status 500.",
    ]);
  });

  it.each(['eutils', 'datasets'] as const)(
    'blames the key for a 400 of %s while one is set, without repeating the request',
    async (host) => {
      ncbi.eutils('esearch', {}, [() => Response.json({ 'api-key': KEY }, { status: 400 })]);
      ncbi.datasets('gene/id/1', [status(400)]);
      const http = client({ ncbiApiKey: KEY });
      const ctx = testContext();
      const ask =
        host === 'eutils'
          ? http.eutils('esearch', {}, Count, ctx)
          : http.datasets('gene/id/1', Count, ctx);
      const error = await clock.settle(outcome(ask));
      expect(error).toMatchObject({ code: JsonRpcErrorCode.ConfigurationError });
      expect((error as McpError).message).toContain('NCBI_API_KEY');
      expect(wholeText(error)).not.toContain(KEY);
      expect(ncbi.requests()).toHaveLength(1);
    },
  );
});

describe('a file that is not there', () => {
  it('is undefined to a caller that allows it, after one request', async () => {
    ncbi.missing(FILE);
    const read = services.http.staticFile(FILE, { allow404: true }, testContext());
    expect(await clock.settle(read)).toBeUndefined();
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('is a failure of the file server to any other caller', async () => {
    ncbi.missing(FILE);
    expect(await clock.settle(outcome(readFile()))).toMatchObject({
      data: { reason: 'upstream_unavailable', part: 'file server', status: 404 },
    });
  });

  it('is not what another status means, even to a caller that allows a missing file', async () => {
    ncbi.file(FILE, [status(403)]);
    const read = services.http.staticFile(FILE, { allow404: true }, testContext());
    expect(await clock.settle(outcome(read))).toMatchObject({ data: { status: 403 } });
  });
});

describe('a 429', () => {
  it('is waited out for as long as NCBI says', async () => {
    ncbi.eutils('esearch', {}, [status(429, { 'retry-after': '7' }), () => Response.json(answer)]);
    expect(await clock.settle(search())).toEqual(answer);
    expect(sentAfter()).toEqual([0, 7]);
  });

  it('is waited out until the date NCBI names', async () => {
    const at = new Date(START.getTime() + 6000).toUTCString();
    ncbi.eutils('esearch', {}, [status(429, { 'retry-after': at }), () => Response.json(answer)]);
    expect(await clock.settle(search())).toEqual(answer);
    expect(sentAfter()).toEqual([0, 6]);
  });

  it('holds back the other calls to that host, and to no other', async () => {
    ncbi.eutils('esearch', {}, [status(429, { 'retry-after': '5' }), () => Response.json(answer)]);
    ncbi.file(FILE, 'x');
    const first = search();
    await clock.tick();
    await clock.settle(Promise.all([first, search(), readFile()]));
    const [limited, file, ...later] = ncbi.requests();
    expect([limited?.host, file?.host]).toEqual(['eutils', 'static']);
    expect(file?.sentAt).toBe(START.getTime());
    expect(later.map(({ sentAt }) => sentAt - START.getTime())).toEqual([5000, 5000]);
  });

  it('without a wait of its own is tried again after a second or more', async () => {
    ncbi.eutils('esearch', {}, [status(429), () => Response.json(answer)]);
    expect(await clock.settle(search())).toEqual(answer);
    const [, second] = sentAfter();
    expect(second).toBeGreaterThanOrEqual(1);
  });

  it('that stays is rate_limited after three requests, with a wait to pass on', async () => {
    ncbi.eutils('esearch', {}, [status(429)]);
    const error = await clock.settle(outcome(search()));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      message: "NCBI's search service is limiting requests.",
      data: { reason: 'rate_limited', host: 'eutils.ncbi.nlm.nih.gov' },
    });
    // Three in a row close the gate for 1, 2, and 4 seconds.
    expect((error as McpError).data?.retryAfter).toBe(4);
    expect(ncbi.requests()).toHaveLength(3);
  });

  it('with a wait longer than the call can last fails at once', async () => {
    ncbi.eutils('esearch', {}, [status(429, { 'retry-after': '90' })]);
    expect(await clock.settle(outcome(search()))).toMatchObject({
      data: { reason: 'rate_limited', retryAfter: 90 },
    });
    expect(ncbi.requests()).toHaveLength(1);
  });
});

describe('pacing', () => {
  /** Requests started in the first second, of more than a host takes. */
  const startedAtOnce = async (send: (ctx: Context) => Promise<unknown>) => {
    const ctx = testContext();
    const all = Promise.all(Array.from({ length: 12 }, () => send(ctx)));
    await clock.tick(40);
    const started = ncbi.requests().length;
    await clock.settle(all);
    return started;
  };

  it('starts three searches a second without a key, and ten with one', async () => {
    ncbi.eutils('esearch', {}, answer);
    expect(await startedAtOnce(search)).toBe(3);
    expect(sentAfter()).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3]);

    const http = client({ ncbiApiKey: KEY });
    const before = ncbi.requests().length;
    const total = await startedAtOnce((ctx) => http.eutils('esearch', {}, Count, ctx));
    expect(total - before).toBe(10);
  });

  it('starts five requests a second to the gene service, two to the viewer, five to the files', async () => {
    ncbi.datasets('gene/id/1', answer);
    expect(await startedAtOnce((ctx) => services.http.datasets('gene/id/1', Count, ctx))).toBe(5);
    ncbi.viewer({}, 'x');
    const viewed = await startedAtOnce(async (ctx) =>
      (await services.http.viewer({ acc: 'GSE1' }, ctx)).text(),
    );
    expect(viewed - 12).toBe(2);
    ncbi.file(FILE, 'x');
    expect((await startedAtOnce(readFile)) - 24).toBe(5);
  });

  it('fails rate_limited at once when the line is longer than 20 seconds, without a request', async () => {
    ncbi.viewer({}, 'x');
    const ctx = testContext();
    const read = async () => (await services.http.viewer({ acc: 'GSE1' }, ctx)).text();
    // Two start each second, so the 41st and 42nd start at 20 seconds and the 43rd would at 21.
    const inLine = Array.from({ length: 42 }, read);
    const error = await outcome(read());
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      message: "Requests to NCBI's record viewer are queued for longer than this call can wait.",
      data: { reason: 'rate_limited', host: 'www.ncbi.nlm.nih.gov', retryAfter: 21 },
    });
    expect(await clock.settle(Promise.all(inLine))).toHaveLength(42);
    expect(ncbi.requests()).toHaveLength(42);
    expect(sentAfter().at(-1)).toBe(20);
  });

  it('fails rate_limited after 20 seconds behind requests that do not end', async () => {
    ncbi.eutils('esearch', {}, [stalled]);
    const holders = Array.from({ length: 4 }, () => outcome(search()));
    await clock.advance(1000);
    expect(ncbi.requests()).toHaveLength(4);

    let ended = false;
    const fifth = outcome(search()).finally(() => {
      ended = true;
    });
    await clock.advance(19_999);
    expect(ended).toBe(false);
    await clock.advance(1);
    expect(await fifth).toMatchObject({ data: { reason: 'rate_limited' } });
    expect(ncbi.requests()).toHaveLength(4);
    await clock.advance(30_000);
    for (const holder of holders) {
      expect(await holder).toMatchObject({ data: { reason: 'call_timed_out' } });
    }
  });
});

describe('the call budget', () => {
  it('ends a search whose host never answers, at 50 seconds', async () => {
    ncbi.eutils('esearch', {}, [stalled]);
    let ended = false;
    const read = outcome(search()).finally(() => {
      ended = true;
    });
    await clock.advance(49_999);
    expect(ended).toBe(false);
    await clock.advance(1);
    expect(await read).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      message: 'The call ran out of time. One call has 50 seconds.',
      data: { reason: 'call_timed_out' },
    });
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('ends a search whose answer stops halfway', async () => {
    ncbi.eutils('esearch', {}, [halfAnAnswer]);
    const read = outcome(search());
    await clock.advance(50_000);
    expect(await read).toMatchObject({ data: { reason: 'call_timed_out' } });
  });

  it('ends a file whose body stops halfway, after what was sent has been read', async () => {
    ncbi.file(FILE, [brokenOff('first half', 'stall')]);
    const response = await clock.settle(services.http.staticFile(FILE, {}, testContext()));
    const reader = (response as Response).body?.getReader();
    expect(Buffer.from((await reader?.read())?.value ?? []).toString()).toBe('first half');
    const rest = outcome(reader?.read() as Promise<unknown>);
    await clock.advance(50_000);
    expect(await rest).toMatchObject({ data: { reason: 'call_timed_out' } });
  });

  it('counts from the start of the call, whatever came before the request', async () => {
    ncbi.eutils('esearch', {}, [stalled]);
    const ctx = testContext();
    await clock.advance(45_000);
    const read = outcome(search(ctx));
    await clock.advance(5000);
    expect(await read).toMatchObject({ data: { reason: 'call_timed_out' } });
  });

  it('sends nothing once it is spent', async () => {
    const ctx = testContext();
    await clock.advance(50_000);
    expect(await outcome(search(ctx))).toMatchObject({ data: { reason: 'call_timed_out' } });
    expect(await outcome(readFile(ctx))).toMatchObject({ data: { reason: 'call_timed_out' } });
    expect(ncbi.requests()).toEqual([]);
  });

  it('covers the repeats of a request and the waits between them', async () => {
    ncbi.eutils('esearch', {}, [status(503), stalled]);
    const read = outcome(search());
    await clock.advance(50_000);
    expect(await read).toMatchObject({ data: { reason: 'call_timed_out' } });
    expect(ncbi.requests()).toHaveLength(2);
  });
});

describe('cancellation by the caller', () => {
  /** A call in progress, cancelled when `ready` says so. */
  async function cancelled<T>(start: (ctx: Context) => Promise<T>): Promise<unknown> {
    const caller = new AbortController();
    const work = outcome(start(testContext({ signal: caller.signal })));
    await clock.tick();
    caller.abort(new DOMException('The user stopped the call.', 'AbortError'));
    return await work;
  }

  /** No outcome a caller could take for a fault of NCBI or of the budget. */
  const expectOwnCancellation = (error: unknown) => {
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof McpError ? error.data?.reason : undefined).toBeUndefined();
    const isCancelled =
      error instanceof McpError
        ? error.code === JsonRpcErrorCode.RequestCancelled
        : (error as Error).name === 'AbortError';
    expect(isCancelled).toBe(true);
  };

  it('stops a search before its answer, without repeating it', async () => {
    ncbi.eutils('esearch', {}, [stalled]);
    expectOwnCancellation(await cancelled(search));
    expect(ncbi.requests()).toHaveLength(1);
    expect(ncbi.requests()[0]?.signal.aborted).toBe(true);
  });

  it('stops a search in the middle of its answer', async () => {
    ncbi.eutils('esearch', {}, [halfAnAnswer]);
    expectOwnCancellation(await cancelled(search));
  });

  it('stops a file in the middle of its body', async () => {
    ncbi.file(FILE, [brokenOff('first half', 'stall')]);
    expectOwnCancellation(await cancelled(readFile));
  });

  it('stops a request that waits in line, which is then never sent', async () => {
    ncbi.eutils('esearch', {}, [stalled]);
    const holders = Array.from({ length: 4 }, () => outcome(search()));
    await clock.advance(1000);
    expectOwnCancellation(await cancelled(search));
    expect(ncbi.requests()).toHaveLength(4);
    await clock.advance(50_000);
    await Promise.all(holders);
  });

  it('sends nothing for a call that is already cancelled', async () => {
    const signal = AbortSignal.abort(new DOMException('stopped', 'AbortError'));
    expectOwnCancellation(await outcome(search(testContext({ signal }))));
    expect(ncbi.requests()).toEqual([]);
  });
});

describe('the four slots of a host', () => {
  const open = async (ctx: Context = testContext()) =>
    (await services.http.staticFile(FILE, {}, ctx)) as Response;

  /** Four files open at once, which is all the host gives. */
  async function openFour(ctx?: Context): Promise<Response[]> {
    ncbi.file(FILE, [brokenOff('first half', 'stall')]);
    const four = await clock.settle(Promise.all([open(ctx), open(ctx), open(ctx), open(ctx)]));
    // Out of the second in which the host has started as many as it may.
    await clock.advance(1000);
    ncbi.file(FILE, 'free');
    return four;
  }

  /** Whether four more files can be read without waiting for anything. */
  async function expectFourFree(): Promise<void> {
    const texts = Promise.all([readFile(), readFile(), readFile(), readFile()]);
    expect(await clock.settle(texts, 0)).toEqual(['free', 'free', 'free', 'free']);
  }

  it('are held for as long as the bodies are open', async () => {
    const four = await openFour();
    let answered = false;
    const fifth = readFile().finally(() => {
      answered = true;
    });
    await clock.advance(5000);
    expect(answered).toBe(false);
    await four[2]?.body?.cancel();
    expect(await clock.settle(fifth, 0)).toBe('free');
    for (const response of four) await response.body?.cancel();
  });

  it('are free after a reader stops early', async () => {
    for (const response of await openFour()) {
      for await (const chunk of response.body as ReadableStream<Uint8Array>) {
        expect(Buffer.from(chunk).toString()).toBe('first half');
        break;
      }
    }
    await expectFourFree();
  });

  it('are free after the bodies fail', async () => {
    ncbi.file(FILE, [brokenOff('first half')]);
    const reads = [
      outcome(readFile()),
      outcome(readFile()),
      outcome(readFile()),
      outcome(readFile()),
    ];
    for (const error of await clock.settle(Promise.all(reads))) {
      expect(error).toMatchObject({
        message: "NCBI's file server stopped sending before its answer was complete.",
        data: { reason: 'upstream_unavailable' },
      });
    }
    await clock.advance(1000);
    ncbi.file(FILE, 'free');
    await expectFourFree();
  });

  it('are free after the caller cancels, though nothing reads the bodies', async () => {
    const caller = new AbortController();
    await openFour(testContext({ signal: caller.signal }));
    caller.abort();
    await expectFourFree();
  });

  it('are free after the budget ends, though nothing reads the bodies', async () => {
    await openFour();
    await clock.advance(50_000);
    await expectFourFree();
  });

  it('are free after refused requests and missing files', async () => {
    ncbi.missing(FILE);
    const missing = () => services.http.staticFile(FILE, { allow404: true }, testContext());
    await clock.settle(Promise.all([missing(), missing(), missing(), missing()]));
    await clock.advance(1000);
    ncbi.file(FILE, 'free');
    await expectFourFree();
  });
});

describe('a file that breaks off', () => {
  it('is read again from the start by retryRead', async () => {
    ncbi.file(FILE, [brokenOff('first ha'), 'first half, second half']);
    const ctx = testContext();
    const read = retryRead('read the file', ctx, () => readFile(ctx));
    expect(await clock.settle(read)).toBe('first half, second half');
    expect(ncbi.requests()).toHaveLength(2);
  });
});

describe('secrets and NCBI’s own words', () => {
  const log = useCapturedLog();
  const LEAK = 'leaked upstream text';

  it('are in no log record, no address, and no error, however a request ends', async () => {
    const http = client({ ncbiApiKey: KEY, ncbiAdminEmail: EMAIL });
    const echo =
      (code: number): Reply =>
      () =>
        new Response(`${LEAK} ${KEY} ${EMAIL}`, { status: code });
    const endings: Reply[][] = [
      [echo(400)],
      [echo(429)],
      [echo(500)],
      [echo(200)],
      [() => Response.json({ error: `${LEAK} ${KEY}`, 'api-key': KEY })],
      [() => Response.json({ esearchresult: { ERROR: `${LEAK} ${EMAIL}` } })],
      [() => Response.json({ [`${LEAK} ${KEY}`]: 1 })],
      [brokenOff(`${LEAK} ${KEY}`)],
      [unreachable],
      [() => Promise.reject(new TypeError(`Malformed response fetching "https://x/?k=${KEY}"`))],
    ];
    const errors: unknown[] = [];
    for (const replies of endings) {
      ncbi.eutils('esearch', {}, replies);
      ncbi.datasets('gene/id/1', replies);
      ncbi.viewer({}, replies);
      ncbi.file(FILE, replies);
      const ctx = testContext();
      // The other two hosts can send any text at all, so theirs is read and dropped.
      const drained = async (response: Promise<Response | undefined>) => {
        await (await response)?.text();
      };
      const [searched, looked, ...streamed] = await clock.settle(
        Promise.all([
          outcome(http.eutils('esearch', { term: 'x' }, Count, ctx)),
          outcome(http.datasets('gene/id/1', Count, ctx)),
          outcome(drained(http.viewer({ acc: 'GSE1' }, ctx))),
          outcome(drained(http.staticFile(FILE, {}, ctx))),
        ]),
      );
      errors.push(searched, looked, ...streamed.filter((end) => end !== undefined));
      // Past the pause that repeated 429s put on a host.
      await clock.advance(60_000);
    }
    const secrets = new RegExp(`${LEAK}|${KEY}|${EMAIL}`);
    // Both APIs fail in all ten ways, and a stream in the six that are not a whole answer.
    expect(errors).toHaveLength(32);
    expect(errors.every((error) => error instanceof McpError)).toBe(true);
    expect(wholeText(errors)).not.toMatch(secrets);
    expect(log.count()).toBeGreaterThan(20);
    expect(log.text()).toContain('429');
    expect(log.text()).not.toMatch(secrets);
    const addresses = ncbi.requests().map(({ url }) => url);
    expect(addresses.join(' ')).not.toMatch(secrets);
  });

  it('are in none of them for a table of runs, whose refusals are told apart by their body', async () => {
    const http = client({ ncbiApiKey: KEY, ncbiAdminEmail: EMAIL });
    const refusal = (code: number, body: string): Reply[] => [
      () => new Response(body, { status: code }),
    ];
    const endings: Reply[][] = [
      refusal(400, `{"error":"API key invalid","api-key":"${KEY}"}`),
      refusal(400, `${LEAK} ${KEY}`),
      refusal(429, `{"error":"API rate limit exceeded","api-key":"${KEY}"}`),
      refusal(500, `<html>${LEAK} ${KEY}`),
      [() => new Response(`${LEAK} ${KEY}\n`)],
    ];
    const errors: unknown[] = [];
    for (const replies of endings) {
      ncbi.eutils('efetch', {}, replies);
      errors.push(await clock.settle(outcome(http.runTable(['SRX1'], testContext()))));
      await clock.advance(60_000);
    }
    expect(errors.map((error) => (error as McpError).code)).toEqual([
      JsonRpcErrorCode.ConfigurationError,
      JsonRpcErrorCode.ConfigurationError,
      JsonRpcErrorCode.RateLimited,
      JsonRpcErrorCode.ServiceUnavailable,
      JsonRpcErrorCode.ServiceUnavailable,
    ]);
    const secrets = new RegExp(`${LEAK}|${KEY}|${EMAIL}`);
    expect(wholeText(errors)).not.toMatch(secrets);
    expect(log.text()).toContain('429');
    expect(log.text()).not.toMatch(secrets);
    const [first] = ncbi.requests();
    expect(first?.params).toMatchObject({ api_key: KEY, email: EMAIL, id: 'SRX1' });
    expect(first?.url).toBe('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi');
  });
});
