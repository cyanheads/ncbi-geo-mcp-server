/**
 * @fileoverview The framework's canvas over a real DuckDB in memory, new for each test and handed to the server as `setup()` does.
 *
 * ```ts
 * const clock = useFakeClock(); // first: the canvas reads its clock, so a test can let one expire
 * const canvas = useCanvas();
 *
 * it('…', async () => {
 *   const target = await services.staging.open(undefined, ctx);
 *   await services.staging.samples(sheet, undefined, target, ctx);
 *   expect(await canvas.rows(target, 'SELECT gsm FROM gse1_samples')).toEqual([{ gsm: 'GSM1' }]);
 *   expect(await canvas.names(target)).toEqual(['gse1_samples']);
 * });
 * ```
 *
 * A canvas belongs to a tenant: {@link TestCanvas.rows} and {@link TestCanvas.names} look as `default` does.
 * @module tests/helpers/canvas
 */

import { tmpdir } from 'node:os';
import {
  CanvasRegistry,
  type CanvasRegistryOptions,
  DataCanvas,
  DEFAULT_CANVAS_REGISTRY_OPTIONS,
  DuckdbProvider,
} from '@cyanheads/mcp-ts-core/canvas';
import { afterEach, beforeEach } from 'vitest';
import { setCanvas, withCanvas } from '@/services/canvas/canvas-accessor.js';
import type { StageTarget } from '@/services/ncbi/types.js';
import { testContext } from './context.js';

type OnCanvas = Pick<StageTarget, 'canvasId'>;

export interface TestCanvas {
  /** The canvas's tables and views, in alphabetical order. */
  names(target: OnCanvas): Promise<string[]>;
  /** What a query gives, run through the canvas's own gate as a caller's would be. */
  rows(target: OnCanvas, sql: string): Promise<Record<string, unknown>[]>;
}

/** Installs a canvas around every test of the file, or of the `describe` it is called in. */
export function useCanvas(options: Partial<CanvasRegistryOptions> = {}): TestCanvas {
  let canvas: DataCanvas;

  beforeEach(() => {
    const provider = new DuckdbProvider({
      defaultRowLimit: 10_000,
      exportRootPath: tmpdir(),
      memoryLimitMb: 512,
      schemaSniffRows: 100,
      tempRootPath: tmpdir(),
    });
    const registry = new CanvasRegistry(
      provider,
      { ...DEFAULT_CANVAS_REGISTRY_OPTIONS, sweeperIntervalMs: 0, ...options },
      () => Date.now(),
    );
    canvas = new DataCanvas(provider, registry);
    setCanvas(canvas);
  });

  afterEach(async () => {
    setCanvas(undefined);
    await canvas.shutdown(testContext());
  });

  return {
    names: ({ canvasId }) =>
      withCanvas(canvasId, testContext(), async (open) =>
        (await open.describe()).map(({ name }) => name).sort(),
      ),
    rows: ({ canvasId }, sql) =>
      withCanvas(canvasId, testContext(), async (open) => (await open.query(sql)).rows),
  };
}
