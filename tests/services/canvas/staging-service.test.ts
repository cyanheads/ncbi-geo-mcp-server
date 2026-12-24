/**
 * @fileoverview Tests for opening and finishing a stage: whose canvas it is, how long it lives, and what a failed call leaves behind.
 * @module tests/services/canvas/staging-service.test
 */

import { describe, expect, it } from 'vitest';
import { setCanvas } from '@/services/canvas/canvas-accessor.js';
import { useCanvas } from '../../helpers/canvas.js';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';
import { sampleOf, sheetOf } from '../../helpers/staged-data.js';

const clock = useFakeClock();
useNcbi();
const services = useServices();
const canvas = useCanvas({ maxCanvasesPerTenant: 2 });

const HOUR_MS = 60 * 60 * 1000;
const sheet = sheetOf([sampleOf('GSM1')]);
const { open, samples, finish } = {
  open: (...args: Parameters<typeof services.staging.open>) => services.staging.open(...args),
  samples: (...args: Parameters<typeof services.staging.samples>) =>
    services.staging.samples(...args),
  finish: (...args: Parameters<typeof services.staging.finish>) => services.staging.finish(...args),
};

/** A canvas a call has staged on and handed to its caller. */
async function finished(ctx = testContext()) {
  const target = await open(undefined, ctx);
  await samples(sheet, undefined, target, ctx);
  return await finish(target, ctx);
}

describe('a stage', () => {
  it('ends with its tables, when they expire, and what to call next', async () => {
    const staged = await finished();
    expect(staged).toEqual({
      canvasId: expect.stringMatching(/^[A-Za-z0-9_-]{10}$/),
      tables: [
        {
          name: 'gse1_samples',
          kind: 'table',
          rows: 1,
          description:
            'One row per sample of GSE1. Attribute columns are text as the submitter wrote it, letter case and accents included. TRY_CAST(column AS DOUBLE) gives a number, or NULL for a value such as 56 years.',
        },
      ],
      replaced: [],
      // 24 hours after the clock's start.
      expiresAt: '2026-10-06T12:00:00.000Z',
      next: `Call ncbigeo_dataframe_describe with canvas_id ${staged.canvasId} for columns, then ncbigeo_dataframe_query.`,
    });
  });

  it('adds to the canvas of an earlier call, and lists only its own tables', async () => {
    const ctx = testContext();
    const first = await finished(ctx);
    await clock.advance(HOUR_MS);
    const call = laterCall(ctx);
    const target = await open(first.canvasId, call);
    expect(target).toEqual({ canvasId: first.canvasId, tables: [], replaced: [] });
    await samples(sheet, [sampleOf('GSM1')], target, call);
    const staged = await finish(target, call);
    expect(staged.tables).toHaveLength(1);
    expect(staged.expiresAt).toBe('2026-10-06T13:00:00.000Z');
    expect(await canvas.names(first)).toHaveLength(2);
  });
});

describe('opening', () => {
  it.each([
    ['unknown', 'abcdefghij', 'canvas_not_found'],
    ['malformed', 'x', 'canvas_id_malformed'],
  ])('fails for an %s ID before anything is read', async (_what, canvasId, reason) => {
    expect(await outcome(open(canvasId, testContext()))).toMatchObject({ data: { reason } });
  });

  it('fails for an expired canvas, and so does a stage that began before it expired', async () => {
    const ctx = testContext();
    const staged = await finished(ctx);
    await clock.advance(24 * HOUR_MS + 1);
    const later = laterCall(ctx);
    const target = { canvasId: staged.canvasId, tables: [], replaced: [] };
    for (const work of [open(staged.canvasId, later), samples(sheet, undefined, target, later)]) {
      expect(await outcome<unknown>(work)).toMatchObject({ data: { reason: 'canvas_not_found' } });
    }
    expect(target.tables).toEqual([]);
  });

  it("fails for another tenant's canvas, which keeps its tables", async () => {
    const staged = await finished();
    const stranger = testContext({ tenantId: 'stranger' });
    const target = { canvasId: staged.canvasId, tables: [], replaced: [] };
    for (const work of [
      open(staged.canvasId, stranger),
      samples(sheet, undefined, target, stranger),
      finish(target, stranger),
    ]) {
      expect(await outcome<unknown>(work)).toMatchObject({ data: { reason: 'canvas_not_found' } });
    }
    expect(await canvas.names(staged)).toEqual(['gse1_samples']);
  });

  it('fails when SQL tables are off, as do the stages', async () => {
    setCanvas(undefined);
    const target = { canvasId: 'abcdefghij', tables: [], replaced: [] };
    const ctx = testContext();
    for (const work of [
      open(undefined, ctx),
      samples(sheet, undefined, target, ctx),
      finish(target, ctx),
    ]) {
      expect(await outcome<unknown>(work)).toMatchObject({
        data: { reason: 'canvas_unavailable' },
      });
    }
  });
});

describe('a canvas whose call failed', () => {
  it('gives its place back once that call must have ended', async () => {
    const kept = await finished();
    const lost = await open(undefined, testContext());
    // The call that opened it may still be at work.
    expect(await outcome(open(undefined, testContext()))).toMatchObject({
      data: { reason: 'canvas_capacity_exhausted' },
    });
    await clock.advance(50_000);
    await expect(open(undefined, testContext())).resolves.toBeDefined();
    expect(await outcome(open(lost.canvasId, testContext()))).toMatchObject({
      data: { reason: 'canvas_not_found' },
    });
    // The finished one was handed to its caller, and stays.
    expect(await canvas.names(kept)).toEqual(['gse1_samples']);
  });

  it("is not dropped by another tenant's call", async () => {
    const lost = await open(undefined, testContext());
    await clock.advance(50_000);
    await open(undefined, testContext({ tenantId: 'another' }));
    expect(await canvas.names(lost)).toEqual([]);
  });
});
