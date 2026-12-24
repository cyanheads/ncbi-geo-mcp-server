/**
 * @fileoverview Tests for `ncbigeo_dataframe_query`: one SELECT over tables other calls staged, what comes back of each kind of value, and every statement and canvas that is refused.
 * @module tests/tools/definitions/dataframe-query.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataframeQueryTool } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { setCanvas, withCanvas } from '@/services/canvas/canvas-accessor.js';
import { useCanvas } from '../../helpers/canvas.js';
import { laterCall, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { gz } from '../../helpers/fixtures.js';
import { ODD_TEXTS, textOf, toHtml } from '../../helpers/markdown.js';
import { useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';
import {
  attributeOf,
  MATRIX_PATH,
  matrixRefOf,
  matrixText,
  sampleOf,
  sheetOf,
} from '../../helpers/staged-data.js';
import { callTool, expectFailure, type ToolCallOptions } from '../../helpers/tool-calls.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();
const canvas = useCanvas();

type Input = Parameters<typeof callTool<typeof dataframeQueryTool>>[1];
const query = (input: Input, options?: ToolCallOptions) =>
  clock.settle(callTool(dataframeQueryTool, input, options));

const GSMS = ['GSM1', 'GSM2', 'GSM3'];

/** A canvas without tables, and the caller it belongs to. */
async function newCanvas(caller = testContext()) {
  const { canvasId } = await services.staging.open(undefined, caller);
  return { caller, canvas_id: canvasId };
}

/** GSE1 as `ncbigeo_get_expression` stages it: three samples, and the two rows of its matrix. */
async function stageStudy() {
  const { caller, canvas_id } = await newCanvas();
  const samples = [
    sampleOf('GSM1', { title: 'Liver, drug', attributes: { treatment: 'drug', age: '65' } }),
    sampleOf('GSM2', { title: 'Sjögren’s, naïve', attributes: { treatment: 'none', age: 'n/a' } }),
    sampleOf('GSM3', { title: 'Liver, vehicle', attributes: { treatment: 'none' } }),
  ];
  const sheet = sheetOf(samples, { attributes: [attributeOf('treatment'), attributeOf('age')] });
  const target = { canvasId: canvas_id, tables: [], replaced: [] };
  ncbi.file(MATRIX_PATH, gz(matrixText(GSMS, ['p1', 5.5, null, 0], ['p2', 1, 2, 4])));
  await services.staging.samples(sheet, undefined, target, caller);
  const annotation = new Map([
    ['p1', { featureId: 'p1', geneIds: ['7157'], symbols: ['TP53'], ensemblIds: [] }],
  ]);
  await clock.settle(
    services.staging.matrix(matrixRefOf(GSMS), { samples }, annotation, target, caller),
  );
  return { caller, canvas_id };
}

/** The answer of a query over GSE1. */
async function ask(sql: string, limit?: number) {
  const { canvas_id } = await stageStudy();
  return await query({ canvas_id, sql, ...(limit !== undefined && { limit }) });
}

/** The answer of a query that needs no table. */
async function select(sql: string, limit?: number) {
  const { canvas_id } = await newCanvas();
  return await query({ canvas_id, sql, ...(limit !== undefined && { limit }) });
}

/** Cells of the text's table as a client shows them, in rows. */
function shownRows(text: string, width: number): string[][] {
  const cells = textOf(toHtml([text])[0] ?? '', 'td');
  return Array.from({ length: cells.length / width }, (_, row) =>
    cells.slice(row * width, (row + 1) * width),
  );
}

describe('a result', () => {
  it('joins two staged tables', async () => {
    const { data, text, rows } = await ask(
      `SELECT s.ch1_treatment, COUNT(*) AS samples, AVG(v.value) AS mean
      FROM gse1_gpl570 v JOIN gse1_samples s USING (gsm)
      WHERE v.feature_id = 'p2' GROUP BY ALL ORDER BY mean`,
    );
    expect(data).toEqual({
      columns: ['ch1_treatment', 'samples', 'mean'],
      rows: [
        { ch1_treatment: 'drug', samples: '1', mean: 1 },
        { ch1_treatment: 'none', samples: '2', mean: 3 },
      ],
      rowCount: 2,
      truncated: false,
      dataNotice: expect.stringContaining('written by GEO submitters'),
    });
    expect(rows('none')).toEqual(['| none | 2 | 3 |']);
    expect(text).toContain('Rows: 2. Truncated: false.');
    expect(text.startsWith(data.dataNotice)).toBe(true);
  });

  it('tells no value from 0 and from text that reads like it', async () => {
    const { data, text } = await ask(
      "SELECT gsm, value, '' AS empty, 'null' AS word FROM gse1_gpl570 WHERE symbol = 'TP53' ORDER BY gsm",
    );
    expect(data.rows).toEqual([
      { gsm: 'GSM1', value: 5.5, empty: '', word: 'null' },
      { gsm: 'GSM2', value: null, empty: '', word: 'null' },
      { gsm: 'GSM3', value: 0, empty: '', word: 'null' },
    ]);
    expect(text).toContain('| GSM2 | _null_ |  | null |');
    expect(text).toContain('| GSM3 | 0 |  | null |');
  });

  it('keeps every digit of a large number', async () => {
    const { data, text } = await select(
      `SELECT 9007199254740993 AS big, 12345678901234567890123::HUGEINT AS huge, 1.10::DECIMAL(5, 2) AS dec,
      COUNT(*) AS n, 7::INTEGER AS small, {'id': 9007199254740993, 'ids': [9007199254740995]} AS nested`,
    );
    expect(data.rows).toEqual([
      {
        big: '9007199254740993',
        huge: '12345678901234567890123',
        dec: '1.10',
        n: '1',
        small: 7,
        nested: { id: '9007199254740993', ids: ['9007199254740995'] },
      },
    ]);
    expect(text).toContain('| 9007199254740993 | 12345678901234567890123 | 1.10 | 1 | 7 |');
  });

  it('gives dates, truth values, and numbers that JSON lacks', async () => {
    const { data } = await select(
      "SELECT DATE '2024-01-02' AS d, TIMESTAMP '2024-01-02 03:04:05' AS t, FALSE AS f, 'nan'::DOUBLE AS nan, 1 / 0 AS inf",
    );
    expect(data.rows).toEqual([
      { d: '2024-01-02', t: '2024-01-02 03:04:05', f: false, nan: 'NaN', inf: 'Infinity' },
    ]);
  });

  it('has columns whose names need quotes', async () => {
    const { data, text } = await ask(
      'SELECT "GSM1", feature_id AS "probe | ID", "GSM3" - "GSM1" AS "log2 [x](y)" FROM gse1_gpl570_wide ORDER BY feature_id',
    );
    expect(data.columns).toEqual(['GSM1', 'probe | ID', 'log2 [x](y)']);
    expect(data.rows[1]).toEqual({ GSM1: 1, 'probe | ID': 'p2', 'log2 [x](y)': 3 });
    expect(textOf(toHtml([text])[0] ?? '', 'th')).toEqual(data.columns);
  });

  it('tells columns of one name apart, and says which key holds which', async () => {
    const { data, rows } = await ask(
      "SELECT a.gsm, b.gsm, a.title AS gsm FROM gse1_samples a JOIN gse1_samples b ON a.gsm < b.gsm WHERE b.gsm = 'GSM2'",
    );
    expect(data.columns).toEqual(['gsm', 'gsm:1', 'gsm:2']);
    expect(data.rows).toEqual([{ gsm: 'GSM1', 'gsm:1': 'GSM2', 'gsm:2': 'Liver, drug' }]);
    expect(rows('GSM1')).toEqual(['| GSM1 | GSM2 | Liver, drug |']);
  });

  it('keeps columns named like the properties of an object', async () => {
    const { data } = await select('SELECT 1 AS "constructor", 2 AS "toString"');
    expect(data.rows).toEqual([{ constructor: 1, toString: 2 }]);
  });

  it('refuses a column named __proto__, whose values DuckDB’s client drops', async () => {
    const { failure } = await select('SELECT 1 AS "__proto__"');
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_sql' },
    });
    expect(failure?.data.recovery?.hint).toBe('Give the column another name with AS.');
  });

  it('without rows still names its columns, and says how to look for values', async () => {
    const { data, text } = await ask("SELECT gsm, title FROM gse1_samples WHERE title = 'liver'");
    expect(data).toMatchObject({ columns: ['gsm', 'title'], rows: [], rowCount: 0 });
    expect(data.truncated).toBe(false);
    expect(data.notice).toContain('Text is compared as written, case included');
    expect(text).toContain('Columns: gsm, title');
  });

  it('describes and summarizes a table', async () => {
    const { data } = await ask('DESCRIBE gse1_gpl570_wide');
    expect(data.rows.map(({ column_name }) => column_name)).toEqual([
      'feature_id',
      'gene_id',
      'symbol',
      ...GSMS,
    ]);
    const { canvas_id } = await stageStudy();
    const summary = await query({ canvas_id, sql: 'SUMMARIZE gse1_samples' });
    expect(summary.data.rows).toContainEqual(
      expect.objectContaining({ column_name: 'ch1_age', min: '65', null_percentage: '33.33' }),
    );
  });
});

describe('text that submitters wrote', () => {
  it('is returned as written, and read back from the text one row to a row', async () => {
    const { caller, canvas_id } = await newCanvas();
    const texts = [...ODD_TEXTS, '| a | b |', '[x](https://example.org) <img src=x>', '_null_'];
    const samples = texts.map((title, index) => sampleOf(`GSM${100 + index}`, { title }));
    const target = { canvasId: canvas_id, tables: [], replaced: [] };
    await services.staging.samples(sheetOf(samples), undefined, target, caller);
    const sql = 'SELECT gsm, title FROM gse1_samples ORDER BY gsm';
    const { data, text } = await query({ canvas_id, sql, limit: 1000 });
    expect(data.rows.map(({ title }) => title)).toEqual(texts);
    const expected = texts.map((title, index) => [`GSM${100 + index}`, title]);
    expect(shownRows(text, 2)).toEqual(expected);
  });
});

describe('limit', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const numbers = (count: number) => `SELECT range AS n FROM range(${count}) ORDER BY n`;

  it('is 100 when absent, and says how to read on', async () => {
    const all = await select(numbers(100));
    expect(all.data).toMatchObject({ rowCount: 100, truncated: false });
    expect(all.data).not.toHaveProperty('notice');
    const cut = await select(numbers(101));
    expect(cut.data).toMatchObject({ rowCount: 100, truncated: true });
    expect(cut.data.rows.at(-1)).toEqual({ n: '99' });
    expect(cut.data.notice).toBe(
      'More rows follow the 100 returned. To read on, repeat the query with ORDER BY, LIMIT 100, and OFFSET 100. Or raise limit, which goes up to 10000.',
    );
  });

  it('can be 1', async () => {
    const { data } = await select(numbers(2), 1);
    expect(data).toMatchObject({ rows: [{ n: '0' }], rowCount: 1, truncated: true });
  });

  it('over 10,000 is served at 10,000, and the notice says so', async () => {
    const { data } = await select(numbers(10_001), 20_000);
    expect(data).toMatchObject({ rowCount: 10_000, truncated: true });
    expect(data.notice).toContain('limit was 20000 and 10000 was used');
    expect(data.notice).toContain('LIMIT 10000, and OFFSET 10000');
    expect(data.notice).not.toContain('raise limit');
  });

  it('over 10,000 is refused when the deployment does not clamp', async () => {
    vi.stubEnv('NCBIGEO_CLAMP_LIMITS', 'false');
    vi.resetModules();
    const strict = await import('@/mcp-server/tools/definitions/dataframe-query.tool.js');
    const input = { canvas_id: 'AAAAAAAAAA', sql: 'SELECT 1', limit: 10_001 };
    const { failure } = await callTool(strict.dataframeQueryTool, input);
    expect(failure?.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure?.message).toContain('10000');
  });

  it.each([0, -1, 1.5])('of %d is refused', async (limit) => {
    const { failure } = await select('SELECT 1', limit);
    expect(failure?.code).toBe(JsonRpcErrorCode.InvalidParams);
  });

  it('walks a whole result when the notice is followed, each row once', async () => {
    const { canvas_id } = await newCanvas();
    const read: unknown[] = [];
    let page = ' LIMIT 10 OFFSET 0';
    for (let calls = 0; page && calls < 5; calls++) {
      const { data } = await query({ canvas_id, sql: numbers(25) + page });
      read.push(...data.rows.map(({ n }) => n));
      const next = /LIMIT (\d+), and OFFSET (\d+)/.exec(data.notice ?? '');
      page = next ? ` LIMIT ${next[1]} OFFSET ${next[2]}` : '';
    }
    expect(read).toEqual(Array.from({ length: 25 }, (_, n) => String(n)));
  });
});

describe('SQL as people paste it', () => {
  it.each([
    ['no-break spaces', 'SELECT\u00a0gsm\u00a0FROM\u00a0gse1_samples\u00a0ORDER\u00a0BY gsm'],
    ['a byte-order mark', '\ufeffSELECT gsm FROM gse1_samples ORDER BY gsm'],
    ['an invisible character', 'SELECT gsm\u200b FROM gse1_samples ORDER BY gsm'],
    ['a semicolon and blank lines', '\n\nSELECT gsm FROM gse1_samples ORDER BY gsm;\n\n'],
    ['names in capitals', 'select GSM from GSE1_SAMPLES order by GSM'],
    ['quoted names', 'SELECT "gsm" FROM "gse1_samples" ORDER BY "gsm"'],
  ])('is read with %s', async (_, sql) => {
    const { data } = await ask(sql);
    expect(data.rows.flatMap((row) => Object.values(row))).toEqual(GSMS);
  });

  it('finds accents and curly quotes as the submitter wrote them', async () => {
    const { data } = await ask("SELECT gsm FROM gse1_samples WHERE title LIKE 'Sjögren’s%'");
    expect(data.rows).toEqual([{ gsm: 'GSM2' }]);
    const other = await ask(
      `SELECT gsm FROM gse1_samples WHERE title LIKE '${'Sjögren'.normalize('NFD')}%'`,
    );
    expect(other.data.notice).toContain('Text is compared as written');
  });

  it.each([
    [
      'curly quotes around a value',
      'SELECT gsm FROM gse1_samples WHERE title = ‘Liver’',
      '‘Liver’',
    ],
    ['curly quotes around a name', 'SELECT “gsm” FROM gse1_samples', '“gsm”'],
    ['an en dash for a minus', 'SELECT value – 1 FROM gse1_gpl570', 'value – 1'],
    ['a full-width comma', 'SELECT gsm，title FROM gse1_samples', 'gsm，title'],
  ])('is refused for %s, with the place in the message', async (_, sql, place) => {
    const { failure, text } = await ask(sql);
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_sql' },
    });
    expect(failure?.message).toContain(place);
    expect(text).toContain('Recovery: ');
  });
});

describe('a statement that is refused', () => {
  const { ValidationError, NotFound } = JsonRpcErrorCode;

  it.each<[string, string, JsonRpcErrorCode, string]>([
    ['SELECT * FROM nope', 'missing_table', NotFound, 'dataframe-describe'],
    ['SELECT nope FROM gse1_samples', 'invalid_sql', ValidationError, 'dataframe-describe'],
    ['SELECT nope(1)', 'invalid_sql', ValidationError, 'Correct the function'],
    ['SELECT gsm FROM gse1_samples WHERE', 'invalid_sql', ValidationError, 'Fix the SQL syntax'],
    [
      'SELECT CAST(ch1_age AS DOUBLE) FROM gse1_samples',
      'sql_execution_error',
      ValidationError,
      'TRY_CAST',
    ],
    ['DROP TABLE gse1_samples', 'non_select_statement', ValidationError, 'single SELECT'],
    [
      "INSERT INTO gse1_samples (gsm) VALUES ('x')",
      'non_select_statement',
      ValidationError,
      'single SELECT',
    ],
    [
      'UPDATE gse1_samples SET gsm = NULL',
      'non_select_statement',
      ValidationError,
      'single SELECT',
    ],
    ['CREATE TABLE x AS SELECT 1', 'non_select_statement', ValidationError, 'single SELECT'],
    ["COPY gse1_samples TO '/tmp/x.csv'", 'non_select_statement', ValidationError, 'single SELECT'],
    ["ATTACH 'x.db'", 'non_select_statement', ValidationError, 'single SELECT'],
    ['SET memory_limit = 1', 'non_select_statement', ValidationError, 'single SELECT'],
    ['PRAGMA database_size', 'non_select_statement', ValidationError, 'single SELECT'],
    ['EXPLAIN SELECT 1', 'non_select_statement', ValidationError, 'single SELECT'],
    [
      'PIVOT gse1_gpl570 ON gsm USING first(value)',
      'non_select_statement',
      ValidationError,
      'lists its values',
    ],
    ['', 'non_select_statement', ValidationError, 'single SELECT'],
    ['SELECT 1; SELECT 2', 'multi_statement', ValidationError, 'exactly one SELECT'],
    ['SELECT 1; DROP TABLE gse1_samples', 'multi_statement', ValidationError, 'exactly one SELECT'],
    ["SELECT * FROM read_text('/etc/hosts')", 'denied_function', ValidationError, 'staged tables'],
    [
      "WITH f AS (FROM read_csv('x.csv')) SELECT * FROM f",
      'denied_function',
      ValidationError,
      'staged tables',
    ],
    ["SELECT * FROM glob('*')", 'denied_function', ValidationError, 'staged tables'],
    ["SELECT current_setting('memory_limit')", 'denied_function', ValidationError, 'staged tables'],
    [
      "SELECT * FROM query_table('gse1_samples')",
      'denied_function',
      ValidationError,
      'staged tables',
    ],
    // SQL in a string is read as SQL, and meets the same rules.
    [
      "SELECT * FROM query('SELECT * FROM read_text(''/etc/hosts'')')",
      'denied_function',
      ValidationError,
      'staged tables',
    ],
    ["SELECT * FROM '/etc/hosts'", 'sql_read_only', ValidationError, 'staged tables'],
    [
      "SELECT 1 WHERE EXISTS (FROM 'https://example.org/x.parquet')",
      'sql_read_only',
      ValidationError,
      'staged tables',
    ],
    [
      'SELECT * FROM duckdb_settings()',
      'plan_operator_not_allowed',
      ValidationError,
      'read-only SELECT',
    ],
    [
      "SELECT string_agg(repeat('x', 1000), '') FROM range(1000000)",
      'out_of_memory',
      JsonRpcErrorCode.DatabaseError,
      'approx_quantile needs far less memory',
    ],
  ])('%j', async (sql, reason, code, hint) => {
    const { canvas_id } = await stageStudy();
    const { failure, text } = await query({ canvas_id, sql });
    expect(failure).toMatchObject({ code, data: { reason } });
    const recovery = failure?.data.recovery?.hint ?? '';
    expect(recovery).toContain(hint);
    expect(text).toContain(`(reason ${reason}`);
    expect(text).toContain('Recovery: ');
    // A refused statement has changed nothing.
    expect(await canvas.names({ canvasId: canvas_id })).toEqual([
      'gse1_gpl570',
      'gse1_gpl570_wide',
      'gse1_samples',
    ]);
  });

  it('declares every reason it can fail with', () => {
    expect(dataframeQueryTool.errors?.map(({ reason }) => reason)).toEqual([
      'canvas_unavailable',
      'canvas_not_found',
      'missing_table',
      'invalid_sql',
      'sql_execution_error',
      'non_select_statement',
      'multi_statement',
      'denied_function',
      'denied_function_in_plan',
      'sql_read_only',
      'plan_operator_not_allowed',
      'out_of_memory',
      'call_timed_out',
    ]);
  });
});

describe('a canvas that cannot answer', () => {
  const NEW_CANVAS = 'Repeat the call that staged the data without canvas_id to get a new canvas.';
  const DAY_MS = 24 * 60 * 60 * 1000;

  it('is unknown, expired, or another caller’s', async () => {
    const { NotFound } = JsonRpcErrorCode;
    const sql = 'SELECT 1';
    const unknown = await query({ canvas_id: 'AAAAAAAAAA', sql });
    expectFailure(unknown, NotFound, 'canvas_not_found', NEW_CANVAS);

    const other = await newCanvas(testContext({ tenantId: 'someone-else' }));
    const foreign = await query({ canvas_id: other.canvas_id, sql });
    expectFailure(foreign, NotFound, 'canvas_not_found', NEW_CANVAS);
    expect(foreign.failure?.message).toBe(unknown.failure?.message);

    const { canvas_id } = await newCanvas();
    await clock.advance(DAY_MS - 1);
    expect((await query({ canvas_id, sql })).data.rowCount).toBe(1);
    await clock.advance(DAY_MS + 1);
    expectFailure(await query({ canvas_id, sql }), NotFound, 'canvas_not_found', NEW_CANVAS);
  });

  it('has lost the table, or the one under a view', async () => {
    const { caller, canvas_id } = await stageStudy();
    await withCanvas(canvas_id, caller, (open) => open.drop('gse1_gpl570_wide'));
    for (const table of ['gse1_gpl570_wide', 'gse1_gpl570']) {
      const { failure } = await query({ canvas_id, sql: `SELECT * FROM ${table}` });
      expect(failure).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'missing_table' },
      });
      expect(failure?.message).toContain('"gse1_gpl570_wide" does not exist');
    }
    const { data } = await query({ canvas_id, sql: 'SELECT COUNT(*) AS n FROM gse1_samples' });
    expect(data.rows).toEqual([{ n: '3' }]);
  });

  it('is there on no deployment without SQL tables', async () => {
    setCanvas(undefined);
    expectFailure(
      await query({ canvas_id: 'AAAAAAAAAA', sql: 'SELECT 1' }),
      JsonRpcErrorCode.ServiceUnavailable,
      'canvas_unavailable',
      'Page the results of ncbigeo_get_samples, ncbigeo_get_expression, or ncbigeo_read_file',
    );
  });
});

describe('a query that would take hours', () => {
  const SLOW = 'SELECT SUM(a.range * b.range) FROM range(100000000) a, range(1000000) b';

  it('ends at the limit of one call, and leaves the canvas usable', async () => {
    const { caller, canvas_id } = await newCanvas();
    const call = callTool(dataframeQueryTool, { canvas_id, sql: SLOW });
    await clock.advance(49_000);
    const early = await Promise.race([call, clock.tick().then(() => 'still running')]);
    expect(early).toBe('still running');
    await clock.advance(1000);
    const hint = 'Filter or aggregate each table before joining it, or query fewer genes';
    expectFailure(await call, JsonRpcErrorCode.Timeout, 'call_timed_out', hint);
    const next = { caller: laterCall(caller) };
    expect((await query({ canvas_id, sql: 'SELECT 1 AS n' }, next)).data.rows).toEqual([{ n: 1 }]);
  });

  it('stops when the caller cancels', async () => {
    const { canvas_id } = await newCanvas();
    const caller = new AbortController();
    const input = { canvas_id, sql: SLOW };
    const call = callTool(dataframeQueryTool, input, { signal: caller.signal });
    await clock.tick();
    caller.abort();
    const { failure } = await call;
    expect(failure?.code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});
