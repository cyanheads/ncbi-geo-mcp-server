/**
 * @fileoverview Stands in for NCBI at `fetch`: the four hosts answer from what a test registers, and every other request fails the test.
 *
 * ```ts
 * const ncbi = useNcbi();
 *
 * it('reads a study', async () => {
 *   ncbi.directory('series/GSE249nnn/GSE249301/suppl/', [{ name: 'GSE249301_CountMatrix.txt.gz', size: '846K' }]);
 *   ncbi.file('series/GSE249nnn/GSE249301/suppl/GSE249301_CountMatrix.txt.gz', gz('Gene\tS1\ng1\t5\n'));
 *   ncbi.missing('series/GSE249nnn/GSE249301/matrix/');
 *   ncbi.viewer({ acc: 'GSE249301', targ: 'self' }, fixtureText('viewer/GSE249301.txt'));
 *   ncbi.eutils('esummary', { db: 'gds' }, (params) => summariesOf(params.id));
 *   ncbi.datasets('gene/symbol/TP53/taxon/9606', fixtureJson('datasets/tp53.json'));
 *   // … then call a service from useServices(), and look at what was asked:
 *   expect(ncbi.requests('static')).toHaveLength(3);
 * });
 * ```
 *
 * - A route takes one reply, or a list to give in turn; the last one repeats. The newest route that fits a request
 *   answers it, so a test can replace one of its `beforeEach`.
 * - Replies other than a plain body: {@link status}, {@link unreadable}, {@link stalled}, {@link brokenOff}, {@link unreachable}.
 * - After each test, a request no route fits and a body that was neither read to its end nor cancelled are failures.
 *   An unread body holds one of its host's four request slots.
 * @module tests/helpers/ncbi-router
 */

import { createFetchMock } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect } from 'vitest';

const HOSTS = {
  'eutils.ncbi.nlm.nih.gov': { host: 'eutils', root: '/entrez/eutils/' },
  'api.ncbi.nlm.nih.gov': { host: 'datasets', root: '/datasets/v2/' },
  'www.ncbi.nlm.nih.gov': { host: 'viewer', root: '/geo/query/acc.cgi' },
  'ftp.ncbi.nlm.nih.gov': { host: 'static', root: '/geo/' },
} as const;

export type HostName = (typeof HOSTS)[keyof typeof HOSTS]['host'];

/** A request as the server sent it. */
export interface NcbiRequest {
  headers: Headers;
  host: HostName;
  method: string;
  /** Of the query or, for E-utilities, of the posted form. */
  params: Record<string, string>;
  /** What follows the host's root, as written in the URL: `esearch.fcgi`, `gene/id/7157`, `series/GSEnnn/GSE1/suppl/`. */
  path: string;
  /** When it was sent, by the test's clock. */
  sentAt: number;
  signal: AbortSignal;
  /** The whole address, for a test of what must never be in one. */
  url: string;
}

/** Makes one answer. */
export type Reply = (request: NcbiRequest) => Response | Promise<Response>;

/** Content for a 200 answer, or a {@link Reply} for anything else. */
type Answer<Content> = Content | Reply;
type Answers<Content> = Answer<Content> | readonly Answer<Content>[];

type Body = string | Uint8Array<ArrayBuffer>;

export interface FileOptions {
  /** Cuts the body into chunks of this size, to put a chunk's end inside a line or a character. The default is 16 pieces. */
  chunkBytes?: number;
  /** Added to the answer's own headers; an empty value takes one away. */
  headers?: Record<string, string>;
  /** `Last-Modified`. */
  modified?: string;
}

/** A line of a directory page. `size` is as Apache prints it: `846K`, `230`, `-`. */
export interface DirectoryEntry {
  date?: string;
  name: string;
  size?: string;
}

/** An answer with a status and no body the server would keep. */
export function status(code: number, headers: Record<string, string> = {}): Reply {
  return () => new Response('upstream says no', { status: code, headers });
}

/** A file whose headers can be read, while a request for its content fails with `code`. */
export function unreadable(code: number): Reply {
  return (request) =>
    request.method === 'HEAD' ? new Response(null, { status: 200 }) : status(code)(request);
}

/** A host that accepts the request and never answers. */
export const stalled: Reply = ({ signal }) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

/** A connection that fails before any answer. */
export const unreachable: Reply = () => Promise.reject(new TypeError('fetch failed'));

/** A body that sends `sent` and then fails, or never ends when `then` is `stall`. */
export function brokenOff(sent: Body, then: 'fail' | 'stall' = 'fail'): Reply {
  return () => {
    let isSent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!isSent) {
          isSent = true;
          return controller.enqueue(new Uint8Array(Buffer.from(sent as string)));
        }
        // A pull that never settles is a connection that stays open and silent.
        if (then === 'stall') return new Promise<void>(() => undefined);
        controller.error(new TypeError('terminated'));
        return;
      },
    });
    return new Response(body, { headers: { 'last-modified': LAST_MODIFIED } });
  };
}

/** `Last-Modified` of a file whose test does not name one: 2026-10-03. */
export const LAST_MODIFIED = 'Sat, 03 Oct 2026 20:36:00 GMT';

const isReply = (answer: unknown): answer is Reply => typeof answer === 'function';

/** Whether every named parameter has the given value. The accession in `acc` is compared without case, as GEO does. */
function fits(params: Record<string, string>, wanted: Record<string, string>): boolean {
  return Object.entries(wanted).every(([name, value]) =>
    name === 'acc' ? params[name]?.toUpperCase() === value.toUpperCase() : params[name] === value,
  );
}

function fileReply(content: Body, { chunkBytes, headers = {}, modified }: FileOptions): Reply {
  const bytes = Buffer.from(content as string);
  return (request) => {
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range') ?? '');
    const from = Number(range?.[1] ?? 0);
    const part = range ? bytes.subarray(from, Number(range[2]) + 1) : bytes;
    const all = new Headers({
      'last-modified': modified ?? LAST_MODIFIED,
      'content-length': String(part.byteLength),
      ...(range && {
        'content-range': `bytes ${from}-${from + part.byteLength - 1}/${bytes.byteLength}`,
      }),
    });
    for (const [name, value] of Object.entries(headers)) {
      if (value === '') all.delete(name);
      else all.set(name, value);
    }
    if (request.method === 'HEAD') return new Response(null, { headers: all });
    let at = 0;
    // In several pieces, since the streams on the way buffer one each and would swallow a small body unread.
    const size = chunkBytes ?? Math.max(1, Math.ceil(part.byteLength / 16));
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at >= part.byteLength) return controller.close();
        controller.enqueue(new Uint8Array(part.subarray(at, at + size)));
        at += size;
      },
    });
    return new Response(body, { status: range ? 206 : 200, headers: all });
  };
}

const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/** A directory page in the shape Apache gives GEO's. */
export function directoryPage(path: string, entries: readonly DirectoryEntry[]): string {
  const folder = `/geo/${path.replace(/\/$/, '')}`;
  const rows = entries.map(({ name, date = '2023-12-04', size = '846K' }) => {
    const href = escapeHtml(encodeURI(name).replaceAll('?', '%3F').replaceAll('#', '%23'));
    return `<a href="${href}">${escapeHtml(name)}</a>     ${date} 14:03  ${size}  \n`;
  });
  return `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">
<html>
 <head>
  <title>Index of ${folder}</title>
 </head>
 <body>
<h1>Index of ${folder}</h1>
<pre>Name                             Last modified      Size  <hr><a href="${folder.slice(0, folder.lastIndexOf('/') + 1)}">Parent Directory</a>                                      -   
${rows.join('')}<hr></pre>
<a href="https://www.hhs.gov/vulnerability-disclosure-policy/index.html">HHS Vulnerability Disclosure</a>
</body></html>
`;
}

const MISSING_PAGE = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en" xml:lang="en">
<head><title>Object not found!</title></head>
<body><h1>Object not found!</h1><p>The requested URL was not found on this server.</p></body></html>
`;

export interface NcbiRouter {
  /** The gene service. `path` is what follows `datasets/v2/`, as the server writes it, without the query. */
  datasets(path: string, json: Answers<unknown>, query?: Record<string, string>): void;
  /** A directory page of the static host. `path` is under `/geo/`, with its closing slash. */
  directory(path: string, entries: readonly DirectoryEntry[]): void;
  /** An E-utility, for requests that carry at least `params`. A function gets the request's own parameters. */
  eutils(
    util: 'esearch' | 'esummary' | 'elink' | 'efetch',
    params: Record<string, string>,
    json: object | ((params: Record<string, string>) => object) | readonly Reply[],
  ): void;
  /** A file of the static host, by its path under `/geo/`. Honors `Range` and `HEAD`. */
  file(path: string, body: Answers<Body>, options?: FileOptions): void;
  /** A path of the static host that answers 404. */
  missing(path: string): void;
  /** Every request so far, in order, or those to one host. */
  requests(host?: HostName): NcbiRequest[];
  /** The record viewer, for requests that carry at least `params`. HTML is sent as `text/html`, all else as `geo/text`. */
  viewer(params: Record<string, string>, body: Answers<Body>, options?: FileOptions): void;
}

interface Route {
  fits(request: NcbiRequest): boolean;
  replies: readonly Reply[];
  used: number;
}

async function readRequest(request: Request): Promise<NcbiRequest> {
  const url = new URL(request.url);
  const place = HOSTS[url.hostname as keyof typeof HOSTS];
  if (!place || url.protocol !== 'https:' || !url.pathname.startsWith(place.root)) {
    throw new Error('not an address the server reads');
  }
  const form = request.method === 'POST' ? new URLSearchParams(await request.text()) : undefined;
  return {
    host: place.host,
    method: request.method,
    path: url.pathname.slice(place.root.length),
    params: Object.fromEntries(form ?? url.searchParams),
    headers: request.headers,
    sentAt: Date.now(),
    signal: request.signal,
    url: request.url,
  };
}

/** Installs the router around every test of the file, or of the `describe` it is called in. */
export function useNcbi(): NcbiRouter {
  let routes: Route[] = [];
  let requests: NcbiRequest[] = [];
  let unexpected: string[] = [];
  /** Bodies that are neither over nor cancelled, by what was asked. */
  const open = new Map<symbol, string>();

  /** The answer with a body that says when it is over. */
  function tracked(response: Response, label: string): Response {
    if (!response.body) return response;
    const reader = response.body.getReader();
    const id = Symbol(label);
    open.set(id, label);
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (!done) return controller.enqueue(value);
          open.delete(id);
          controller.close();
        } catch (error) {
          open.delete(id);
          controller.error(error);
        }
      },
      cancel(reason) {
        open.delete(id);
        // Not awaited: a source that has stalled never answers its cancellation either.
        reader.cancel(reason).catch(() => undefined);
      },
    });
    return new Response(body, { status: response.status, headers: response.headers });
  }

  async function answer(request: Request): Promise<Response> {
    request.signal.throwIfAborted();
    const label = `${request.method} ${request.url}`;
    let asked: NcbiRequest;
    try {
      asked = await readRequest(request);
    } catch {
      unexpected.push(label);
      return new Response(null, { status: 418 });
    }
    requests.push(asked);
    const route = routes.findLast((each) => each.fits(asked));
    const reply = route?.replies[Math.min(route.used++, route.replies.length - 1)];
    if (!reply) {
      unexpected.push(asked.method === 'POST' ? `${label} ${JSON.stringify(asked.params)}` : label);
      // A status no one repeats a request for, so the test fails at once.
      return new Response(null, { status: 418 });
    }
    const response = await reply(asked);
    return response.ok ? tracked(response, label) : response;
  }

  const http = createFetchMock([], { onUnhandled: answer });

  beforeEach(() => {
    routes = [];
    requests = [];
    unexpected = [];
    open.clear();
    http.install();
  });

  afterEach(() => {
    http.restore();
    http.reset();
    expect(unexpected, 'requests no route answers').toEqual([]);
    expect([...open.values()], 'bodies neither read to the end nor cancelled').toEqual([]);
  });

  function add<Content>(
    route: Route['fits'],
    answers: Answers<Content>,
    toReply: (content: Content) => Reply,
  ): void {
    const list = (Array.isArray(answers) ? answers : [answers]) as Answer<Content>[];
    const replies = list.map((each) => (isReply(each) ? each : toReply(each)));
    routes.push({ fits: route, replies, used: 0 });
  }

  const json =
    (content: unknown): Reply =>
    () =>
      Response.json(content);
  const at = (path: string) => (request: NcbiRequest) =>
    request.host === 'static' && request.path === path;

  return {
    requests: (host) => requests.filter((request) => !host || request.host === host),

    file(path, body, options = {}) {
      add<Body>(at(path), body, (content) => fileReply(content, options));
    },

    directory(path, entries) {
      add<Body>(at(path), directoryPage(path, entries), (page) =>
        fileReply(page, { headers: { 'content-type': 'text/html' } }),
      );
    },

    missing(path) {
      add(at(path), () => new Response(MISSING_PAGE, { status: 404 }), json);
    },

    viewer(params, body, options = {}) {
      add<Body>(
        (request) => request.host === 'viewer' && fits(request.params, params),
        body,
        (content) => {
          const isHtml = /^\s*<(?:!doctype|html)/i.test(content.toString().slice(0, 100));
          const headers = {
            'content-type': isHtml ? 'text/html' : 'geo/text',
            // The viewer sends neither of these.
            'content-length': '',
            'last-modified': '',
          };
          return fileReply(content, { ...options, headers: { ...headers, ...options.headers } });
        },
      );
    },

    datasets(path, content, query = {}) {
      add<unknown>(
        (request) =>
          request.host === 'datasets' && request.path === path && fits(request.params, query),
        content as Answers<unknown>,
        json,
      );
    },

    eutils(util, params, content) {
      const isList = Array.isArray(content);
      const reply: Reply = (request) =>
        Response.json(typeof content === 'function' ? content(request.params) : content);
      add<unknown>(
        (request) =>
          request.host === 'eutils' &&
          request.path === `${util}.fcgi` &&
          fits(request.params, params),
        isList ? (content as readonly Reply[]) : reply,
        json,
      );
    },
  };
}
