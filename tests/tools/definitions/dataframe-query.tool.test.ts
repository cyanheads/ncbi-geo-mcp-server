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

  it('reserves suffixes the SELECT already uses, even when it returns no rows', async () => {
    const sql = 'SELECT 1 AS x, 2 AS x, 3 AS "x:1", 4 AS x, 5 AS "x:1"';
    const { data, text } = await select(sql);
    const keys = ['x', 'x:2', 'x:1', 'x:3', 'x:1:1'];
    expect(data.columns).toEqual(keys);
    expect(data.rows).toEqual([{ x: 1, 'x:2': 2, 'x:1': 3, 'x:3': 4, 'x:1:1': 5 }]);
    expect(text).toContain('| 1 | 2 | 3 | 4 | 5 |');
    expect((await select(`${sql} WHERE false`)).data.columns).toEqual(keys);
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
    expect(data.notice).not.toContain('TRY_CAST');
    expect(text).toContain('Columns: gsm, title');
  });

  it('without rows after a TRY_CAST says that it may have made NULLs, and how to avoid them', async () => {
    const years = "(SELECT ch1_age || ' years' AS age FROM gse1_samples WHERE ch1_age = '65')";
    const none = await ask(`SELECT age FROM ${years} WHERE TRY_CAST(age AS DOUBLE) > 60`);
    expect(none.data.rows).toEqual([]);
    expect(none.data.notice).toContain('TRY_CAST gives NULL for a value with other text in it');
    const found = await ask(
      `SELECT age FROM ${years} WHERE TRY_CAST(regexp_extract(age, '[0-9.]+') AS DOUBLE) > 60`,
    );
    expect(found.data.rows).toEqual([{ age: '65 years' }]);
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
    ['SELECT * FROM nope', 'missing_table', NotFound, 'ncbigeo_dataframe_describe'],
    ['SELECT nope FROM gse1_samples', 'invalid_sql', ValidationError, 'ncbigeo_dataframe_describe'],
    ['SELECT nope(1)', 'invalid_sql', ValidationError, 'Correct the function'],
    ['SELECT gsm FROM gse1_samples WHERE', 'invalid_sql', ValidationError, 'Fix the SQL syntax'],
    [
      'SELECT CAST(ch1_age AS DOUBLE) FROM gse1_samples',
      'sql_execution_error',
      ValidationError,
      'TRY_CAST',
    ],
    [
      'DROP TABLE gse1_samples',
      'non_select_statement',
      ValidationError,
      'Send exactly one SELECT statement',
    ],
    [
      "INSERT INTO gse1_samples (gsm) VALUES ('x')",
      'non_select_statement',
      ValidationError,
      'Send exactly one SELECT statement',
    ],
    [
      'UPDATE gse1_samples SET gsm = NULL',
      'non_select_statement',
      ValidationError,
      'Send exactly one SELECT statement',
    ],
    [
      'CREATE TABLE x AS SELECT 1',
      'non_select_statement',
      ValidationError,
      'Send exactly one SELECT statement',
    ],
    [
      "COPY gse1_samples TO '/tmp/x.csv'",
      'non_select_statement',
      ValidationError,
      'Send exactly one SELECT statement',
    ],
    ["ATTACH 'x.db'", 'non_select_statement', ValidationError, 'Send exactly one SELECT statement'],
    [
      'SET memory_limit = 1',
      'non_select_statement',
      ValidationError,
      'Send exactly one SELECT statement',
    ],
    [
      'PRAGMA database_size',
      'non_select_statement',
      ValidationError,
      'Send exactly one SELECT statement',
    ],
    [
      'EXPLAIN SELECT 1',
      'non_select_statement',
      ValidationError,
      'Send exactly one SELECT statement',
    ],
    [
      'PIVOT gse1_gpl570 ON gsm USING first(value)',
      'non_select_statement',
      ValidationError,
      'lists its values',
    ],
    ['', 'non_select_statement', ValidationError, 'Send exactly one SELECT statement'],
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
      'ordinary SELECT features',
    ],
    ["SELECT 'a\0b'", 'invalid_sql', ValidationError, 'Fix the SQL the message names'],
    [
      'SELECT 1; SELECT repeat(gsm, length(gsm)) FROM gse1_samples',
      'denied_function',
      ValidationError,
      'a constant number of times',
    ],
    [
      'SELECT array_agg(range) FROM range(100000000)',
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
      'result_too_large',
      'out_of_memory',
      'rate_limited',
      'call_timed_out',
    ]);
  });

  it('is refused by the schema over 50,000 characters', async () => {
    const { canvas_id } = await newCanvas();
    const sql = (length: number) => `SELECT 1 AS n --${'x'.repeat(length - 16)}`;
    expect((await query({ canvas_id, sql: sql(50_000) })).data.rows).toEqual([{ n: 1 }]);
    const { success, error } = dataframeQueryTool.input.safeParse({ canvas_id, sql: sql(50_001) });
    expect(success).toBe(false);
    expect(error?.issues[0]?.message).toContain('Join a staged table');
  });
});

describe('a function whose result is not in proportion to the data', () => {
  /** What the message offers in its place. */
  const REFUSED: [string, string][] = [
    ["SELECT repeat('x', 1001) AS t", 'a constant number of times'],
    ['SELECT "REPEAT"(\'x\', 1000000000)', 'a constant number of times'],
    ["SELECT ('x').repeat(value::INT) FROM gse1_gpl570", 'a constant number of times'],
    ["SELECT main.repeat('x', 1e9)", 'a constant number of times'],
    [
      "WITH a AS (SELECT 1 AS n WHERE rpad('x', 1001, ' ') = 'x') SELECT * FROM a",
      "lpad(x, 2, '0')",
    ],
    ["SELECT list_transform([1, 2], lambda x: lpad('a', x, ' '))", "lpad(x, 2, '0')"],
    ["SELECT printf('%10000d', 1)", "printf('%.2f', x)"],
    ["SELECT printf('%*d', 100000, 1)", "printf('%.2f', x)"],
    ["SELECT format('{:{}}', 1, 100000)", "format('{:.2f}', x)"],
    ['SELECT format(title, 1) FROM gse1_samples', "format('{:.2f}', x)"],
    ['SELECT unnest(range(10001))', 'unnest(range(0, 90, 10))'],
    ['SELECT generate_series(1, 2, 0)', 'FROM range(1, 10) AS series(n)'],
    ['SELECT range(length(title)) FROM gse1_samples', 'FROM range(1, 10) AS series(n)'],
    ['SELECT * FROM histogram_values(gse1_gpl570, value)', 'histogram works in the SELECT list'],
    ["SELECT list_aggregate([1, 2], 'approx_top_k', 5)", "list_aggregate(x, 'stddev_samp')"],
    ['SELECT list_aggregate([1, 2], title) FROM gse1_samples', 'as a constant'],
    ['SELECT list_reduce([1, 2], lambda x, y: x + y)', 'list_sum'],
    ['SELECT approx_top_k(gsm, 3) FROM gse1_samples', 'GROUP BY'],
    ["SELECT * FROM query('SELECT 1')", ''],
  ];

  it.each(REFUSED)('is refused: %j', async (sql, instead) => {
    const { canvas_id } = await stageStudy();
    const { failure, text } = await query({ canvas_id, sql });
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'denied_function' },
    });
    expect(failure?.message).toContain('is not available');
    expect(failure?.data.recovery?.hint).toContain(instead);
    expect(text).toContain('Recovery: ');
  });

  it.each<[string, unknown[]]>([
    ['SELECT n FROM range(1, 4) AS series(n)', [{ n: '1' }, { n: '2' }, { n: '3' }]],
    ['SELECT n FROM generate_series(1, 2) AS series(n)', [{ n: '1' }, { n: '2' }]],
    [
      "SELECT histogram(gsm) AS h FROM gse1_samples WHERE gsm = 'GSM1'",
      [{ h: [{ key: 'GSM1', value: '1' }] }],
    ],
    [
      "SELECT printf('%.2f', 1.005e2) AS a, format('{}: {:.1f}', 'TP53', 2.25::DOUBLE) AS b, lpad('7', 2, '0') AS c, repeat('#', 3) AS d",
      [{ a: '100.50', b: 'TP53: 2.2', c: '07', d: '###' }],
    ],
    ['SELECT unnest(range(-10, 20, 10)) AS bin', [{ bin: '-10' }, { bin: '0' }, { bin: '10' }]],
    ['SELECT generate_series(1, 3) AS days', [{ days: ['1', '2', '3'] }]],
    ["SELECT list_aggregate([1, 3], 'avg') AS mean", [{ mean: 2 }]],
    ['SELECT list_sum([1, 2]) AS n, list_median([1, 2, 9]) AS m', [{ n: '3', m: 2 }]],
    [
      "SELECT right(concat('00', 7), 2) AS pad, concat(round(12.345, 1), '%') AS share",
      [{ pad: '07', share: '12.3%' }],
    ],
    // The names alone mean nothing.
    [
      "SELECT 'repeat(1)' AS repeat, 1 AS lpad -- repeat('x', 9)",
      [{ repeat: 'repeat(1)', lpad: 1 }],
    ],
    ['SELECT query.range FROM range(1) AS query', [{ range: '0' }]],
  ])('leaves alone %j', async (sql, rows) => {
    const { canvas_id } = await stageStudy();
    expect((await query({ canvas_id, sql })).data.rows).toEqual(rows);
  });

  it('counts the ways to group, up to 64', async () => {
    const { canvas_id } = await newCanvas();
    const cube = (columns: number) => {
      const names = Array.from({ length: columns }, (_, index) => `c${index}`);
      const ones = names.map((name) => `1 AS ${name}`);
      return `SELECT ${names}, COUNT(*) AS n FROM (SELECT ${ones}) GROUP BY CUBE (${names})`;
    };
    expect((await query({ canvas_id, sql: cube(6) })).data.rowCount).toBe(64);
    const { failure } = await query({ canvas_id, sql: cube(7) });
    expect(failure).toMatchObject({
      message: 'The SQL groups in 128 ways, and one query can group in 64.',
      data: { reason: 'invalid_sql', recovery: { hint: expect.stringContaining('GROUPING SETS') } },
    });
  });
});

describe('a result too large for one reply', () => {
  const HINT = 'Name the columns you need, lower limit, or aggregate in SQL.';
  const { ValidationError } = JsonRpcErrorCode;

  it('is refused for its rows, with their size, and read with a lower limit', async () => {
    const { canvas_id } = await newCanvas();
    // 100,000 characters a row.
    const text = "(SELECT string_agg(md5(m::VARCHAR), '') FROM range(3125) AS s(m))";
    const sql = `SELECT n, ${text} AS t FROM range(200) AS r(n) ORDER BY n`;
    const refused = await query({ canvas_id, sql });
    expectFailure(refused, ValidationError, 'result_too_large', HINT);
    expect(refused.failure?.message).toBe(
      'These 100 rows hold 10 MB, and one call returns at most 8 MB.',
    );
    const { data } = await query({ canvas_id, sql, limit: 70 });
    expect(data).toMatchObject({ rowCount: 70, truncated: true });
    expect(data.rows.at(-1)).toMatchObject({ n: '69' });
  });

  it('is refused for one row', async () => {
    const { canvas_id } = await newCanvas();
    const sql = "SELECT string_agg(md5(n::VARCHAR), '') AS t FROM range(1000000) AS r(n)";
    const refused = await query({ canvas_id, sql });
    expectFailure(refused, ValidationError, 'result_too_large', HINT);
    expect(refused.failure?.message).toBe(
      'This row holds 32 MB, and one call returns at most 8 MB.',
    );
  });

  it('counts the names of the columns, which each row repeats', async () => {
    const { canvas_id } = await newCanvas();
    const name = 'n'.repeat(5000);
    const sql = `SELECT 1 AS ${name} FROM range(2000)`;
    expect((await query({ canvas_id, sql, limit: 1500 })).data.rowCount).toBe(1500);
    expectFailure(
      await query({ canvas_id, sql, limit: 2000 }),
      ValidationError,
      'result_too_large',
      HINT,
    );
  });

  it('is refused over 2,000 columns', async () => {
    const { canvas_id } = await newCanvas();
    const wide = (columns: number) =>
      `SELECT ${Array.from({ length: columns }, (_, index) => `${index} AS a${index}`)}`;
    const { data } = await query({ canvas_id, sql: wide(2000) });
    expect(data.columns).toHaveLength(2000);
    expect(data.rows[0]).toMatchObject({ a0: 0, a1999: 1999 });
    const refused = await query({ canvas_id, sql: wide(2001) });
    expectFailure(refused, ValidationError, 'result_too_large', HINT);
    expect(refused.failure?.message).toBe(
      'This SELECT returns more than 2,000 columns, the most one call returns.',
    );
  });
});

describe('an error in the SQL', () => {
  it('quotes the caller’s line, or none', async () => {
    const { canvas_id } = await stageStudy();
    const unknown = await query({ canvas_id, sql: 'SELECT nope\nFROM gse1_samples' });
    expect(unknown.failure?.message).toContain('Referenced column "nope"');
    expect(unknown.failure?.message).not.toContain('LINE 1:');
    expect(unknown.failure?.data.binderMessage).toContain('LINE 1: SELECT nope');
    const failed = await query({ canvas_id, sql: "SELECT 'x'::DOUBLE FROM gse1_samples" });
    expect(failed.failure).toMatchObject({ data: { reason: 'sql_execution_error' } });
    for (const { failure } of [unknown, failed]) {
      expect(JSON.stringify(failure)).not.toMatch(/cells|DESCRIBE|json_serialize/);
    }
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

/** Still running when each test below ends it. */
const UNFINISHED = 'SELECT SUM(a.range * b.range) FROM range(100000000) a, range(1000000) b';

describe('queries at the same time', () => {
  it('run two at once, and a third fails after 20 seconds in line', async () => {
    const { canvas_id } = await newCanvas();
    const callers = [new AbortController(), new AbortController()];
    const running = callers.map(({ signal }) =>
      callTool(dataframeQueryTool, { canvas_id, sql: UNFINISHED }, { signal }),
    );
    await clock.tick();
    const third = callTool(dataframeQueryTool, { canvas_id, sql: 'SELECT 1 AS n' });
    await clock.advance(20_000);
    expectFailure(
      await third,
      JsonRpcErrorCode.RateLimited,
      'rate_limited',
      'Wait the number of seconds in retryAfter',
    );
    for (const caller of callers) caller.abort();
    await Promise.all(running);
    expect((await query({ canvas_id, sql: 'SELECT 1 AS n' })).data.rows).toEqual([{ n: 1 }]);
  });
});

describe('a query and the limits of its call', () => {
  it('ends at the limit of one call, and leaves the canvas usable', async () => {
    const { caller, canvas_id } = await newCanvas();
    const call = callTool(dataframeQueryTool, { canvas_id, sql: UNFINISHED });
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
    const input = { canvas_id, sql: UNFINISHED };
    const call = callTool(dataframeQueryTool, input, { signal: caller.signal });
    await clock.tick();
    caller.abort();
    const { failure } = await call;
    expect(failure?.code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});
