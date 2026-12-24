/**
 * @fileoverview Tests for the size limits on a caller's SQL, over a real DuckDB: what is refused before it runs, the ordinary SQL that is not, and how a reply is measured.
 * @module tests/services/canvas/caller-sql.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, describe, expect, it } from 'vitest';
import { readSql } from '@/services/canvas/caller-sql.js';
import { withCanvas } from '@/services/canvas/canvas-accessor.js';
import { emptyRow, type Row, schemaOf, writeStage } from '@/services/canvas/stage-writer.js';
import { useCanvas } from '../../helpers/canvas.js';
import { laterCall, outcome, testContext } from '../../helpers/context.js';

useCanvas();

const WIDE_COLUMNS = Array.from({ length: 3000 }, (_, index) => `gsm${index}`);
const GROUPS = ['control', 'treated'];

let canvasId: string;
/** Its state holds what the server notes about each table. */
let caller: Context;

async function stage(name: string, texts: string[], numbers: string[], rows: Row[]) {
  await writeStage(
    {
      origin: name,
      selection: {},
      parts: () => [
        {
          name,
          description: name,
          rows,
          schema: [...schemaOf('VARCHAR', texts), ...schemaOf('DOUBLE', numbers)],
          source: {},
        },
      ],
    },
    { canvasId, tables: [], replaced: [] },
    laterCall(caller),
  );
}

const rowOf = (values: Row): Row => Object.assign(emptyRow(), values);

/**
 * `long` has 2,000 rows of a gene, a sample, and a value; `samples` its 20 samples, with a description of 3,000
 * characters; `wide` one row of 3,000 numbers.
 */
beforeEach(async () => {
  caller = testContext();
  canvasId = await withCanvas(undefined, caller, (open) => open.canvasId);
  await stage(
    'long',
    ['gene', 'gsm'],
    ['value'],
    Array.from({ length: 2000 }, (_, index) =>
      rowOf({ gene: `GENE${index % 100}`, gsm: `GSM${index % 20}`, value: index / 2 }),
    ),
  );
  await stage(
    'samples',
    ['gsm', 'title', 'grp', 'description'],
    [],
    Array.from({ length: 20 }, (_, index) =>
      rowOf({
        gsm: `GSM${index}`,
        title: `Liver, patient ${index}`,
        grp: GROUPS[index % 2] ?? '',
        description: 'cells '.repeat(500),
      }),
    ),
  );
  await stage('wide', [], WIDE_COLUMNS, [
    rowOf(Object.fromEntries(WIDE_COLUMNS.map((name, index) => [name, index]))),
  ]);
});

const run = (sql: string, rowLimit = 100) =>
  readSql(canvasId, { sql, rowLimit }, laterCall(caller));

async function refusal(sql: string, rowLimit?: number): Promise<McpError> {
  const refused = await outcome(run(sql, rowLimit));
  expect(refused, sql.slice(0, 200)).toMatchObject({ code: JsonRpcErrorCode.ValidationError });
  return refused as McpError;
}

/** `select` around `from`, `times` times over. */
const nested = (times: number, select: string, from: string) =>
  Array.from({ length: times }).reduce<string>((sql) => `(SELECT ${select} FROM ${sql})`, from);

const ONE = '(SELECT gene AS x FROM long LIMIT 1)';
const WHOLE = "(SELECT list(value) AS l, string_agg(gene, ',') AS s, 1 AS n FROM long)";

describe('SQL that builds long texts or lists from one row', () => {
  it.each([
    ['a text joined to itself', `SELECT x FROM ${nested(14, 'x || x AS x', ONE)}`],
    ['the same with concat', `SELECT x FROM ${nested(14, 'concat(x, x) AS x', ONE)}`],
    [
      'the same over earlier aliases',
      `SELECT gene AS a0, ${Array.from({ length: 14 }, (_, k) => `a${k} || a${k} AS a${k + 1}`)} FROM long`,
    ],
    [
      'the same over the queries of a WITH',
      `WITH q0 AS (SELECT gene AS x FROM long), ${Array.from({ length: 14 }, (_, k) => `q${k + 1} AS (SELECT x || x AS x FROM q${k})`)} SELECT x FROM q14`,
    ],
    [
      'the same with new names for the columns',
      `SELECT x FROM ${Array.from({ length: 14 }).reduce<string>((sql) => `(SELECT y || y AS x FROM ${sql} AS q(y))`, ONE)}`,
    ],
    [
      'a text put in place of its own letters',
      `SELECT x FROM ${nested(4, "replace(x, 'E', x) AS x", ONE)}`,
    ],
    [
      'the same with a pattern',
      `SELECT x FROM ${nested(4, "regexp_replace(x, '.', x, 'g') AS x", ONE)}`,
    ],
    [
      'a list joined to itself',
      `SELECT len(x) FROM ${nested(14, 'list_concat(x, x) AS x', '(SELECT [value] AS x FROM long)')}`,
    ],
    ['a struct of itself twice', `SELECT x FROM ${nested(14, "{'a': x, 'b': x} AS x", ONE)}`],
    [
      'a list that a lambda makes for each item',
      'SELECT list_transform(l, lambda a: list_transform(l, lambda b: a * b)) FROM (SELECT list(value) AS l FROM long)',
    ],
    [
      'an item that a lambda puts in place of its own letters',
      "SELECT list_transform([description], lambda a: replace(a, 'c', a)) FROM samples",
    ],
    [
      'a text written out many times',
      `SELECT ${Array.from({ length: 60 }, () => "description || 'x'")} FROM samples`,
    ],
    ['a text over every column', "SELECT COLUMNS(*) || ' and more than that' FROM wide, samples"],
  ])('is refused: %s', async (_what, sql) => {
    const { data, message } = await refusal(sql);
    expect(data).toMatchObject({
      reason: 'invalid_sql',
      recovery: { hint: expect.stringContaining('GROUP BY') },
    });
    expect(message).toBe(
      'This SQL builds texts or lists of more than 100,000 characters from one row.',
    );
  });

  it.each([
    ['joined to a text', `SELECT max(len(s || gene)) FROM ${WHOLE}, long`],
    ['in upper case', `SELECT max(len(upper(s))) FROM ${WHOLE}, long`],
    ['cut from its second item on', `SELECT max(len(l[2:])) FROM ${WHOLE}, long`],
    ['compared with another', `SELECT max(greatest(l, [value])) FROM ${WHOLE}, long`],
    ['picked from many', `SELECT max(l) FROM ${WHOLE}, long`],
    [
      'under another name',
      `SELECT max(len(t || gene)) FROM (SELECT * RENAME (s AS t) FROM ${WHOLE}), long`,
    ],
    ['from a subquery', "SELECT gene || (SELECT string_agg(gene, ',') FROM long) FROM long"],
    ['from a window', "SELECT len(upper(string_agg(gene, ',') OVER ())) FROM long"],
    [
      'split, and beside other rows',
      `SELECT max(len(upper(p))) FROM (SELECT unnest(string_split(s, ';')) AS p FROM ${WHOLE}), long`,
    ],
  ])('is refused on each of many rows: a whole column, %s', async (_what, sql) => {
    expect((await refusal(sql)).data).toMatchObject({ reason: 'invalid_sql' });
  });
});

describe('SQL that is long once it is written out', () => {
  it.each([
    [
      'columns',
      `SELECT count(*) FROM ${nested(3, '*, *, *, *', 'wide')}`,
      'Written out in full, this SQL has more than 100,000 columns.',
    ],
    [
      'expressions',
      `SELECT n FROM ${nested(16, 'n + n AS n', '(SELECT value AS n FROM long)')}`,
      'Written out in full, this SQL has more than 50,000 expressions.',
    ],
    [
      'the columns of a whole row',
      'SELECT count(*) FROM (SELECT unnest(wide) FROM wide)',
      'Written out in full, this SQL has more than 50,000 expressions.',
    ],
    [
      'a summary of every column',
      'SELECT * FROM (SUMMARIZE wide)',
      'Written out in full, this SQL has more than 50,000 expressions.',
    ],
    [
      'tables',
      `WITH q0 AS (SELECT 1 AS n), ${Array.from({ length: 9 }, (_, k) => `q${k + 1} AS (SELECT a.n FROM q${k} a, q${k} b)`)} SELECT * FROM q9`,
      'Written out in full, this SQL has more than 500 SELECTs and tables.',
    ],
    [
      'a sum',
      `SELECT ${Array.from({ length: 700 }, () => 'value').join('+')} FROM long`,
      'This SQL has too many expressions inside one another.',
    ],
    [
      'names of columns',
      `SELECT * FROM ${nested(3, `COLUMNS('(.*)') AS '${'\\1'.repeat(90)}'`, '(SELECT gene FROM long)')}`,
      'The column names of this SQL are too long.',
    ],
    [
      'one name for every column',
      `SELECT COLUMNS(*) AS '${'n'.repeat(5000)}' FROM wide`,
      'The column names of this SQL are too long.',
    ],
    [
      'the columns of a pivot',
      `SELECT * FROM long PIVOT (sum(value) FOR gene IN (${Array.from({ length: 101 }, (_, k) => `'G${k}'`)}) gsm IN (${Array.from({ length: 100 }, (_, k) => `'S${k}'`)}))`,
      'This PIVOT makes 10,100 columns, and one can make 10,000.',
    ],
  ])('is refused: %s', async (_what, sql, message) => {
    const refused = await refusal(sql);
    expect(refused.message).toBe(message);
    expect(refused.data).toMatchObject({
      reason: 'invalid_sql',
      recovery: { hint: expect.any(String) },
    });
  });

  it('is refused when a CASE inside CASE x WHEN is written out for each branch', async () => {
    const sql = `SELECT ${Array.from({ length: 14 }).reduce<string>((inner) => `CASE ${inner} WHEN 1 THEN 1 WHEN 2 THEN 2 END`, 'value')} FROM long`;
    const { data, message } = await refusal(sql);
    expect(message).toBe('This SQL is too long once its CASE expressions are written out.');
    expect(data).toMatchObject({ reason: 'invalid_sql' });
  });

  it('reads a CASE inside ELSE, 200 deep, once', async () => {
    const sql = `SELECT max(${Array.from({ length: 200 }).reduce<string>((inner, _, k) => `CASE WHEN value = ${k} THEN ${k} ELSE ${inner} END`, '-1')}) AS n FROM long`;
    expect((await run(sql)).rows).toEqual([[199]]);
  });
});

describe('a text compared character by character', () => {
  it.each([
    ['levenshtein', 'levenshtein(a.description, b.description)'],
    ['jaro_winkler_similarity', 'jaro_winkler_similarity(a.description, b.description)'],
    ['~~', 'a.description LIKE b.description'],
    ['~~*', 'a.description ILIKE b.description'],
  ])('is refused for two long ones: %s', async (name, call) => {
    const { data, message } = await refusal(`SELECT ${call} FROM samples a, samples b`);
    expect(message).toBe(
      `The operator or function ${name} compares texts of up to 3,000 and 3,000 characters here, and those two numbers multiplied can be 2,000,000 at most.`,
    );
    expect(data).toMatchObject({
      reason: 'invalid_sql',
      recovery: { hint: expect.stringContaining('left(title, 200)') },
    });
  });

  it('works for short ones, and for long ones that are cut', async () => {
    const { rows } = await run(
      `SELECT levenshtein(a.title, b.title), levenshtein(left(a.description, 100), left(b.description, 100))
      FROM samples a, samples b WHERE a.gsm = 'GSM1' AND b.gsm = 'GSM2'`,
    );
    expect(rows).toEqual([['1', '0']]);
  });

  it.each(["'(a?){101}'", "'(a{11}){10}'", "'a{1,' || '900}'"])(
    'is refused for a pattern that repeats often: %s',
    async (pattern) => {
      const { data, message } = await refusal(
        `SELECT count(*) FROM long WHERE regexp_matches(gene, ${pattern})`,
      );
      expect(message).toContain('repeats more than 100 times');
      expect(data).toMatchObject({ reason: 'invalid_sql' });
    },
  );

  it('works for a pattern with a small count', async () => {
    const sql = "SELECT count(*) FROM long WHERE regexp_matches(gene, '^GENE[0-9]{2}$')";
    expect((await run(sql)).rows).toEqual([['1800']]);
  });
});

describe('ordinary SQL', () => {
  const STATISTICS = `
    WITH g AS (
      SELECT l.gene, s.grp, avg(value) AS mean, var_samp(value) AS v, count(*) AS n
      FROM long l JOIN samples s USING (gsm) GROUP BY ALL
    ), c AS (SELECT * FROM g WHERE grp = 'control'), t AS (SELECT * FROM g WHERE grp = 'treated')
    SELECT c.gene, t.mean - c.mean AS diff, (t.mean - c.mean) / sqrt(c.v / c.n + t.v / t.n) AS score
    FROM c FULL JOIN t USING (gene) ORDER BY abs(score) DESC`;

  it.each<[string, string, number]>([
    ['a look at a table', 'SELECT * FROM samples LIMIT 5', 5],
    ['a summary', 'SUMMARIZE long', 3],
    [
      'the samples of a group, as a text',
      "SELECT grp, string_agg(gsm, ', ' ORDER BY gsm) AS gsms FROM samples GROUP BY grp",
      2,
    ],
    [
      'that text beside each sample',
      "SELECT s.title || ' [' || g.gsms || ']' AS line FROM samples s JOIN (SELECT grp, string_agg(gsm, ',') AS gsms FROM samples GROUP BY 1) g USING (grp)",
      20,
    ],
    [
      'a line for each group',
      "SELECT grp || ' (' || count(*) || ')' AS label FROM samples GROUP BY grp",
      2,
    ],
    [
      'the values of a group, as a list',
      "SELECT s.grp, list(l.value ORDER BY l.value) AS vals FROM long l JOIN samples s USING (gsm) WHERE gene = 'GENE1' GROUP BY 1",
      1,
    ],
    [
      'the top genes of each sample',
      "SELECT s.title, array_to_string(t.genes, '|') AS top FROM (SELECT gsm, list(gene ORDER BY value DESC)[1:3] AS genes FROM long GROUP BY gsm) t JOIN samples s USING (gsm)",
      20,
    ],
    [
      'the same with max',
      'SELECT gsm, unnest(max_by(gene, value, 3)) AS gene FROM long GROUP BY gsm',
      60,
    ],
    [
      'the parts of a text',
      "SELECT upper(trim(part)) AS part, count(*) FROM (SELECT unnest(string_split(title, ',')) AS part FROM samples) GROUP BY 1",
      21,
    ],
    [
      'a number out of a text',
      "SELECT regexp_extract(title, 'patient (\\d+)', 1)::INT AS patient FROM samples",
      20,
    ],
    ['the start of a long text', "SELECT left(description, 200) || '…' AS start FROM samples", 20],
    [
      'text made of several columns',
      "SELECT concat_ws(' / ', gsm, title, grp) AS label FROM samples",
      20,
    ],
    ['replaced parts', "SELECT replace(replace(title, ',', ';'), 'patient', 'p') FROM samples", 20],
    ['a statistic of two groups', STATISTICS, 100],
    [
      'a list of 500 names',
      `SELECT DISTINCT gene FROM long WHERE gene IN (${Array.from({ length: 500 }, (_, k) => `'GENE${k}'`)})`,
      100,
    ],
    [
      'the same as a table',
      `SELECT w.n, count(l.gene) FROM (VALUES ${Array.from({ length: 500 }, (_, k) => `('GENE${k}')`)}) AS w(n) JOIN long l ON l.gene = w.n GROUP BY 1`,
      100,
    ],
    [
      'a column beside a whole column',
      `SELECT gsm, max(value), min(upper(gene)) FROM long, ${WHOLE} GROUP BY gsm`,
      20,
    ],
    ['an item of a whole column', `SELECT max(l[1] + value) FROM ${WHOLE}, long`, 1],
    ['a sum over 3,000 columns', `SELECT list_sum([${WIDE_COLUMNS}]) AS total FROM wide`, 1],
    ['the largest of 3,000 columns', `SELECT greatest(${WIDE_COLUMNS}) AS top FROM wide`, 1],
    [
      'a sum of 500 columns',
      `SELECT ${WIDE_COLUMNS.slice(0, 500).join(' + ')} AS total FROM wide`,
      1,
    ],
    [
      '3,000 columns as rows',
      'SELECT * FROM (UNPIVOT wide ON COLUMNS(*) INTO NAME gsm VALUE value) LIMIT 50',
      50,
    ],
    [
      'some of 3,000 columns, under new names',
      "SELECT round(COLUMNS('gsm(1.)'), 1) AS 'sample_\\1' FROM wide",
      1,
    ],
    [
      'a pivot',
      "SELECT * FROM long PIVOT (avg(value) FOR gsm IN ('GSM1', 'GSM2') GROUP BY gene)",
      100,
    ],
    [
      'a recursion',
      'WITH RECURSIVE r AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM r WHERE n < 50) SELECT n FROM r',
      50,
    ],
  ])('is not refused: %s', async (_what, sql, rowCount) => {
    expect((await run(sql)).rows).toHaveLength(rowCount);
  });

  it('knows the longest text of a table with more columns of text than it names', async () => {
    const texts = Array.from({ length: 201 }, (_, index) => `note${index}`);
    const row = rowOf(Object.fromEntries(texts.map((name) => [name, 'x'.repeat(2000)])));
    await stage('notes', texts, [], [row]);
    for (const name of ['note0', 'note200']) {
      const sql = `SELECT levenshtein(a.${name}, b.${name}) FROM notes a, notes b`;
      expect((await refusal(sql)).message).toContain('up to 2,000 and 2,000 characters');
    }
  });

  it('finds the longest text of a table that is staged again', async () => {
    const pair = 'SELECT levenshtein(a.note, b.note) AS d FROM notes a, notes b';
    await stage('notes', ['note'], [], [rowOf({ note: 'short' })]);
    expect((await run(pair)).rows).toEqual([['0']]);
    await stage('notes', ['note'], [], [rowOf({ note: 'x'.repeat(2000) })]);
    expect((await refusal(pair)).message).toContain('up to 2,000 and 2,000 characters');
  });
});

describe('a file named in place of a table', () => {
  it.each(["'https://example.org/x.parquet'", "'/etc/hosts'", '"no such table"'])(
    'gets the reason of the canvas: %s',
    async (name) => {
      const refused = await outcome(run(`SELECT 1 WHERE EXISTS (FROM ${name})`));
      expect(refused).toMatchObject({
        data: { reason: expect.stringMatching(/^(?:sql_read_only|missing_table)$/) },
      });
    },
  );
});

describe('a reply', () => {
  it.each([
    ['the tag of a union', `SELECT union_value(${'t'.repeat(2000)} := 1) AS u FROM range(5000)`],
    ['a control character', "SELECT string_agg(chr(1), '') AS t FROM range(2000000)"],
    [
      'the parts of an interval',
      'SELECT list(INTERVAL (range) MICROSECOND) AS i FROM range(300000)',
    ],
  ])('is measured as it is sent: %s', async (_what, sql) => {
    const { data, message } = await refusal(sql, 5000);
    expect(data).toMatchObject({ reason: 'result_too_large' });
    expect(message).toContain('one call returns at most 8 MB');
  });

  it('has a short message when DuckDB quotes a value that is long', async () => {
    const refused = (await outcome(
      run("SELECT string_agg('x', '')::INTEGER AS n FROM range(100000)"),
    )) as McpError;
    expect(refused.data).toMatchObject({ reason: 'sql_execution_error' });
    expect(refused.message).toMatch(/^.*Could not convert string 'xxx/s);
    expect(refused.message.length).toBeLessThan(1100);
    expect(JSON.stringify(refused.data).length).toBeLessThan(2000);
  });
});
