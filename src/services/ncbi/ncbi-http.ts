/**
 * @fileoverview The server's only caller of `fetch`: pacing per host, retries, the call budget, and declared errors.
 * @module services/ncbi/ncbi-http
 */

import { readFileSync } from 'node:fs';
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { configurationError, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  createPacer,
  defaultIsTransient,
  type FetchWithTimeoutOptions,
  fetchWithTimeout,
  type Pacer,
} from '@cyanheads/mcp-ts-core/utils';
import type { ServerConfig } from '@/config/server-config.js';
import type { NcbiHttp } from '@/services/services.js';
import { callSignal, renameBudgetError } from './call-budget.js';
import { holdBody } from './held-body.js';
import {
  DATASETS_HOST,
  EUTILS_HOST,
  type NcbiHost,
  STATIC_HOST,
  STATIC_URL,
  VIEWER_HOST,
} from './hosts.js';
import { ARTICLE_QUEUE_WAIT_MS, CALL_BUDGET_MS, MAX_QUEUE_WAIT_MS } from './limits.js';
import { retryWithinBudget } from './retry-read.js';
import {
  incompleteAnswer,
  renameUpstreamError,
  unrecognizedAnswer,
  upstreamUnavailable,
} from './upstream-errors.js';

const EUTILS_URL = `https://${EUTILS_HOST.hostname}/entrez/eutils/`;
const DATASETS_URL = `https://${DATASETS_HOST.hostname}/datasets/v2/`;
const VIEWER_URL = `https://${VIEWER_HOST.hostname}/geo/query/acc.cgi`;

const MAX_CONCURRENT_PER_HOST = 4;

/** Read from the package root, three levels up from this file in `src/` and in `dist/`. */
const { version } = z
  .object({ version: z.string() })
  .parse(JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')));
const USER_AGENT = `ncbi-geo-mcp-server/${version} (+https://github.com/cyanheads/ncbi-geo-mcp-server)`;

/** What {@link createNcbiHttp} returns: the service, and the release of its queues for `teardown()`. */
export interface NcbiHttpClient extends NcbiHttp {
  dispose(): void;
}

interface PacedHost extends NcbiHost {
  pacer: Pacer;
}

interface RequestSpec extends Omit<FetchWithTimeoutOptions, 'headers' | 'signal'> {
  headers?: Record<string, string>;
  url: string;
}

function pacedHost(host: NcbiHost, startsPerSecond: number): PacedHost {
  return {
    ...host,
    pacer: createPacer({
      name: host.hostname,
      limits: [{ requests: startsPerSecond, perMs: 1000 }],
      maxConcurrent: MAX_CONCURRENT_PER_HOST,
      cooldown: { baseMs: 1000, maxMs: 30_000 },
    }),
  };
}

/** Builds the client and its four queues. One per process, since the queues hold the request rates. */
export function createNcbiHttp({ config }: { config: ServerConfig }): NcbiHttpClient {
  const { ncbiApiKey, ncbiAdminEmail } = config;
  const eutilsHost = pacedHost(EUTILS_HOST, ncbiApiKey ? 10 : 3);
  const datasetsHost = pacedHost(DATASETS_HOST, ncbiApiKey ? 10 : 5);
  const viewerHost = pacedHost(VIEWER_HOST, 2);
  const staticHost = pacedHost(STATIC_HOST, 5);

  /** An answer from one of the two APIs, which `read` takes whole inside the request's slot, retried as one unit. */
  async function whole<T>(
    host: PacedHost,
    request: RequestSpec,
    read: (exchange: Promise<Response>) => Promise<T>,
    ctx: Context,
    maxWaitMs = MAX_QUEUE_WAIT_MS,
  ): Promise<T> {
    const signal = callSignal(ctx);
    // A followed redirect would carry the key with it.
    const spec: RequestSpec = { ...request, redirect: 'manual' };
    const attempt = () =>
      host.pacer.run(() => read(send(spec, ctx, signal)), { signal, maxWaitMs });
    try {
      return await retryWithinBudget(host.hostname, ctx, defaultIsTransient, attempt);
    } catch (error) {
      if (ncbiApiKey && error instanceof McpError && error.data?.status === 400) {
        throw configurationError(
          `NCBI's ${host.label} rejected the request with HTTP status 400. The likely cause is NCBI_API_KEY: check that the key is current, or unset it.`,
          { host: host.hostname, status: 400 },
          { cause: error },
        );
      }
      throw renameUpstreamError(error, host, ctx, host.pacer.cooldown.remainingMs);
    }
  }

  async function json<T>(
    host: PacedHost,
    request: RequestSpec,
    schema: z.ZodType<T>,
    ctx: Context,
    maxWaitMs?: number,
  ): Promise<T> {
    const read = async (exchange: Promise<Response>) =>
      parseJson(host, await (await exchange).text());
    const parsed = schema.safeParse(await whole(host, request, read, ctx, maxWaitMs));
    if (!parsed.success) throw unrecognizedAnswer(host, parsed.error);
    return parsed.data;
  }

  /** A request to E-utilities. */
  function eutilsRequest(util: string, params: Record<string, string>): RequestSpec {
    const body = new URLSearchParams({
      ...params,
      tool: 'ncbi-geo-mcp-server',
      ...(ncbiAdminEmail && { email: ncbiAdminEmail }),
      ...(ncbiApiKey && { api_key: ncbiApiKey }),
    });
    return { url: `${EUTILS_URL}${util}.fcgi`, method: 'POST', body };
  }

  /** A streamed answer. The request is retried up to its headers, and its slot is held until the body is over. */
  async function stream(host: PacedHost, request: RequestSpec, ctx: Context): Promise<Response> {
    const signal = callSignal(ctx);
    const renameBodyError = (error: unknown) =>
      signal.aborted ? renameBudgetError(error, ctx) : incompleteAnswer(host, error);

    const attempt = () => {
      const { promise, resolve, reject } = Promise.withResolvers<Response>();
      const holdSlot = async () => {
        const exchange = new AbortController();
        const abortExchange = (reason: unknown) => exchange.abort(reason);
        const onAbort = () => abortExchange(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        try {
          const held = holdBody(await send(request, ctx, exchange.signal), {
            signal,
            abortExchange,
            rename: renameBodyError,
          });
          resolve(held.response);
          await held.closed;
        } finally {
          signal.removeEventListener('abort', onAbort);
        }
      };
      host.pacer.run(holdSlot, { signal, maxWaitMs: MAX_QUEUE_WAIT_MS }).catch(reject);
      return promise;
    };

    try {
      return await retryWithinBudget(host.hostname, ctx, defaultIsTransient, attempt);
    } catch (error) {
      throw renameUpstreamError(error, host, ctx, host.pacer.cooldown.remainingMs);
    }
  }

  return {
    eutils(util, params, schema, ctx, maxWaitMs) {
      return json(
        eutilsHost,
        eutilsRequest(util, { ...params, retmode: 'json' }),
        schema,
        ctx,
        maxWaitMs,
      );
    },

    pmcArticle(pmcid, ctx) {
      const params = { db: 'pmc', id: pmcid.slice(3), retmode: 'xml' };
      const read = async (exchange: Promise<Response>) => (await exchange).text();
      return whole(eutilsHost, eutilsRequest('efetch', params), read, ctx, ARTICLE_QUEUE_WAIT_MS);
    },

    runTable(experiments, ctx) {
      const id = experiments.join(',');
      const params = { db: 'sra', id, rettype: 'runinfo', retmode: 'text' };
      const request: RequestSpec = {
        ...eutilsRequest('efetch', params),
        errorBodyLimit: EMPTY_LIST_BYTES,
        expectedStatuses: [400],
      };
      const read = async (exchange: Promise<Response>) => {
        let text: string;
        try {
          text = await (await exchange).text();
        } catch (error) {
          if (isEmptyList(error)) return;
          throw error;
        }
        // Without its last line break, the answer broke off.
        if (!text.startsWith('Run,') || !text.endsWith('\n')) throw unrecognizedAnswer(eutilsHost);
        return text;
      };
      return whole(eutilsHost, request, read, ctx);
    },

    datasets(path, schema, ctx) {
      const url = urlUnder(DATASETS_URL, path);
      const headers = ncbiApiKey ? { 'api-key': ncbiApiKey } : undefined;
      return json(datasetsHost, { url, ...(headers && { headers }) }, schema, ctx);
    },

    viewer(params, ctx) {
      return stream(viewerHost, { url: `${VIEWER_URL}?${new URLSearchParams(params)}` }, ctx);
    },

    async staticFile(url, { range, allow404 = false, headOnly = false }, ctx) {
      const request: RequestSpec = {
        url: urlUnder(STATIC_URL, url),
        // The stored bytes, so that Content-Length and ranges count what is read.
        headers: { 'Accept-Encoding': 'identity', ...(range && { Range: range }) },
        ...(headOnly && { method: 'HEAD' }),
        ...(allow404 && { expectedStatuses: [404] }),
      };
      try {
        return await stream(staticHost, request, ctx);
      } catch (error) {
        if (allow404 && error instanceof McpError && error.data?.status === 404) return;
        throw error;
      }
    },

    dispose() {
      for (const { pacer } of [eutilsHost, datasetsHost, viewerHost, staticHost]) pacer.dispose();
    },
  };
}

/**
 * One exchange, ended by `signal` in whatever phase it is. An error body is kept only up to the request's own limit,
 * and not at all without one, since E-utilities echoes the key in some.
 */
function send(
  { url, headers, ...init }: RequestSpec,
  ctx: Context,
  signal: AbortSignal,
): Promise<Response> {
  return fetchWithTimeout(url, CALL_BUDGET_MS, ctx, {
    errorBodyLimit: 0,
    ...init,
    headers: { 'User-Agent': USER_AGENT, ...headers },
    signal,
  });
}

/** Enough of an error body for {@link isEmptyList}: its first two characters and its last three, never a key. */
const EMPTY_LIST_BYTES = 5;

/**
 * Whether E-utilities refused a list of accessions because it knows none of them: `400` with `ID+list+is+empty!…`.
 * A `400` for the key is JSON.
 */
function isEmptyList(error: unknown): boolean {
  if (!(error instanceof McpError) || error.data?.status !== 400) return false;
  return String(error.data.body).startsWith('ID');
}

/** `url` resolved against `base`, and refused when it leads anywhere else. */
function urlUnder(base: string, url: string): string {
  const { href } = new URL(url, base);
  if (!href.startsWith(base)) throw new Error(`Refusing a URL outside ${base}`);
  return href;
}

/** Where E-utilities puts a failure it reports inside a `200`. */
const EutilsFailureSchema = z.object({
  ERROR: z.unknown().optional(),
  error: z.unknown().optional(),
  esearchresult: z.object({ ERROR: z.unknown().optional() }).optional(),
});

function parseJson(host: NcbiHost, text: string): unknown {
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    // The parser's message quotes the page it was given, so it is not kept as the cause.
    throw unrecognizedAnswer(host);
  }
  if (host.hostname === EUTILS_HOST.hostname) {
    const { data } = EutilsFailureSchema.safeParse(answer);
    if (data?.ERROR ?? data?.error ?? data?.esearchresult?.ERROR) {
      throw upstreamUnavailable(host, 'reported a failure of its own');
    }
  }
  return answer;
}
