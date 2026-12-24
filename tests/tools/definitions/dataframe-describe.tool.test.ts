/**
 * @fileoverview Tests for `ncbigeo_dataframe_describe`: the tables other calls staged, with their columns and sources, and canvases that cannot be read.
 * @module tests/tools/definitions/dataframe-describe.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataframeDescribeTool } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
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
useCanvas();

type Input = Parameters<typeof callTool<typeof dataframeDescribeTool>>[1];
const describeTables = (input: Input, options?: ToolCallOptions) =>
  clock.settle(callTool(dataframeDescribeTool, input, options));

const GSMS = ['GSM1', 'GSM2', 'GSM3'];
const HOUR_MS = 60 * 60 * 1000;

/** A canvas without tables, and the caller it belongs to. */
async function newCanvas(caller = testContext({ toolName: 'ncbigeo_get_expression' })) {
  const { canvasId } = await services.staging.open(undefined, caller);
  return { caller, canvas_id: canvasId };
}

/** What `ncbigeo_get_expression` stages of GSE1: its three samples and the two rows of its matrix. */
async function stageStudy() {
  const { caller, canvas_id } = await newCanvas();
  const samples = GSMS.map((gsm) => sampleOf(gsm, { attributes: { 'age (y)': '65' } }));
  const attributes = [attributeOf('age (y)', { column: 'ch1_age_y' })];
  const target = { canvasId: canvas_id, tables: [], replaced: [] };
  ncbi.file(MATRIX_PATH, gz(matrixText(GSMS, ['p1', 5.5, null, 0], ['p2', 1, 2, 3])));
  await services.staging.samples(sheetOf(samples, { attributes }), undefined, target, caller);
  const ref = matrixRefOf(GSMS);
  await clock.settle(services.staging.matrix(ref, { samples }, new Map(), target, caller));
  return { caller, canvas_id };
}

const SOURCE_URL =
  'https://ftp.ncbi.nlm.nih.gov/geo/series/GSEnnn/GSE1/matrix/GSE1_series_matrix.txt.gz';

describe('the tables of a canvas', () => {
  it('come by name, with their size, columns, and source', async () => {
    const { caller, canvas_id } = await stageStudy();
    const { data, text } = await describeTables({ canvas_id }, { caller });
    expect(data).toMatchObject({
      canvasId: canvas_id,
      expiresAt: '2026-10-06T12:00:00.000Z',
      truncated: false,
    });
    expect(data).not.toHaveProperty('notice');
    const [view, wide, sheet] = data.tables;
    const source = {
      study: 'GSE1',
      platform: 'GPL570',
      sourceTool: 'ncbigeo_get_expression',
      sourceDate: '2024-01-02',
    };
    const matrix = {
      ...source,
      sourceFile: 'GSE1_series_matrix.txt.gz',
      sourceUrl: SOURCE_URL,
      valueType: 'submitter',
      scale: 'unknown',
      columnsOmitted: 0,
    };
    expect(view).toEqual({
      ...matrix,
      name: 'gse1_gpl570',
      kind: 'view',
      rowCount: 6,
      columnCount: 5,
      columns: [
        { name: 'feature_id', type: 'VARCHAR' },
        { name: 'gene_id', type: 'VARCHAR' },
        { name: 'symbol', type: 'VARCHAR' },
        { name: 'gsm', type: 'VARCHAR' },
        { name: 'value', type: 'DOUBLE' },
      ],
    });
    expect(wide).toMatchObject({
      ...matrix,
      name: 'gse1_gpl570_wide',
      kind: 'table',
      rowCount: 2,
      columnCount: 6,
    });
    expect(wide?.columns.slice(3)).toEqual(GSMS.map((name) => ({ name, type: 'DOUBLE' })));
    expect(sheet).toMatchObject({ ...source, name: 'gse1_samples', rowCount: 3, columnCount: 10 });
    expect(sheet).not.toHaveProperty('valueType');
    // The submitter's own name of a column that SQL knows by another.
    expect(sheet?.columns.at(-1)).toEqual({
      name: 'ch1_age_y',
      type: 'VARCHAR',
      label: 'age (y)',
    });

    // What a caller copies from the text into a query.
    for (const copied of [canvas_id, 'gse1_gpl570', 'gse1_gpl570_wide', 'gse1_samples', 'GSM1']) {
      expect(text).toContain(`\`${copied}\``);
    }
    expect(text).toContain('| `ch1_age_y` | VARCHAR | age (y) |');
    expect(text).toContain(`[GSE1_series_matrix.txt.gz](<${SOURCE_URL}>)`);
    expect(text.startsWith('Titles, descriptions, attribute values')).toBe(true);
  });

  it('say what part of a source was loaded', async () => {
    const { caller, canvas_id } = await newCanvas();
    const samples = GSMS.map((gsm) => sampleOf(gsm));
    const target = { canvasId: canvas_id, tables: [], replaced: [] };
    await services.staging.samples(sheetOf(samples), samples.slice(0, 2), target, caller);
    const { data } = await describeTables({ canvas_id }, { caller });
    expect(data.tables).toMatchObject([{ rowCount: 2, narrowedBy: '2 selected samples' }]);
  });

  it.each(['gse1_samples', 'GSE1_Samples', '  gse1_samples\n'])(
    'can be asked for one by one: %j',
    async (table) => {
      const { caller, canvas_id } = await stageStudy();
      const { data } = await describeTables({ canvas_id, table }, { caller });
      expect(data.tables.map(({ name }) => name)).toEqual(['gse1_samples']);
    },
  );

  it.each(['', '   '])('are all described for a blank name, %j', async (table) => {
    const { caller, canvas_id } = await stageStudy();
    const { data } = await describeTables({ canvas_id, table }, { caller });
    expect(data.tables).toHaveLength(3);
  });

  it('include one whose stage has not ended, without a source', async () => {
    const { caller, canvas_id } = await newCanvas();
    await withCanvas(canvas_id, caller, (canvas) => canvas.registerTable('loading', [{ a: 1 }]));
    const { data } = await describeTables({ canvas_id }, { caller });
    expect(data.tables).toEqual([
      {
        name: 'loading',
        kind: 'table',
        rowCount: 1,
        columnCount: 1,
        columns: [{ name: 'a', type: expect.any(String) }],
        columnsOmitted: 0,
      },
    ]);
  });

  it('can be none', async () => {
    const { caller, canvas_id } = await newCanvas();
    const { data, text } = await describeTables({ canvas_id }, { caller });
    expect(data).toMatchObject({ tables: [], truncated: false });
    expect(data.notice).toBe(
      'This canvas has no tables. Make a call with stage set to true and this canvas_id to add some.',
    );
    expect(text).toContain('Tables: 0.');
  });

  it('live for another 24 hours each time the canvas is used', async () => {
    const { canvas_id } = await newCanvas();
    await clock.advance(23 * HOUR_MS);
    const { data } = await describeTables({ canvas_id });
    expect(data.expiresAt).toBe('2026-10-07T11:00:00.000Z');
  });
});

describe('names that submitters wrote', () => {
  it('are returned as written, and read back from the text one to a row', async () => {
    const names = [...ODD_TEXTS, '__proto__', '| a | b |', '[x](https://example.org) <img src=x>'];
    const { caller, canvas_id } = await newCanvas();
    const attributes = names.map((name, index) => attributeOf(name, { column: `ch1_c${index}` }));
    const target = { canvasId: canvas_id, tables: [], replaced: [] };
    const sheet = sheetOf([sampleOf('GSM1')], { attributes });
    await services.staging.samples(sheet, undefined, target, caller);

    const input = { canvas_id, column_limit: 5000 };
    const { data, text } = await describeTables(input, { caller });
    const labels = data.tables[0]?.columns.flatMap(({ label }) => label ?? []);
    expect(labels).toEqual(names);
    const [page = ''] = toHtml([text]);
    const cells = textOf(page, 'td').slice(-3 * names.length);
    expect(cells.filter((_, index) => index % 3 === 2)).toEqual(names);
  });
});

describe('column_limit', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('cuts the columns of each table and counts the rest', async () => {
    const { caller, canvas_id } = await stageStudy();
    const { data, text } = await describeTables({ canvas_id, column_limit: 5 }, { caller });
    expect(data.truncated).toBe(true);
    expect(
      data.tables.map(({ columns, columnCount, columnsOmitted }) => [
        columns.length,
        columnCount,
        columnsOmitted,
      ]),
    ).toEqual([
      [5, 5, 0],
      [5, 6, 1],
      [5, 10, 5],
    ]);
    expect(data.notice).toContain('Raise column_limit, which goes up to 5000');
    expect(text).toContain('Columns: 10, left out here: 5');
  });

  it.each([
    [9, 1],
    [10, 0],
  ])('of %i leaves out %i of ten columns', async (column_limit, omitted) => {
    const { caller, canvas_id } = await stageStudy();
    const input = { canvas_id, table: 'gse1_samples', column_limit };
    const { data } = await describeTables(input, { caller });
    expect(data.tables[0]?.columnsOmitted).toBe(omitted);
    expect(data.truncated).toBe(omitted > 0);
  });

  it('is 50 when absent', async () => {
    const { caller, canvas_id } = await newCanvas();
    const attributes = Array.from({ length: 60 }, (_, index) =>
      attributeOf(`a${index}`, { column: `ch1_a${index}` }),
    );
    const target = { canvasId: canvas_id, tables: [], replaced: [] };
    const sheet = sheetOf([sampleOf('GSM1')], { attributes });
    await services.staging.samples(sheet, undefined, target, caller);
    const { data } = await describeTables({ canvas_id }, { caller });
    expect(data.tables[0]).toMatchObject({ columnCount: 69, columnsOmitted: 19 });
  });

  it('over 5,000 is served at 5,000, and the notice says so', async () => {
    const { canvas_id } = await newCanvas();
    const { data } = await describeTables({ canvas_id, column_limit: 5001 });
    expect(data.notice).toContain('column_limit was 5001 and 5000 was used');
    const atCap = await describeTables({ canvas_id, column_limit: 5000 });
    expect(atCap.data.notice).not.toContain('was used');
  });

  it('over 5,000 is refused when the deployment does not clamp', async () => {
    vi.stubEnv('NCBIGEO_CLAMP_LIMITS', 'false');
    vi.resetModules();
    const strict = await import('@/mcp-server/tools/definitions/dataframe-describe.tool.js');
    const input = { canvas_id: 'AAAAAAAAAA', column_limit: 5001 };
    const { failure } = await callTool(strict.dataframeDescribeTool, input);
    expect(failure?.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure?.message).toContain('5000');
  });
});

describe('a call that fails', () => {
  const NEW_CANVAS = 'Repeat the call that staged the data without canvas_id to get a new canvas.';

  it.each([
    'nope',
    '"gse1_samples"',
    'main.gse1_samples',
    'gse1–samples',
    '__proto__',
    'order',
    'End',
  ])('names the tables there are when none is called %j', async (table) => {
    const { caller, canvas_id } = await stageStudy();
    const failed = await describeTables({ canvas_id, table }, { caller });
    expect(failed.failure).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'missing_table' },
      message: `The canvas has no table named "${table}". Its tables: gse1_gpl570, gse1_gpl570_wide, gse1_samples.`,
    });
    expect(failed.failure?.data.recovery?.hint).toBe(
      "List the canvas's tables with ncbigeo_dataframe_describe, or stage the data again.",
    );
    expect(failed.text).toContain('`gse1_gpl570_wide`');
    expect(failed.text).toContain('or stage the data again');
  });

  it('says that a canvas has no tables at all', async () => {
    const { canvas_id } = await newCanvas();
    const { failure } = await describeTables({ canvas_id, table: 'gse1_samples' });
    expect(failure?.message).toContain('Its tables: none.');
  });

  it('knows no canvas of an unknown ID, an expired one, or another caller’s', async () => {
    const unknown = await describeTables({ canvas_id: 'AAAAAAAAAA' });
    expectFailure(unknown, JsonRpcErrorCode.NotFound, 'canvas_not_found', NEW_CANVAS);

    const other = await newCanvas(testContext({ tenantId: 'someone-else' }));
    const foreign = await describeTables({ canvas_id: other.canvas_id });
    expectFailure(foreign, JsonRpcErrorCode.NotFound, 'canvas_not_found', NEW_CANVAS);
    // Nothing tells it from one that does not exist.
    expect(foreign.failure?.message).toBe(unknown.failure?.message);

    const { canvas_id } = await newCanvas();
    await clock.advance(24 * HOUR_MS + 1);
    const expired = await describeTables({ canvas_id });
    expectFailure(expired, JsonRpcErrorCode.NotFound, 'canvas_not_found', NEW_CANVAS);
  });

  it.each(['', 'gse1_samples', 'AAAAAAAAA', '../../etc/x'])(
    'refuses %j as a canvas ID',
    async (canvas_id) => {
      const { failure } = await describeTables({ canvas_id });
      expect(failure?.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(failure?.message).toContain('10 characters');
    },
  );

  it('says so when the deployment has no SQL tables', async () => {
    setCanvas(undefined);
    const hint = 'Page the results of ncbigeo_get_samples, ncbigeo_get_expression, or';
    expectFailure(
      await describeTables({ canvas_id: 'AAAAAAAAAA' }),
      JsonRpcErrorCode.ServiceUnavailable,
      'canvas_unavailable',
      hint,
    );
  });

  it('asks to repeat the call when a view has lost its table, and still reads the others', async () => {
    const { caller, canvas_id } = await stageStudy();
    await withCanvas(canvas_id, caller, (canvas) => canvas.drop('gse1_gpl570_wide'));
    const { failure, text } = await describeTables({ canvas_id }, { caller });
    const hint = 'The tables changed while they were being read. Repeat the same call.';
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'view_unreadable', retryable: true, recovery: { hint } },
    });
    expect(failure?.message).toContain('"gse1_gpl570"');
    expect(text).toContain(hint);
    expect(text).toContain('`gse1_gpl570`');
    const { data } = await describeTables({ canvas_id, table: 'gse1_samples' }, { caller });
    expect(data.tables).toHaveLength(1);
  });

  it('ends at the limit of one call when a view takes too long to count', async () => {
    const { caller, canvas_id } = await newCanvas();
    const slow = 'SELECT a.range FROM range(100000000) a, range(1000000) b WHERE a.range > b.range';
    await withCanvas(canvas_id, caller, (canvas) => canvas.registerView('slow', slow));
    const call = callTool(dataframeDescribeTool, { canvas_id }, { caller: laterCall(caller) });
    await clock.advance(50_000);
    const hint = 'Describe one table at a time by passing its name as table.';
    expectFailure(await call, JsonRpcErrorCode.Timeout, 'call_timed_out', hint);
  });
});
