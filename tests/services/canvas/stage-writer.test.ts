/**
 * @fileoverview Tests for what holds for every stage: replacing its own tables and no others, two at once, and failures halfway.
 * @module tests/services/canvas/stage-writer.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { tableRecords } from '@/services/canvas/table-metadata.js';
import type { MatrixRef } from '@/services/ncbi/types.js';
import { useCanvas } from '../../helpers/canvas.js';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { gz } from '../../helpers/fixtures.js';
import { brokenOff, type Reply, stalled, useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';
import { MATRIX_PATH, matrixRefOf, matrixText, sampleOf } from '../../helpers/staged-data.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();
const canvas = useCanvas();

const WIDE = 'gse1_gpl570_wide';
const VIEW = 'gse1_gpl570';
const samples = [sampleOf('GSM1')];
const ref = matrixRefOf(['GSM1']);

/** The file with a row for each value. */
const holding = (...values: number[]) =>
  gz(matrixText(['GSM1'], ...values.map((value, index) => [`p${index + 1}`, value] as const)));

const load = (canvasId: string, ctx: Context, matrix: MatrixRef = ref) => {
  const target = { canvasId, tables: [], replaced: [] };
  const work = services.staging.matrix(matrix, { samples }, new Map(), target, ctx);
  return { target, work };
};

/** A canvas with the matrix `[1, 2]` staged by an earlier call. */
async function staged() {
  const ctx = testContext();
  const { canvasId } = await services.staging.open(undefined, ctx);
  ncbi.file(MATRIX_PATH, holding(1, 2));
  await clock.settle(load(canvasId, ctx).work);
  return { canvasId, ctx };
}

const values = (target: { canvasId: string }, view = VIEW) =>
  canvas
    .rows(target, `SELECT value FROM ${view} ORDER BY feature_id`)
    .then((rows) => rows.map(({ value }) => value));

/**
 * An answer that waits until the test lets it go. `asked` is over once the server has sent the request, which
 * comes after work in DuckDB that no number of turns is sure to cover.
 */
function held(body: Buffer<ArrayBuffer>): {
  asked: Promise<void>;
  release: () => void;
  reply: Reply;
} {
  const request = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  return {
    asked: request.promise,
    release: answer.resolve,
    reply: async (asked) => {
      request.resolve();
      // `stalled` fails when the request is given up, as an open connection does.
      await Promise.race([answer.promise, stalled(asked)]);
      return new Response(body);
    },
  };
}

describe('staging the same source again', () => {
  it('replaces the table and the view, and names both', async () => {
    const { canvasId, ctx } = await staged();
    ncbi.file(MATRIX_PATH, holding(10, 20, 30));
    const { target, work } = load(canvasId, laterCall(ctx));
    await clock.settle(work);
    expect(target).toMatchObject({
      tables: [
        { name: WIDE, rows: 3 },
        { name: VIEW, rows: 3 },
      ],
      replaced: [WIDE, VIEW],
    });
    expect(await values(target)).toEqual([10, 20, 30]);
    expect(await canvas.names(target)).toEqual([VIEW, WIDE]);
  });

  it('shows the new columns through the view that was there', async () => {
    const { canvasId, ctx } = await staged();
    ncbi.file(MATRIX_PATH, gz(matrixText(['GSM1', 'GSM2'], ['p1', 5, 6])));
    const target = { canvasId, tables: [], replaced: [] };
    const both = { samples: [...samples, sampleOf('GSM2')] };
    const grown = matrixRefOf(['GSM1', 'GSM2']);
    await clock.settle(services.staging.matrix(grown, both, new Map(), target, laterCall(ctx)));
    expect(await canvas.rows(target, `SELECT gsm, value FROM ${VIEW} ORDER BY gsm`)).toEqual([
      { gsm: 'GSM1', value: 5 },
      { gsm: 'GSM2', value: 6 },
    ]);
  });

  it('lets the old table be read until the new one is whole', async () => {
    const before = await staged();
    const slow = held(holding(10, 20, 30));
    ncbi.file(MATRIX_PATH, slow.reply);
    const { work } = load(before.canvasId, laterCall(before.ctx));
    await slow.asked;
    expect(await values(before)).toEqual([1, 2]);
    slow.release();
    await clock.settle(work);
    expect(await values(before)).toEqual([10, 20, 30]);
  });
});

describe('a name another source holds', () => {
  // Large studies have several matrix files for one platform.
  const SECOND = 'series/GSEnnn/GSE1/matrix/GSE1-GPL570_series_matrix-2.txt.gz';
  const second = matrixRefOf(['GSM1'], { url: `https://ftp.ncbi.nlm.nih.gov/geo/${SECOND}` });

  it('stays with its table, and the new one gets a name of its own, each time the same', async () => {
    const { canvasId, ctx } = await staged();
    ncbi.file(SECOND, holding(100));
    const first = load(canvasId, laterCall(ctx), second);
    await clock.settle(first.work);
    const again = load(canvasId, laterCall(ctx), second);
    await clock.settle(again.work);

    const names = first.target.tables.map(({ name }: { name: string }) => name);
    expect(names).toEqual([
      expect.stringMatching(/^gse1_gpl570_[0-9a-f]{6}_wide$/),
      expect.stringMatching(/^gse1_gpl570_[0-9a-f]{6}$/),
    ]);
    expect(first.target.replaced).toEqual([]);
    expect(again.target.replaced).toEqual(names);
    expect(await values(first.target)).toEqual([1, 2]);
    expect(await values(first.target, names[1])).toEqual([100]);
  });

  it('also stays with a table that has no record', async () => {
    const { canvasId } = await staged();
    // Another state store, as after a restart that kept the canvas and lost the records.
    const { target, work } = load(canvasId, testContext());
    await clock.settle(work);
    expect(target.replaced).toEqual([]);
    expect(target.tables).toHaveLength(2);
    expect(await canvas.names(target)).toHaveLength(4);
  });
});

describe('two stages at once', () => {
  it('take turns when they load the same table', async () => {
    const ctx = testContext();
    const { canvasId } = await services.staging.open(undefined, ctx);
    const slow = held(holding(1));
    ncbi.file(MATRIX_PATH, [slow.reply, holding(2, 3)]);
    const [first, next] = [load(canvasId, ctx), load(canvasId, laterCall(ctx))];
    await slow.asked;
    await clock.tick();
    expect(ncbi.requests()).toHaveLength(1);
    slow.release();
    await clock.settle(Promise.all([first.work, next.work]));
    expect([first.target.replaced, next.target.replaced]).toEqual([[], [WIDE, VIEW]]);
    expect(await values(first.target)).toEqual([2, 3]);
  });

  it('go on after one whose caller gave up in line', async () => {
    const ctx = testContext();
    const { canvasId } = await services.staging.open(undefined, ctx);
    const slow = held(holding(1));
    ncbi.file(MATRIX_PATH, slow.reply);
    const giveUp = new AbortController();
    const first = load(canvasId, ctx);
    await slow.asked;
    const quitter = load(canvasId, laterCall(ctx, { signal: giveUp.signal }));
    const refused = outcome(quitter.work);
    await clock.tick();
    giveUp.abort(new DOMException('gone', 'AbortError'));
    expect(await refused).toMatchObject({ name: 'AbortError' });
    slow.release();
    await clock.settle(first.work);
    expect(await values(first.target)).toEqual([1]);
    expect(quitter.target.tables).toEqual([]);
  });
});

describe('a stage that fails halfway', () => {
  const cutShort = gz(
    matrixText(['GSM1'], ['p1', 10], ['p2', 20]).replace('!series_matrix_table_end\n', ''),
  );

  it.each([
    ['ends without its end marker', cutShort, 'upstream_unavailable'],
    ['breaks off', brokenOff(holding(10, 20, 30).subarray(0, 40)), 'upstream_unavailable'],
    [
      'holds text among its numbers',
      gz(matrixText(['GSM1'], ['p1', 10], ['p2', 'high'])),
      'matrix_not_numeric',
    ],
  ])('leaves the earlier tables as they were when the file %s', async (_what, body, reason) => {
    const before = await staged();
    ncbi.file(MATRIX_PATH, body);
    const { target, work } = load(before.canvasId, laterCall(before.ctx));
    expect(await clock.settle(outcome(work))).toMatchObject({ data: { reason } });
    expect(target).toEqual({ canvasId: before.canvasId, tables: [], replaced: [] });
    expect(await values(before)).toEqual([1, 2]);
    // Rows on their way into a table are not read twice.
    expect(ncbi.requests()).toHaveLength(2);
  });

  it('adds no table when it is the first of its source', async () => {
    const ctx = testContext();
    const target = await services.staging.open(undefined, ctx);
    ncbi.file(MATRIX_PATH, cutShort);
    await clock.settle(outcome(load(target.canvasId, ctx).work));
    expect(await canvas.names(target)).toEqual([]);
    // The turn to write is free again.
    ncbi.file(MATRIX_PATH, holding(7));
    await clock.settle(load(target.canvasId, laterCall(ctx)).work);
    expect(await values(target)).toEqual([7]);
  });

  it('takes the new tables away again when their records cannot be kept', async () => {
    const ctx = testContext();
    const target = await services.staging.open(undefined, ctx);
    ncbi.file(MATRIX_PATH, holding(1));
    const setMany = () => Promise.reject(new Error('storage is down'));
    const failing = { ...laterCall(ctx), state: { ...ctx.state, setMany } } as Context;
    const refused = await clock.settle(outcome(load(target.canvasId, failing).work));
    expect(refused).toMatchObject({ message: 'storage is down' });
    expect(await canvas.names(target)).toEqual([]);
  });

  it('says that the call ran out of time, and frees the canvas for the next', async () => {
    const before = await staged();
    const slow = held(holding(10));
    ncbi.file(MATRIX_PATH, slow.reply);
    const late = laterCall(before.ctx);
    const refused = outcome(load(before.canvasId, late).work);
    await slow.asked;
    await clock.advance(50_000);
    expect(await refused).toMatchObject({ data: { reason: 'call_timed_out' } });
    expect(await values(before)).toEqual([1, 2]);
    ncbi.file(MATRIX_PATH, holding(5));
    await clock.settle(load(before.canvasId, laterCall(before.ctx)).work);
    expect(await values(before)).toEqual([5]);
  });
});

it('keeps the record of a table for as long as a canvas can live', async () => {
  const { canvasId, ctx } = await staged();
  const day = 24 * 60 * 60 * 1000;
  await clock.advance(7 * day - 1000);
  expect((await tableRecords(canvasId, [WIDE], laterCall(ctx))).size).toBe(1);
  await clock.advance(2000);
  expect((await tableRecords(canvasId, [WIDE], laterCall(ctx))).size).toBe(0);
});
