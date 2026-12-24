/**
 * @fileoverview Tests for `stage` of `ncbigeo_read_file`: the tables it loads into SQL beside the study's samples, whole and narrowed, and what it says when there is nothing to load or nowhere to load it.
 * @module tests/tools/file-stage.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { readFileTool } from '@/mcp-server/tools/definitions/read-file.tool.js';
import { useCanvas } from '../helpers/canvas.js';
import { testContext } from '../helpers/context.js';
import { serveGeneNames, TP53 } from '../helpers/expression-data.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { matrixFolder } from '../helpers/geo-records.js';
import { status, useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';
import { serveFile, serveStudies, tsv } from '../helpers/submitter-files.js';
import { callTool, expectFailure } from '../helpers/tool-calls.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();

const FILE = 'GSE900_counts.txt.gz';
type Input = Parameters<typeof callTool<typeof readFileTool>>[1];
const stage = (input: Partial<Input> = {}, caller?: Context) =>
  clock.settle(
    callTool(readFileTool, { files: [FILE], stage: true, ...input }, { ...(caller && { caller }) }),
  );

const samples = [
  { gsm: 'GSM901', title: 'S1', characteristics: ['treatment: drug'] },
  { gsm: 'GSM902', title: 'S2', characteristics: ['treatment: vehicle'] },
];

/** GSE900, made up: a count table with a library of 1,000 reads and one of 2,000. */
function serveCounts(): void {
  serveStudies(ncbi, { gse: 'GSE900', samples });
  serveFile(
    ncbi,
    FILE,
    tsv(
      ['Gene', 'S1_count', 'S2_count', 'length'],
      ['TP53', 10, 40, 2500],
      ['MDM2', 90, 160, 1000],
      ['ACTB', 900, 1800, 1500],
    ),
  );
}

const namesOf = ({ staged }: { staged?: { tables: { name: string }[] } | undefined }) =>
  staged?.tables.map(({ name }) => name);

describe('with SQL tables', () => {
  const canvas = useCanvas();

  it('loads the file, what its columns are, and the study’s samples, whatever the page shows', async () => {
    serveCounts();
    const { data, text } = await stage({ limit: 1, column_limit: 1 });
    expect(data.rows).toHaveLength(1);
    expect(data.staged?.tables).toEqual([
      {
        name: 'gse900_samples',
        kind: 'table',
        rows: 2,
        description: expect.stringMatching(/^One row per sample/),
      },
      {
        name: 'gse900_counts',
        kind: 'table',
        rows: 3,
        description: `The rows of ${FILE}.`,
      },
      {
        name: 'gse900_counts_columns',
        kind: 'table',
        rows: 4,
        description:
          'One row per column of gse900_counts: its header, role, sample, and sum over the whole file.',
      },
    ]);
    const { canvasId = '' } = data.staged ?? {};
    expect(data.staged?.replaced).toEqual([]);
    expect(data.staged?.next).toBe(
      `Call ncbigeo_dataframe_describe with canvas_id ${canvasId} for columns, then ncbigeo_dataframe_query.`,
    );
    expect(text).toContain(`**Staged on canvas** \`${canvasId}\``);
    const every = 'SELECT * FROM gse900_counts ORDER BY gene';
    expect(await canvas.rows({ canvasId }, every)).toEqual([
      { gene: 'ACTB', s1_count: 900, s2_count: 1800, length: 1500 },
      { gene: 'MDM2', s1_count: 90, s2_count: 160, length: 1000 },
      { gene: 'TP53', s1_count: 10, s2_count: 40, length: 2500 },
    ]);
  });

  it('gives what a comparison by treatment needs: long rows, samples, and library sizes', async () => {
    serveCounts();
    const { data } = await stage();
    const { canvasId = '' } = data.staged ?? {};
    const sql = `
      WITH long AS (
        SELECT gene, column_name, value
        FROM (SELECT gene, s1_count, s2_count FROM gse900_counts)
        UNPIVOT (value FOR column_name IN (s1_count, s2_count))
      )
      SELECT s.ch1_treatment AS treatment, c.measure, 1e6 * l.value / c.sum AS cpm
      FROM long l
      JOIN gse900_counts_columns c USING (column_name)
      JOIN gse900_samples s USING (gsm)
      WHERE l.gene = 'TP53'
      ORDER BY treatment`;
    expect(await canvas.rows({ canvasId }, sql)).toEqual([
      { treatment: 'drug', measure: 'count', cpm: 10_000 },
      { treatment: 'vehicle', measure: 'count', cpm: 20_000 },
    ]);
    const others = 'SELECT header, role, gsm FROM gse900_counts_columns WHERE gsm IS NULL';
    expect(await canvas.rows({ canvasId }, others)).toEqual([
      { header: 'Gene', role: 'identifier', gsm: null },
      { header: 'length', role: 'number', gsm: null },
    ]);
  });

  it('loads what genes, contains, and columns select under a name of its own, with whole-file sums', async () => {
    serveCounts();
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    const caller = testContext();
    const whole = await stage({}, caller);
    const { canvasId = '' } = whole.data.staged ?? {};
    const input = { genes: ['TP53'], columns: ['Gene', 'S2_count'], canvas_id: canvasId };
    const { data } = await stage(input, caller);
    const names = namesOf(data) ?? [];
    expect(names).toEqual([
      'gse900_samples',
      expect.stringMatching(/^gse900_counts_[0-9a-f]{6}$/),
      expect.stringMatching(/^gse900_counts_[0-9a-f]{6}_columns$/),
    ]);
    expect(data.staged).toMatchObject({ canvasId, replaced: ['gse900_samples'] });
    expect(await canvas.rows({ canvasId }, `SELECT * FROM ${names[1]}`)).toEqual([
      { gene: 'TP53', s2_count: 40 },
    ]);
    expect(await canvas.rows({ canvasId }, `SELECT header, gsm, sum FROM ${names[2]}`)).toEqual([
      { header: 'Gene', gsm: null, sum: null },
      { header: 'S2_count', gsm: 'GSM902', sum: 2000 },
    ]);
    // The whole file is still there.
    const count = 'SELECT count(*) AS n FROM gse900_counts';
    expect(await canvas.rows({ canvasId }, count)).toEqual([{ n: '3' }]);

    const text = await stage({ contains: 'mdm', canvas_id: canvasId }, caller);
    const [, table] = namesOf(text.data) ?? [];
    expect(table).not.toBe(names[1]);
    expect(await canvas.rows({ canvasId }, `SELECT gene FROM ${table}`)).toEqual([
      { gene: 'MDM2' },
    ]);
  });

  it('loads the rows of an alias only where they are the ones shown', async () => {
    serveCounts();
    serveFile(ncbi, FILE, tsv(['Gene', 'S1'], ['P53', 1], ['TP53', 2]));
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    const { data } = await stage({ genes: ['TP53'] });
    expect(data.rows).toEqual([['TP53', '2']]);
    const [, table] = namesOf(data) ?? [];
    const { canvasId = '' } = data.staged ?? {};
    expect(await canvas.rows({ canvasId }, `SELECT * FROM ${table}`)).toEqual([
      { gene: 'TP53', s1: 2 },
    ]);
  });

  it('replaces its own tables when it is repeated', async () => {
    serveCounts();
    const caller = testContext();
    const first = await stage({}, caller);
    const { canvasId = '' } = first.data.staged ?? {};
    const again = await stage({ canvas_id: canvasId }, caller);
    const names = ['gse900_samples', 'gse900_counts', 'gse900_counts_columns'];
    expect(again.data.staged?.replaced.toSorted()).toEqual(names.toSorted());
    expect(again.text).toContain('Replaced: ');
    expect(await canvas.names({ canvasId })).toEqual(names.toSorted());
  });

  it('loads stacked files as one table with the file and sample of each row', async () => {
    serveStudies(ncbi, { gse: 'GSE900', samples });
    serveFile(ncbi, 'GSM901_a.txt.gz', tsv(['Gene', 'S1'], ['TP53', 1], ['ACTB', 9]));
    serveFile(ncbi, 'GSM902_a.txt.gz', tsv(['Gene', 'S2'], ['TP53', 2], ['ACTB', 8]));
    const { data } = await stage({ files: ['GSM901_a.txt.gz', 'GSM902_a.txt.gz'] });
    const [sheet, table] = namesOf(data) ?? [];
    expect(sheet).toBe('gse900_samples');
    expect(table).toMatch(/^gse900_files_[0-9a-f]{6}$/);
    const { canvasId = '' } = data.staged ?? {};
    const sql = `
      SELECT ch1_treatment, file, value FROM ${table} JOIN gse900_samples USING (gsm)
      WHERE gene = 'TP53' ORDER BY gsm`;
    expect(await canvas.rows({ canvasId }, sql)).toEqual([
      { ch1_treatment: 'drug', file: 'GSM901_a.txt.gz', value: 1 },
      { ch1_treatment: 'vehicle', file: 'GSM902_a.txt.gz', value: 2 },
    ]);
  });

  it('loads no samples when no study holds those of all the files, and says so', async () => {
    serveStudies(
      ncbi,
      { gse: 'GSE900', samples },
      { gse: 'GSE950', samples: [{ gsm: 'GSM951', title: 'S1' }] },
    );
    serveFile(ncbi, 'GSM901_a.txt.gz', tsv(['Gene', 'n'], ['TP53', 1]));
    serveFile(ncbi, 'GSM951_a.txt.gz', tsv(['Gene', 'n'], ['TP53', 2]));
    const { data } = await stage({ files: ['GSM901_a.txt.gz', 'GSM951_a.txt.gz'] });
    expect(namesOf(data)).toEqual([
      expect.stringMatching(/^files_[0-9a-f]{6}$/),
      expect.stringMatching(/^files_[0-9a-f]{6}_columns$/),
    ]);
    expect(data.notice).toBe(
      'No study holds the samples of all these files, so no samples were staged.',
    );
  });

  it('gives no sample to a column that is one sample’s in one file and another’s in the next', async () => {
    serveStudies(
      ncbi,
      { gse: 'GSE900', samples: [{ gsm: 'GSM901', title: 'S1' }] },
      { gse: 'GSE950', samples: [{ gsm: 'GSM951', title: 'S1' }] },
    );
    serveFile(ncbi, 'GSE900_a.txt', tsv(['Gene', 'S1'], ['TP53', 1]));
    serveFile(ncbi, 'GSE950_a.txt', tsv(['Gene', 'S1'], ['TP53', 2]));
    const { data } = await stage({ files: ['GSE900_a.txt', 'GSE950_a.txt'] });
    const names = namesOf(data) ?? [];
    expect(names.slice(0, 2)).toEqual(['gse900_samples', 'gse950_samples']);
    const { canvasId = '' } = data.staged ?? {};
    const sql = `SELECT column_name, gsm FROM ${names[3]}`;
    expect(await canvas.rows({ canvasId }, sql)).toEqual([
      { column_name: 'gene', gsm: null },
      { column_name: 's1', gsm: null },
    ]);
  });

  it('keeps what is no number out of the numbers', async () => {
    serveStudies(ncbi, { gse: 'GSE900', samples });
    serveFile(
      ncbi,
      FILE,
      tsv(['Gene', 'S1', 'Ct'], ['A1', 'NA', 21.5], ['A2', 'Inf', 'Undetermined'], ['A3', 3, 18]),
    );
    const { data } = await stage();
    const { canvasId = '' } = data.staged ?? {};
    const sql = 'SELECT gene, s1, ct, TRY_CAST(ct AS DOUBLE) AS n FROM gse900_counts ORDER BY gene';
    expect(await canvas.rows({ canvasId }, sql)).toEqual([
      { gene: 'A1', s1: null, ct: '21.5', n: 21.5 },
      { gene: 'A2', s1: null, ct: 'Undetermined', n: null },
      { gene: 'A3', s1: 3, ct: '18', n: 18 },
    ]);
  });

  it('loads the samples and no table when no row is selected, and says so', async () => {
    serveCounts();
    const { data } = await stage({ contains: 'kidney' });
    expect(namesOf(data)).toEqual(['gse900_samples']);
    expect(data.notice).toContain('No row was selected, so no table of the files was staged.');
  });

  it('loads the file without samples when those cannot be read', async () => {
    serveCounts();
    ncbi.file(matrixFolder('GSE900'), status(503));
    ncbi.viewer({ acc: 'GSE900' }, status(503));
    const { data } = await stage();
    expect(namesOf(data)).toEqual(['gse900_counts', 'gse900_counts_columns']);
    expect(data.gaps).toMatchObject([{ part: 'samples of GSE900' }]);
  });

  it('loads the file and no samples of a study that lists none', async () => {
    serveCounts();
    serveStudies(ncbi, { gse: 'GSE900', samples: [] });
    const { data } = await stage();
    expect(namesOf(data)).toEqual(['gse900_counts', 'gse900_counts_columns']);
    expect(data.gaps).toEqual([]);
    const { canvasId = '' } = data.staged ?? {};
    const sums = 'SELECT header, gsm, sum FROM gse900_counts_columns WHERE sum = 1000';
    expect(await canvas.rows({ canvasId }, sums)).toEqual([
      { header: 'S1_count', gsm: null, sum: 1000 },
    ]);
  });

  it('has nothing to load when such a study has no row to select either', async () => {
    serveCounts();
    serveStudies(ncbi, { gse: 'GSE900', samples: [] });
    const { data } = await stage({ contains: 'kidney' });
    expect(data).not.toHaveProperty('staged');
    expect(data.notice).toContain('No row was selected, so no table of the files was staged.');
  });

  it('refuses a canvas that is gone before it asks NCBI anything', async () => {
    const answer = await stage({ canvas_id: 'abcdefghij' });
    const hint = 'Repeat the call that staged the data without canvas_id to get a new canvas.';
    expectFailure(answer, JsonRpcErrorCode.NotFound, 'canvas_not_found', hint);
    expect(ncbi.requests()).toHaveLength(0);
  });
});

describe('with every canvas taken', () => {
  useCanvas({ maxCanvasesPerTenant: 1 });

  it('says to pass a canvas_id or leave stage out', async () => {
    serveCounts();
    await stage();
    const answer = await stage();
    const hint = 'Pass a canvas_id you already hold, or call again without stage.';
    expectFailure(answer, JsonRpcErrorCode.RateLimited, 'canvas_capacity_exhausted', hint);
  });
});

describe('without SQL tables', () => {
  it('is refused at once', async () => {
    const answer = await stage();
    const hint = 'Call again without stage and page the results instead.';
    expectFailure(answer, JsonRpcErrorCode.ServiceUnavailable, 'canvas_unavailable', hint);
    expect(ncbi.requests()).toHaveLength(0);
  });

  it('is what canvas_id is for: without it the ID is not used, and the notice says so', async () => {
    serveCounts();
    const { data } = await stage({ stage: false, canvas_id: 'abcdefghij' });
    expect(data).not.toHaveProperty('staged');
    expect(data.notice).toContain('canvas_id was not used, since stage is not true.');
  });
});
