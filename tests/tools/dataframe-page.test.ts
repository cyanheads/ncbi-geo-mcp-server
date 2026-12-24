/**
 * @fileoverview Tests for telling a result that a `LIMIT` in the SQL cut from a complete one, on DuckDB.
 * @module tests/tools/dataframe-page.test
 */

import { describe, expect, it } from 'vitest';
import { dataframeQueryTool } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { useCanvas } from '../helpers/canvas.js';
import { testContext } from '../helpers/context.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';
import { callTool } from '../helpers/tool-calls.js';

const clock = useFakeClock();
useNcbi();
const services = useServices();
useCanvas();

/** The first column of a query over the numbers 0 to 4 as `n`, and where the notice says the next rows start. */
async function read(sql: string, limit = 100) {
  const { canvasId } = await services.staging.open(undefined, testContext());
  const input = { canvas_id: canvasId, sql: sql.replace('five', 'range(5) t(n)'), limit };
  const { data } = await clock.settle(callTool(dataframeQueryTool, input));
  const next = /LIMIT (\d+), and OFFSET (\d+)/.exec(data.notice ?? '');
  return {
    rows: data.rows.map((row) => String(Object.values(row)[0])).join(' '),
    truncated: data.truncated,
    next: next && `LIMIT ${next[1]} OFFSET ${next[2]}`,
  };
}

describe('a LIMIT that ends the SQL', () => {
  it.each([
    ['SELECT n FROM five ORDER BY n LIMIT 2', '0 1', 'LIMIT 2 OFFSET 2'],
    ['SELECT n FROM five ORDER BY n limit 2 ; ', '0 1', 'LIMIT 2 OFFSET 2'],
    ['SELECT n FROM five ORDER BY n\nLIMIT 2\nOFFSET 1', '1 2', 'LIMIT 2 OFFSET 3'],
    ['SELECT n FROM five ORDER BY n OFFSET 1 LIMIT 2', '1 2', 'LIMIT 2 OFFSET 3'],
    ['SELECT n FROM five ORDER BY n -- the first\nLIMIT 2', '0 1', 'LIMIT 2 OFFSET 2'],
    [
      'WITH a AS (SELECT n FROM five) SELECT n FROM a ORDER BY n LIMIT 4',
      '0 1 2 3',
      'LIMIT 4 OFFSET 4',
    ],
    ['FROM five SELECT n ORDER BY n LIMIT 1', '0', 'LIMIT 1 OFFSET 1'],
    ['-- the first two\nSELECT n FROM five ORDER BY n LIMIT 2', '0 1', 'LIMIT 2 OFFSET 2'],
    ['/* the first\ntwo */ SELECT n FROM five ORDER BY n LIMIT 2', '0 1', 'LIMIT 2 OFFSET 2'],
    ['SELECT n FROM five ORDER BY n LIMIT 2 -- the first two', '0 1', 'LIMIT 2 OFFSET 2'],
    ['SELECT n FROM five ORDER BY n LIMIT 2; -- the first two', '0 1', 'LIMIT 2 OFFSET 2'],
    ['SELECT n FROM five ORDER BY n LIMIT /* two */ 2', '0 1', 'LIMIT 2 OFFSET 2'],
    ['SELECT n FROM five ORDER BY n LIMIT\n2', '0 1', 'LIMIT 2 OFFSET 2'],
    ['SELECT n FROM five ORDER BY n LIMIT 0_2', '0 1', 'LIMIT 2 OFFSET 2'],
    ['(SELECT n FROM five) ORDER BY n LIMIT 2', '0 1', 'LIMIT 2 OFFSET 2'],
    ['(SELECT n FROM five ORDER BY n LIMIT 2)', '0 1', 'LIMIT 2 OFFSET 2'],
    ['((SELECT n FROM five ORDER BY n LIMIT 2 OFFSET 1));', '1 2', 'LIMIT 2 OFFSET 3'],
    ["SELECT n FROM five WHERE '--' <> '' ORDER BY n LIMIT 2", '0 1', 'LIMIT 2 OFFSET 2'],
    ["SELECT n FROM five WHERE E'it\\'s -- ' <> '' ORDER BY n LIMIT 2", '0 1', 'LIMIT 2 OFFSET 2'],
    [
      "SELECT n FROM five WHERE 'it''s (' <> $a$ -- $a$ ORDER BY n LIMIT 2",
      '0 1',
      'LIMIT 2 OFFSET 2',
    ],
    ['SELECT n AS "a -- b" FROM five ORDER BY n LIMIT 2', '0 1', 'LIMIT 2 OFFSET 2'],
  ])('cuts the result of %j', async (sql, rows, next) => {
    expect(await read(sql)).toEqual({ rows, truncated: true, next });
  });

  it.each([
    ['as many rows as there are', 'SELECT n FROM five ORDER BY n LIMIT 5', '0 1 2 3 4'],
    ['the last rows', 'SELECT n FROM five ORDER BY n LIMIT 2 OFFSET 3', '3 4'],
    ['no rows', 'SELECT n FROM five LIMIT 0', ''],
    ['rows past the end', 'SELECT n FROM five LIMIT 2 OFFSET 9', ''],
  ])('leaves a result whole when it asks for %s', async (_, sql, rows) => {
    expect(await read(sql)).toEqual({ rows, truncated: false, next: null });
  });

  it('gives way to a smaller limit, and the next page starts after what was returned', async () => {
    const sql = 'SELECT n FROM five ORDER BY n LIMIT 4 OFFSET 1';
    expect(await read(sql, 2)).toEqual({ rows: '1 2', truncated: true, next: 'LIMIT 2 OFFSET 3' });
  });

  it('counts an OFFSET without a LIMIT', async () => {
    const sql = 'SELECT n FROM five ORDER BY n OFFSET 1';
    expect(await read(sql, 2)).toEqual({ rows: '1 2', truncated: true, next: 'LIMIT 2 OFFSET 3' });
  });
});

describe('what only looks like a LIMIT of the result', () => {
  it.each([
    ['inside a text', "SELECT 'a limit 1' FROM five", 'a limit 1 '.repeat(5).trim()],
    ['on a line of a text', "SELECT n FROM five WHERE 'x\nLIMIT 1' <> '' ORDER BY n", '0 1 2 3 4'],
    ['in a comment', 'SELECT n FROM five ORDER BY n -- LIMIT 1', '0 1 2 3 4'],
    ['of a subquery', 'SELECT n FROM (SELECT n FROM five ORDER BY n LIMIT 2)', '0 1'],
    ['of what is summarized', 'SUMMARIZE SELECT n FROM five LIMIT 2', 'n'],
    ['in a long comment', 'SELECT n FROM five ORDER BY n /* LIMIT 1 */', '0 1 2 3 4'],
    [
      'of one part of a union',
      '(SELECT n FROM five ORDER BY n LIMIT 1) UNION ALL (SELECT 7 LIMIT 1)',
      '0 7',
    ],
  ])('changes nothing: %s', async (_, sql, rows) => {
    expect(await read(sql)).toEqual({ rows, truncated: false, next: null });
  });
});
