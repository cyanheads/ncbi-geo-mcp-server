/**
 * @fileoverview Tests for the record of where a staged table came from.
 * @module tests/services/canvas/table-metadata.test
 */

import { expect, it } from 'vitest';
import {
  deleteTableRecords,
  saveTableRecords,
  type TableRecord,
  tableRecords,
} from '@/services/canvas/table-metadata.js';
import { laterCall, testContext } from '../../helpers/context.js';

const CANVAS = 'abcdefghij';
const record = (identity: string): TableRecord => ({
  identity,
  kind: 'table',
  size: { columnCount: 1, otherChars: 0, rowCount: 1, texts: [] },
});

it('gives the records of the tables asked for, and leaves out a table that has none', async () => {
  const ctx = testContext();
  const labels: [string, string][] = [['ch1_proto', '__proto__']];
  const full: TableRecord = { ...record('a'), study: 'GSE1', valueType: 'tpm', labels };
  await saveTableRecords(
    CANVAS,
    new Map([
      ['gse1_tpm', full],
      ['gse1_samples', record('b')],
    ]),
    ctx,
  );
  const found = await tableRecords(CANVAS, ['gse1_samples', 'nothing', 'gse1_tpm'], laterCall(ctx));
  expect([...found]).toEqual([
    ['gse1_samples', record('b')],
    ['gse1_tpm', full],
  ]);
  expect(await tableRecords(CANVAS, [], ctx)).toEqual(new Map());
});

it('keeps canvases apart, and replaces and forgets records by name', async () => {
  const ctx = testContext();
  await saveTableRecords(
    CANVAS,
    new Map([
      ['t', record('old')],
      ['u', record('u')],
    ]),
    ctx,
  );
  await saveTableRecords(CANVAS, new Map([['t', record('new')]]), ctx);
  expect(await tableRecords('klmnopqrst', ['t'], ctx)).toEqual(new Map());
  expect((await tableRecords(CANVAS, ['t'], ctx)).get('t')?.identity).toBe('new');
  await deleteTableRecords(CANVAS, ['t', 'nothing'], ctx);
  expect([...(await tableRecords(CANVAS, ['t', 'u'], ctx)).keys()]).toEqual(['u']);
});
