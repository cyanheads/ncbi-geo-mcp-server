/**
 * @fileoverview A response whose body reports when its caller is done with it, so a request slot lasts as long as the download.
 * @module services/ncbi/held-body
 */

export interface HeldBody {
  /** Resolves once the body has been read to its end, cancelled, aborted, or has failed. Never rejects. */
  closed: Promise<void>;
  /** The same status, headers, and URL over a body to read once. */
  response: Response;
}

export interface HeldBodyOptions {
  /** Ends the request behind the body. */
  abortExchange: (reason: unknown) => void;
  /** Turns a read failure, or the signal's reason, into the error the reader sees. */
  rename: (error: unknown) => unknown;
  /** Ends the body as soon as it fires, a read in flight included. */
  signal: AbortSignal;
}

/** Wraps `response` so its body ends with `signal` and {@link HeldBody.closed} says when it is over. */
export function holdBody(response: Response, options: HeldBodyOptions): HeldBody {
  const { signal, abortExchange, rename } = options;
  if (!response.body) return { response, closed: Promise.resolve() };

  const source = response.body.getReader();
  const { promise: closed, resolve } = Promise.withResolvers<void>();
  let over = false;
  let onAbort: () => void;

  const finish = () => {
    over = true;
    signal.removeEventListener('abort', onAbort);
    resolve();
  };
  /** Both halves, since which one closes the connection differs between Node and Bun. */
  const release = async (reason: unknown) => {
    // A source that already failed rejects its cancellation; there is nothing left to release then.
    await source.cancel(reason).catch(() => undefined);
    abortExchange(reason);
  };

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      onAbort = () => {
        finish();
        controller.error(rename(signal.reason));
        return release(signal.reason);
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    },
    async pull(controller) {
      try {
        const { done, value } = await source.read();
        if (over) return;
        if (done) {
          finish();
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        if (over) return;
        finish();
        controller.error(rename(error));
      }
    },
    cancel(reason) {
      finish();
      return release(reason);
    },
  });

  const { status, statusText, headers, url } = response;
  const held = new Response(body, { status, statusText, headers });
  Object.defineProperty(held, 'url', { value: url, configurable: true });
  return { response: held, closed };
}
