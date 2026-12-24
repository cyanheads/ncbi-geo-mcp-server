/**
 * @fileoverview Tests for the entry point: what it hands the framework to start with. `createApp` is replaced, so nothing starts and no port opens.
 * @module tests/index.test
 */

import type { createApp } from '@cyanheads/mcp-ts-core';
import { parseConfig } from '@cyanheads/mcp-ts-core/config';
import { createWorkerHandler } from '@cyanheads/mcp-ts-core/worker';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCapturedLog } from './helpers/captured-log.js';

type AppOptions = NonNullable<Parameters<typeof createApp>[0]>;

const app = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@cyanheads/mcp-ts-core', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createApp: app.create,
}));

useCapturedLog();
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

type Env = Partial<Record<'CANVAS_PROVIDER_TYPE' | 'NCBIGEO_DATAFRAME_DROP_ENABLED', string>>;

/** Runs the entry point as a new process would, with only these variables of its own set. */
async function start(env: Env = {}) {
  vi.stubEnv('CANVAS_PROVIDER_TYPE', env.CANVAS_PROVIDER_TYPE);
  vi.stubEnv('NCBIGEO_DATAFRAME_DROP_ENABLED', env.NCBIGEO_DATAFRAME_DROP_ENABLED);
  vi.resetModules();
  let canvasProvider: string | undefined;
  app.create.mockReset().mockImplementation(async () => {
    // Read here, since a variable set after this call would not reach the framework.
    canvasProvider = parseConfig().canvas.providerType;
  });
  await import('@/index.js');
  expect(app.create).toHaveBeenCalledOnce();
  const [options] = app.create.mock.lastCall as [AppOptions];
  return { canvasProvider, options };
}

describe('the canvas provider', () => {
  it.each([undefined, '', '  '])('is DuckDB when CANVAS_PROVIDER_TYPE is %j', async (value) => {
    const { canvasProvider } = await start(
      value === undefined ? {} : { CANVAS_PROVIDER_TYPE: value },
    );
    expect(canvasProvider).toBe('duckdb');
  });

  it('is none when the operator turns SQL tables off', async () => {
    expect((await start({ CANVAS_PROVIDER_TYPE: 'none' })).canvasProvider).toBe('none');
  });
});

describe('ncbigeo_dataframe_drop', () => {
  /** What clients are offered, and the page an operator sees, from the tools the entry point registers. */
  async function shown({ name, tools = [] }: AppOptions) {
    // The handler sets the last two for its process. Named here, they are put back after the test.
    vi.stubEnv('CANVAS_PROVIDER_TYPE', 'none');
    vi.stubEnv('IS_SERVERLESS', 'true');
    vi.stubEnv('MCP_TRANSPORT_TYPE', 'http');
    const server = createWorkerHandler({ ...(name && { name }), tools, sessionMode: 'stateless' });
    type Fetch = Parameters<typeof server.fetch>;
    const ask = async (path: string, init?: RequestInit) => {
      const request = new Request(`http://localhost${path}`, init);
      const bindings = { MCP_ALLOWED_ORIGINS: '*' };
      const call = { waitUntil: () => undefined, passThroughOnException: () => undefined };
      return (await server.fetch(request as Fetch[0], bindings as Fetch[1], call as never)).text();
    };
    const list = await ask('/mcp', {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    const offered = Array.from(list.matchAll(/"name":"(ncbigeo_\w+)"/g), ([, tool]) => tool);
    return { offered, page: await ask('/') };
  }

  const REASON = 'Dropping tables is turned off in this deployment.';

  it('is registered as disabled: no client is offered it, and the operator is told why', async () => {
    const { offered, page } = await shown((await start()).options);
    expect(offered).toHaveLength(9);
    expect(offered).not.toContain('ncbigeo_dataframe_drop');
    expect(page).toContain(REASON);
    expect(page).toContain('NCBIGEO_DATAFRAME_DROP_ENABLED=true');
  });

  it('is offered with the others once its switch is on', async () => {
    const { options } = await start({ NCBIGEO_DATAFRAME_DROP_ENABLED: 'true' });
    const { offered, page } = await shown(options);
    expect(offered).toHaveLength(10);
    expect(offered).toContain('ncbigeo_dataframe_drop');
    expect(page).not.toContain(REASON);
  });
});
