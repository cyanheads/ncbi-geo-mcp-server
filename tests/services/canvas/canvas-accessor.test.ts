/**
 * @fileoverview Tests for reaching a canvas: its declared failures, turns to write, and dropping tables.
 * @module tests/services/canvas/canvas-accessor.test
 */

import type { DataCanvas } from '@cyanheads/mcp-ts-core/canvas';
import { configurationError, JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  dropCanvas,
  dropTable,
  setCanvas,
  withCanvas,
  writeToCanvas,
} from '@/services/canvas/canvas-accessor.js';
import { saveTableRecords, type TableRecord } from '@/services/canvas/table-metadata.js';
import { useCanvas } from '../../helpers/canvas.js';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';

const clock = useFakeClock();
const canvas = useCanvas({ maxCanvasesPerTenant: 2 });

const HOUR_MS = 60 * 60 * 1000;
const UNKNOWN = 'abcdefghij';

const mint = async (ctx = testContext()) => ({
  canvasId: await withCanvas(undefined, ctx, (open) => open.canvasId),
});

/** A hint of the framework's own would keep the recovery the tool declares from the caller. */
const noHint = (error: unknown) => {
  const { data } = error as { data: Record<string, unknown> };
  expect(data).not.toHaveProperty('recovery');
  expect(data).not.toHaveProperty('tenantId');
};

describe('withCanvas', () => {
  it('opens a canvas again by its ID, for the same tenant alone', async () => {
    const target = await mint();
    expect(await withCanvas(target.canvasId, testContext(), (open) => open.canvasId)).toBe(
      target.canvasId,
    );
    const stranger = testContext({ tenantId: 'stranger' });
    const refused = await outcome(withCanvas(target.canvasId, stranger, () => 'opened'));
    expect(refused).toMatchObject({ data: { reason: 'canvas_not_found' } });
    noHint(refused);
  });

  it('says not found for an unknown and for an expired canvas, and keeps the cause', async () => {
    const target = await mint();
    await clock.advance(25 * HOUR_MS);
    for (const canvasId of [UNKNOWN, target.canvasId]) {
      const refused = await outcome(withCanvas(canvasId, testContext(), () => 'opened'));
      expect(refused).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'canvas_not_found' },
        cause: { data: { reason: 'canvas_not_found' } },
      });
      noHint(refused);
    }
  });

  it('keeps a canvas for 24 hours after its last use', async () => {
    const target = await mint();
    for (let day = 0; day < 3; day++) {
      await clock.advance(23 * HOUR_MS);
      expect(await canvas.names(target)).toEqual([]);
    }
  });

  it('says when the deployment has no place for another canvas', async () => {
    await mint();
    await mint();
    const refused = await outcome(mint());
    expect(refused).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'canvas_capacity_exhausted' },
    });
    noHint(refused);
    await expect(mint(testContext({ tenantId: 'another' }))).resolves.toBeDefined();
  });

  describe('at the limit of canvases', () => {
    const MINUTE_MS = 60 * 1000;
    const isOpen = async (canvasId: string) =>
      (await outcome(withCanvas(canvasId, testContext(), () => 'opened'))) === 'opened';

    it('gives the place of the one unused for longest to a new one, after ten minutes', async () => {
      const first = await mint();
      const second = await mint();
      await clock.advance(5 * MINUTE_MS);
      // Opened again, the older one is no longer the longest unused.
      expect(await isOpen(first.canvasId)).toBe(true);
      await clock.advance(5 * MINUTE_MS);
      const third = await mint();
      expect(await isOpen(second.canvasId)).toBe(false);
      expect(await isOpen(first.canvasId)).toBe(true);
      expect(await isOpen(third.canvasId)).toBe(true);
    });

    it('takes no canvas used in the last ten minutes', async () => {
      const held = [await mint(), await mint()];
      await clock.advance(10 * MINUTE_MS - 1);
      expect(await outcome(mint())).toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'canvas_capacity_exhausted' },
      });
      for (const { canvasId } of held) expect(await isOpen(canvasId)).toBe(true);
    });

    it('gives each of several new ones a place of its own', async () => {
      const old = [await mint(), await mint()];
      await clock.advance(10 * MINUTE_MS);
      const minted = await Promise.all([mint(), mint()]);
      for (const { canvasId } of old) expect(await isOpen(canvasId)).toBe(false);
      for (const { canvasId } of minted) expect(await isOpen(canvasId)).toBe(true);
    });

    it('takes no place from another tenant', async () => {
      const stranger = testContext({ tenantId: 'stranger' });
      const theirs = await mint(stranger);
      await clock.advance(10 * MINUTE_MS);
      await mint();
      await mint();
      expect(await outcome(mint())).toMatchObject({
        data: { reason: 'canvas_capacity_exhausted' },
      });
      const later = testContext({ tenantId: 'stranger' });
      expect(await outcome(withCanvas(theirs.canvasId, later, () => 'opened'))).toBe('opened');
    });

    it('looks past canvases that were dropped or have expired', async () => {
      const dropped = await mint();
      await dropCanvas(dropped.canvasId, testContext());
      const kept = [await mint(), await mint()];
      await clock.advance(10 * MINUTE_MS);
      await expect(mint()).resolves.toBeDefined();
      expect(await isOpen(kept[0]?.canvasId ?? '')).toBe(false);
      expect(await isOpen(kept[1]?.canvasId ?? '')).toBe(true);
    });
  });

  it('is unavailable when SQL tables are off, or DuckDB is not installed', async () => {
    const missing = configurationError('DuckDB is not installed.');
    const notInstalled = { acquire: () => Promise.reject(missing) } as unknown as DataCanvas;
    for (const none of [undefined, notInstalled]) {
      setCanvas(none);
      expect(await outcome(mint())).toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'canvas_unavailable' },
      });
    }
  });

  it("passes the SQL gate's errors on with their own hint", async () => {
    const target = await mint();
    expect(await outcome(canvas.rows(target, 'SELECT * FROM nothing_here'))).toMatchObject({
      data: { reason: 'missing_table', recovery: { hint: expect.any(String) } },
    });
  });

  it('says that the call ran out of time, and leaves the cancellation of the caller as it is', async () => {
    const target = await mint();
    const late = testContext();
    await clock.advance(50_000);
    expect(await outcome(withCanvas(target.canvasId, late, () => 'opened'))).toMatchObject({
      data: { reason: 'call_timed_out' },
    });
    const caller = new AbortController();
    const cancelled = withCanvas(
      target.canvasId,
      testContext({ signal: caller.signal }),
      (_canvas, signal) => {
        caller.abort(new DOMException('gone', 'AbortError'));
        signal.throwIfAborted();
      },
    );
    expect(await outcome(cancelled)).toMatchObject({ name: 'AbortError', message: 'gone' });
  });
});

describe('writeToCanvas', () => {
  /** A write that lasts until the test ends it. */
  const heldWrite = (canvasId: string, log: string[], name: string, ctx = testContext()) => {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const done = writeToCanvas(canvasId, ctx, async () => {
      log.push(`${name} starts`);
      await promise;
      log.push(`${name} ends`);
      return name;
    });
    return { done: outcome(done), end: resolve, fail: reject };
  };

  it('runs the writes to one canvas one at a time, in the order they came', async () => {
    const { canvasId } = await mint();
    const log: string[] = [];
    const writes = ['a', 'b', 'c'].map((name) => heldWrite(canvasId, log, name));
    await clock.tick();
    expect(log).toEqual(['a starts']);
    for (const { end } of writes) end();
    await Promise.all(writes.map(({ done }) => done));
    expect(log).toEqual(['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
  });

  it('lets another canvas be written meanwhile', async () => {
    const [first, second] = [await mint(), await mint()];
    const log: string[] = [];
    const held = heldWrite(first.canvasId, log, 'held');
    expect(await writeToCanvas(second.canvasId, testContext(), async () => 'done')).toBe('done');
    held.end();
    await held.done;
  });

  it('gives the turn on after a write that fails', async () => {
    const { canvasId } = await mint();
    const log: string[] = [];
    const failing = heldWrite(canvasId, log, 'failing');
    const next = heldWrite(canvasId, log, 'next');
    await clock.tick();
    failing.fail(new Error('broke'));
    next.end();
    expect(await failing.done).toMatchObject({ message: 'broke' });
    expect(await next.done).toBe('next');
  });

  it('lets a writer that gives up leave the line, with its own reason', async () => {
    const { canvasId } = await mint();
    const log: string[] = [];
    const giveUp = new AbortController();
    const first = heldWrite(canvasId, log, 'first');
    await clock.tick();
    const quitter = heldWrite(canvasId, log, 'quitter', testContext({ signal: giveUp.signal }));
    const last = heldWrite(canvasId, log, 'last');
    await clock.tick();
    giveUp.abort(new DOMException('gone', 'AbortError'));
    expect(await quitter.done).toMatchObject({ name: 'AbortError', message: 'gone' });
    first.end();
    last.end();
    expect([await first.done, await last.done]).toEqual(['first', 'last']);
    expect(log).not.toContain('quitter starts');
  });

  it('ends the wait of a writer whose call runs out of time', async () => {
    const { canvasId } = await mint();
    const log: string[] = [];
    const first = heldWrite(canvasId, log, 'first');
    await clock.tick();
    const waiting = heldWrite(canvasId, log, 'waiting');
    await clock.advance(50_000);
    expect(await waiting.done).toMatchObject({ data: { reason: 'call_timed_out' } });
    first.end();
    await first.done;
  });
});

describe('dropTable', () => {
  const record = (kind: TableRecord['kind'], partner?: string): TableRecord => ({
    identity: 'x',
    kind,
    size: { columnCount: 1, otherChars: 0, rowCount: 1, texts: [] },
    ...(partner && { partner }),
  });

  /** A wide table with its view, and a table of its own, in the state of `ctx`. */
  const staged = async () => {
    const ctx = testContext();
    const target = await mint(ctx);
    await withCanvas(target.canvasId, ctx, async (open) => {
      await open.registerTable('gse1_tpm_wide', [{ a: 1 }]);
      await open.registerView('gse1_tpm', 'SELECT * FROM gse1_tpm_wide');
      await open.registerTable('gse1_samples', [{ a: 1 }]);
    });
    const records = new Map([
      ['gse1_tpm_wide', record('table', 'gse1_tpm')],
      ['gse1_tpm', record('view', 'gse1_tpm_wide')],
      ['gse1_samples', record('table')],
    ]);
    await saveTableRecords(target.canvasId, records, ctx);
    return { ...target, drop: (name: string) => dropTable(target.canvasId, name, laterCall(ctx)) };
  };

  it.each(['gse1_tpm', 'gse1_tpm_wide', 'GSE1_TPM'])(
    'drops the view and the wide table together, by the name %s',
    async (name) => {
      const target = await staged();
      expect((await target.drop(name)).sort()).toEqual(['gse1_tpm', 'gse1_tpm_wide']);
      expect(await canvas.names(target)).toEqual(['gse1_samples']);
      expect(await target.drop(name)).toEqual([]);
    },
  );

  it('drops a table that has no view alone', async () => {
    const target = await staged();
    expect(await target.drop('gse1_samples')).toEqual(['gse1_samples']);
    expect(await canvas.names(target)).toEqual(['gse1_tpm', 'gse1_tpm_wide']);
  });

  it.each(['no_such_table', 'select', 'gse1_samples; DROP TABLE gse1_tpm_wide', '', 'tableau 1'])(
    'removes nothing for %j',
    async (name) => {
      const target = await staged();
      expect(await target.drop(name)).toEqual([]);
      expect(await canvas.names(target)).toHaveLength(3);
    },
  );

  it("removes nothing on a canvas that is unknown, malformed, or another tenant's", async () => {
    const target = await staged();
    const stranger = testContext({ tenantId: 'stranger' });
    expect(await dropTable(target.canvasId, 'gse1_samples', stranger)).toEqual([]);
    expect(await dropTable(UNKNOWN, 'gse1_samples', testContext())).toEqual([]);
    expect(await dropTable('x', 'gse1_samples', testContext())).toEqual([]);
    expect(await canvas.names(target)).toHaveLength(3);
  });

  it('fails when there are no SQL tables at all', async () => {
    setCanvas(undefined);
    expect(await outcome(dropTable(UNKNOWN, 'gse1_samples', testContext()))).toMatchObject({
      data: { reason: 'canvas_unavailable' },
    });
  });
});

describe('dropCanvas', () => {
  it('frees the place of a canvas', async () => {
    const target = await mint();
    await mint();
    await dropCanvas(target.canvasId, testContext());
    await expect(mint()).resolves.toBeDefined();
    expect(await outcome(canvas.names(target))).toMatchObject({
      data: { reason: 'canvas_not_found' },
    });
  });
});
