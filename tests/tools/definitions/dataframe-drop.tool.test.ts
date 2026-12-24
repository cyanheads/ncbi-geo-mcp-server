/**
 * @fileoverview Tests for `ncbigeo_dataframe_drop`: which tables go together, what is left alone, and that clients see the tool only when its switch is on.
 * @module tests/tools/definitions/dataframe-drop.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createWorkerHandler } from '@cyanheads/mcp-ts-core/worker';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataframeDropTool } from '@/mcp-server/tools/definitions/dataframe-drop.tool.js';
import { setCanvas, writeToCanvas } from '@/services/canvas/canvas-accessor.js';
import { useCanvas } from '../../helpers/canvas.js';
import { useCapturedLog } from '../../helpers/captured-log.js';
import { testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { gz } from '../../helpers/fixtures.js';
import { useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';
import {
  MATRIX_PATH,
  matrixRefOf,
  matrixText,
  sampleOf,
  sheetOf,
} from '../../helpers/staged-data.js';
import { callTool, expectFailure, type ToolCallOptions } from '../../helpers/tool-calls.js';

// The switch is read while the tool's module loads.
vi.hoisted(() => {
  process.env.NCBIGEO_DATAFRAME_DROP_ENABLED = 'true';
});

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();
const canvas = useCanvas();

type Input = Parameters<typeof callTool<typeof dataframeDropTool>>[1];
const drop = (input: Input, options?: ToolCallOptions) =>
  clock.settle(callTool(dataframeDropTool, input, options));

/** GSE1 as `ncbigeo_get_expression` stages it: a samples table, a wide table, and the view over it. */
async function stageStudy(caller = testContext()) {
  const { canvasId } = await services.staging.open(undefined, caller);
  const samples = [sampleOf('GSM1')];
  const target = { canvasId, tables: [], replaced: [] };
  ncbi.file(MATRIX_PATH, gz(matrixText(['GSM1'], ['p1', 5.5])));
  await services.staging.samples(sheetOf(samples), undefined, target, caller);
  const matrix = services.staging.matrix(
    matrixRefOf(['GSM1']),
    { samples },
    new Map(),
    target,
    caller,
  );
  await clock.settle(matrix);
  return { caller, canvas_id: canvasId };
}

const ALL = ['gse1_gpl570', 'gse1_gpl570_wide', 'gse1_samples'];

describe('dropping a table', () => {
  it.each(['gse1_gpl570', 'gse1_gpl570_wide', ' GSE1_GPL570\n'])(
    'removes a wide table and its view together, by either name: %j',
    async (table) => {
      const { caller, canvas_id } = await stageStudy();
      const { data, text } = await drop({ canvas_id, table }, { caller });
      expect(data).toEqual({ table, dropped: true, removed: ['gse1_gpl570', 'gse1_gpl570_wide'] });
      expect(text).toContain('Dropped: true. Removed: `gse1_gpl570`, `gse1_gpl570_wide`.');
      expect(await canvas.names({ canvasId: canvas_id })).toEqual(['gse1_samples']);
    },
  );

  it('removes a table that stands alone, and does nothing the second time', async () => {
    const { caller, canvas_id } = await stageStudy();
    const input = { canvas_id, table: 'gse1_samples' };
    expect((await drop(input, { caller })).data.removed).toEqual(['gse1_samples']);
    const { data, text } = await drop(input, { caller });
    expect(data).toEqual({
      table: 'gse1_samples',
      dropped: false,
      removed: [],
      notice: 'Nothing was deleted: the canvas has expired, or has no table of this name.',
    });
    expect(text).toContain('Dropped: false. Removed: nothing.');
  });

  it.each(['nope', '', '*', 'gse1_samples; DROP TABLE x', 'gse1_%', '__proto__'])(
    'removes nothing for %j',
    async (table) => {
      const { caller, canvas_id } = await stageStudy();
      const { data } = await drop({ canvas_id, table }, { caller });
      expect(data).toMatchObject({ table, dropped: false, removed: [] });
      expect(await canvas.names({ canvasId: canvas_id })).toEqual(ALL);
    },
  );

  it('removes nothing from an unknown canvas, an expired one, or another caller’s', async () => {
    const table = 'gse1_samples';
    const nothing = { table, dropped: false, removed: [] };
    expect((await drop({ canvas_id: 'AAAAAAAAAA', table })).data).toMatchObject(nothing);

    const stranger = await stageStudy(testContext({ tenantId: 'someone-else' }));
    const foreign = await drop({ canvas_id: stranger.canvas_id, table });
    expect(foreign.data).toMatchObject(nothing);

    const { caller, canvas_id } = await stageStudy();
    await clock.advance(24 * 60 * 60 * 1000 + 1);
    expect((await drop({ canvas_id, table }, { caller })).data).toMatchObject(nothing);
  });
});

describe('a call that fails', () => {
  it('says so when the deployment has no SQL tables', async () => {
    setCanvas(undefined);
    const failed = await drop({ canvas_id: 'AAAAAAAAAA', table: 'x' });
    const hint = 'Page the results of ncbigeo_get_samples';
    expectFailure(failed, JsonRpcErrorCode.ServiceUnavailable, 'canvas_unavailable', hint);
  });

  it('waits for a stage that is still writing, until the limit of one call', async () => {
    const { caller, canvas_id } = await stageStudy();
    const { promise, resolve } = Promise.withResolvers<void>();
    const stage = writeToCanvas(canvas_id, caller, () => promise);
    await clock.tick();
    const call = callTool(dataframeDropTool, { canvas_id, table: 'gse1_samples' }, { caller });
    await clock.advance(50_000);
    const hint = 'Another call is still staging data on this canvas.';
    expectFailure(await call, JsonRpcErrorCode.Timeout, 'call_timed_out', hint);
    resolve();
    await stage;
    expect(await canvas.names({ canvasId: canvas_id })).toEqual(ALL);
  });
});

describe('the switch', () => {
  useCapturedLog();
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  /** Names of the tools a client is offered when the two environment variables have these values. */
  async function offered(dropEnabled: string | undefined, provider?: string): Promise<string[]> {
    vi.stubEnv('NCBIGEO_DATAFRAME_DROP_ENABLED', dropEnabled);
    vi.stubEnv('CANVAS_PROVIDER_TYPE', provider);
    vi.resetModules();
    const { toolDefinitions } = await import('@/mcp-server/tools/definitions/index.js');
    const server = createWorkerHandler({
      name: 'ncbi-geo-mcp-server',
      tools: toolDefinitions,
      sessionMode: 'stateless',
    });
    const request = new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    type Fetch = Parameters<typeof server.fetch>;
    const call = { waitUntil: () => undefined, passThroughOnException: () => undefined };
    const bindings = { MCP_ALLOWED_ORIGINS: '*' };
    const answer = await clock.settle(
      Promise.resolve(server.fetch(request as Fetch[0], bindings as Fetch[1], call as never)),
    );
    const names = (await answer.text()).matchAll(/"name":"(ncbigeo_\w+)"/g);
    return Array.from(names, ([, name = '']) => name);
  }

  it.each([undefined, '', 'false', 'maybe'])('leaves the tool out when it is %j', async (value) => {
    const names = await offered(value);
    expect(names).toContain('ncbigeo_dataframe_query');
    expect(names).not.toContain('ncbigeo_dataframe_drop');
  });

  it('offers the tool when it is on', async () => {
    expect(await offered('true')).toContain('ncbigeo_dataframe_drop');
  });

  it('goes with the other two when SQL tables are turned off, and the other seven stay', async () => {
    const names = await offered('true', 'none');
    expect(names).toHaveLength(7);
    expect(names.join(' ')).not.toContain('dataframe');
  });

  it('offers all ten when the provider is blank', async () => {
    expect(await offered('true', '')).toHaveLength(10);
  });

  it('is off as a rule, so no other tool sends a caller to this one', async () => {
    const { toolDefinitions } = await import('@/mcp-server/tools/definitions/index.js');
    const others = toolDefinitions.filter(({ name }) => name !== 'ncbigeo_dataframe_drop');
    expect(others).toHaveLength(9);
    for (const { description, errors } of others) {
      expect(JSON.stringify([description, errors])).not.toContain('dataframe_drop');
    }
  });
});
