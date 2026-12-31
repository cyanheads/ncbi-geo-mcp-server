/**
 * @fileoverview Tests for the next step in the errors of the SQL tools: the canvas's own, unless that names something this server lacks.
 * @module tests/tools/dataframe-errors.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { dataframeError } from '@/mcp-server/tools/dataframe-errors.js';
import { withCanvas } from '@/services/canvas/canvas-accessor.js';
import { useCanvas } from '../helpers/canvas.js';
import { outcome, testContext } from '../helpers/context.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';

const clock = useFakeClock();
useNcbi();
const services = useServices();
useCanvas();

/** The canvas's error for a query, and what a tool throws for it. */
async function failure(sql: string) {
  const ctx = testContext();
  const { canvasId } = await services.staging.open(undefined, ctx);
  const query = withCanvas(canvasId, ctx, (canvas, signal) => canvas.query(sql, { signal }));
  const original = (await clock.settle(outcome(query))) as McpError;
  return { original, thrown: dataframeError(original) as McpError };
}

const hintOf = ({ data }: McpError) => (data?.recovery as { hint?: string } | undefined)?.hint;

describe('dataframeError', () => {
  it.each([
    ['SHOW TABLES', 'ncbigeo_dataframe_describe'],
    ['SELECT * FROM information_schema.columns', 'ncbigeo_dataframe_describe'],
    ['SELECT * FROM duckdb_views()', 'ncbigeo_dataframe_describe'],
    ['SELECT * FROM range(1, 5, 0)', 'such as a zero step'],
    [
      "SELECT * FROM generate_series(DATE '2020-01-01', DATE 'infinity', INTERVAL 1 DAY)",
      'an infinite bound',
    ],
  ])('gives a next step of this server for %j', async (sql, step) => {
    const { original, thrown } = await failure(sql);
    expect(original).toBeInstanceOf(McpError);
    expect(hintOf(thrown)).toContain(step);
    expect(hintOf(original)).not.toBe(hintOf(thrown));
    expect(thrown).toMatchObject({
      code: original.code,
      message: original.message,
      cause: original,
    });
    expect(thrown.data?.reason).toBe(original.data?.reason);
  });

  it('maps the canvas memory failure to the declared reason', async () => {
    const sql = "SELECT array_agg(repeat('x', 1000) || range) FROM range(3000000)";
    const { original, thrown } = await failure(sql);
    expect(original.data?.reason).toBe('query_out_of_memory');
    expect(thrown).toMatchObject({
      code: JsonRpcErrorCode.DatabaseError,
      message: original.message,
      data: { reason: 'out_of_memory' },
      cause: original,
    });
    expect(hintOf(thrown)).toBe(
      'Filter the rows, select only the columns you need, and aggregate a table before joining it. For a median or another quantile, approx_quantile needs far less memory.',
    );
  });

  it.each([
    'SELECT * FROM duckdb_settings()',
    "SELECT CAST('x' AS INTEGER)",
    'SELECT * FROM nope',
    'SELECT nope',
  ])('leaves the error of %j as it is', async (sql) => {
    const { original, thrown } = await failure(sql);
    expect(original).toBeInstanceOf(McpError);
    expect(thrown).toBe(original);
  });

  it('leaves alone what is not an error of the server', () => {
    const other = new McpError(JsonRpcErrorCode.DatabaseError, 'Out of Memory Error');
    expect(dataframeError(other)).toBe(other);
    const cancelled = new DOMException('The caller left.', 'AbortError');
    expect(dataframeError(cancelled)).toBe(cancelled);
    const declared = new McpError(JsonRpcErrorCode.NotFound, 'x', { reason: 'canvas_not_found' });
    expect(dataframeError(declared)).toBe(declared);
  });
});
