/**
 * @fileoverview Tests for several files in one call of `ncbigeo_read_file`: those that stack into one table, those whose columns differ, those that fail beside others, and those left for another call.
 * @module tests/tools/file-stacks.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { readFileTool } from '@/mcp-server/tools/definitions/read-file.tool.js';
import { serveGeneNames, TP53 } from '../helpers/expression-data.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { gz } from '../helpers/fixtures.js';
import { type Reply, stalled, status, useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';
import { filePath, serveFile, serveStudies, tsv } from '../helpers/submitter-files.js';
import { callTool, expectFailure } from '../helpers/tool-calls.js';
import { xlsx } from '../helpers/workbooks.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();

type Input = Parameters<typeof callTool<typeof readFileTool>>[1];
const readFile = (input: Input) => clock.settle(callTool(readFileTool, input));

const ONE = 'GSM901_CA01.txt.gz';
const TWO = 'GSM902_CA02.txt.gz';
const THREE = 'GSM903_CA03.txt.gz';

/** GSE900, made up: three samples, each with a table headed by its own name. */
function serveThree(): void {
  const samples = ['CA01', 'CA02', 'CA03'].map((title, n) => ({
    gsm: `GSM${901 + n}`,
    title,
    processing: ['Counts.'],
  }));
  serveStudies(ncbi, { gse: 'GSE900', samples });
  serveFile(ncbi, ONE, tsv(['Gene', 'CA01'], ['TP53', 1], ['ACTB', 100]));
  serveFile(ncbi, TWO, tsv(['Gene', 'CA02'], ['TP53', 2], ['ACTB', 200]));
  serveFile(ncbi, THREE, tsv(['Gene', 'CA03'], ['TP53', 3], ['ACTB', 300], ['MDM2', 5]));
}

const outcomesOf = ({ files }: { files: { name: string; outcome: string }[] }) =>
  files.map(({ name, outcome }) => [name, outcome]);

describe('files of single samples with matching columns', () => {
  it('are one table that leads with the file and its sample', async () => {
    serveThree();
    const { data, text } = await readFile({ files: [ONE, TWO, THREE] });
    expect(data).toMatchObject({
      shownColumns: ['file', 'gsm', 'Gene', 'value'],
      rows: [
        [ONE, 'GSM901', 'TP53', '1'],
        [ONE, 'GSM901', 'ACTB', '100'],
        [TWO, 'GSM902', 'TP53', '2'],
        [TWO, 'GSM902', 'ACTB', '200'],
        [THREE, 'GSM903', 'TP53', '3'],
        [THREE, 'GSM903', 'ACTB', '300'],
        [THREE, 'GSM903', 'MDM2', '5'],
      ],
      totalColumns: 2,
      totalRows: 7,
      matchedRows: 7,
      dataProcessing: [{ lines: ['Counts.'], sampleCount: 3 }],
    });
    // One sum over three libraries would be no library's size, so each file has its own.
    expect(data.columns[1]).toEqual({ name: 'value', type: 'number', role: 'number', missing: 0 });
    expect(data.files).toMatchObject([
      {
        name: ONE,
        gsm: 'GSM901',
        rows: 2,
        ownHeaders: [{ column: 'value', header: 'CA01' }],
        columnSums: [{ column: 'value', sum: 101 }],
      },
      { gsm: 'GSM902', columnSums: [{ sum: 202 }] },
      { gsm: 'GSM903', rows: 3, columnSums: [{ sum: 308 }] },
    ]);
    expect(data).not.toHaveProperty('sampleMatch');
    expect(data.notice).toBeUndefined();
    expect(text).toContain('- Its own headers: `value` is `CA01`');
    expect(text).toContain('- Sums over the file: `value` 308');
  });

  it('page, filter, and find genes as one table', async () => {
    serveThree();
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    const files = [ONE, TWO, THREE];
    const across = await readFile({ files, offset: 1, limit: 2 });
    expect(across.data.rows).toEqual([
      [ONE, 'GSM901', 'ACTB', '100'],
      [TWO, 'GSM902', 'TP53', '2'],
    ]);
    expect(across.data.nextOffset).toBe(3);
    const genes = await readFile({ files, genes: ['TP53'], columns: ['value'] });
    expect(genes.data.rows.map((row) => row.slice(1))).toEqual([
      ['GSM901', '1'],
      ['GSM902', '2'],
      ['GSM903', '3'],
    ]);
    expect(genes.data.geneMatches).toMatchObject([{ rows: 3, column: 'Gene' }]);
    expect(genes.data.columns[0]).not.toHaveProperty('examples');
    const none = await readFile({ files: [THREE, ONE], contains: 'kidney' });
    expect(none.data.columns[0]?.examples).toEqual(['TP53', 'ACTB', 'MDM2']);
    expect(none.data.notice).toContain('Column Gene holds identifiers such as TP53.');
    const text = await readFile({ files, contains: 'mdm' });
    expect(text.data.rows).toEqual([[THREE, 'GSM903', 'MDM2', '5']]);
  });

  it('take the names of the two columns that lead them, which are always there', async () => {
    serveThree();
    const input = { files: [ONE, TWO], columns: ['gsm', 'value', 'file'], limit: 1 };
    const { data } = await readFile(input);
    expect(data.shownColumns).toEqual(['file', 'gsm', 'value']);
    expect(data.rows).toEqual([[ONE, 'GSM901', '1']]);
    const own = await readFile({ files: [ONE, TWO], columns: ['CA01'] });
    const hint = 'Use column names from the message.';
    expectFailure(own, JsonRpcErrorCode.ValidationError, 'unknown_column', hint);
    expect(own.failure?.message).toContain('Its columns are "Gene", "value".');
  });

  it('are text in a column where one of them has some', async () => {
    serveThree();
    serveFile(ncbi, TWO, tsv(['Gene', 'CA02'], ['TP53', 'low'], ['ACTB', 200], ['MDM2', 4]));
    const { data } = await readFile({ files: [ONE, TWO] });
    expect(data.columns[1]).toMatchObject({
      name: 'value',
      type: 'text',
      textCells: { count: 1, examples: ['low'] },
    });
    expect(data.files[0]?.columnSums).toEqual([{ column: 'value', sum: 101 }]);
    expect(data.files[1]?.columnSums).toEqual([]);
  });

  it('each leave reads of no gene out of their own sum', async () => {
    serveThree();
    serveFile(ncbi, ONE, tsv(['Gene', 'CA01'], ['TP53', 1], ['ACTB', 100], ['no_feature', 900]));
    const { data } = await readFile({ files: [ONE, TWO] });
    expect(data.files.map(({ columnSums }) => columnSums?.[0]?.sum)).toEqual([101, 202]);
    expect(data.notice).toContain('Rows that count reads given to no gene: no_feature.');
  });

  it('of one file alone are the plain table, without the leading columns', async () => {
    serveThree();
    const { data } = await readFile({ files: [ONE] });
    expect(data.shownColumns).toEqual(['Gene', 'CA01']);
    expect(data.columns[1]).toMatchObject({ sum: 101 });
    expect(data.files[0]).not.toHaveProperty('columnSums');
  });
});

describe('files of studies', () => {
  it('stack too, and say together which column is whose', async () => {
    const samples = [
      { gsm: 'GSM901', title: 'S1' },
      { gsm: 'GSM902', title: 'S2' },
      { gsm: 'GSM903', title: 'S3' },
    ];
    serveStudies(ncbi, { gse: 'GSE900', samples });
    serveFile(ncbi, 'GSE900_batch1.txt', tsv(['Gene', 'S1'], ['TP53', 1]));
    serveFile(ncbi, 'GSE900_batch2.txt', tsv(['Gene', 'S2'], ['TP53', 2]));
    const { data } = await readFile({ files: ['GSE900_batch1.txt', 'GSE900_batch2.txt'] });
    expect(data.rows).toEqual([
      ['GSE900_batch1.txt', null, 'TP53', '1'],
      ['GSE900_batch2.txt', null, 'TP53', '2'],
    ]);
    expect(data.sampleMatch).toEqual({
      rule: 'sample title',
      matched: [
        { column: 'S1', gsm: 'GSM901', title: 'S1' },
        { column: 'S2', gsm: 'GSM902', title: 'S2' },
      ],
      matchedTotal: 2,
      unmatchedColumns: [],
      unmatchedColumnsTotal: 0,
      // Only the sample that neither file has a column for.
      unmatchedSamples: [{ gsm: 'GSM903', title: 'S3' }],
      unmatchedSamplesTotal: 1,
    });
    // The column both files call their own way is not shown, and so its samples are not either.
    const genes = await readFile({
      files: ['GSE900_batch1.txt', 'GSE900_batch2.txt'],
      columns: ['Gene'],
    });
    expect(genes.data.sampleMatch).toMatchObject({ matched: [], matchedTotal: 2 });
  });

  it('are matched with the samples of their own study', async () => {
    serveStudies(
      ncbi,
      { gse: 'GSE900', samples: [{ gsm: 'GSM901', title: 'S1' }] },
      { gse: 'GSE950', samples: [{ gsm: 'GSM951', title: 'S1' }] },
    );
    serveFile(ncbi, 'GSE900_a.txt', tsv(['Gene', 'S1'], ['TP53', 1]));
    serveFile(ncbi, 'GSE950_a.txt', tsv(['Gene', 'S1'], ['TP53', 2]));
    const { data } = await readFile({ files: ['GSE900_a.txt', 'GSE950_a.txt'] });
    expect(data.sampleMatch?.matched).toEqual([
      { column: 'S1', gsm: 'GSM901', title: 'S1' },
      { column: 'S1', gsm: 'GSM951', title: 'S1' },
    ]);
  });
});

describe('a file whose columns differ', () => {
  it('is named with its columns, and its rows are left out', async () => {
    serveThree();
    serveFile(ncbi, THREE, tsv(['Gene', 'chr', 'CA03'], ['TP53', 'chr17', 3]));
    const { data, rows } = await readFile({ files: [THREE, ONE, TWO] });
    expect(outcomesOf(data)).toEqual([
      [ONE, 'read'],
      [TWO, 'read'],
      [THREE, 'columns_differ'],
    ]);
    const reason = 'Its columns are not those of the files read. It has 3: "Gene", "chr", "CA03".';
    expect(data.files[2]).toMatchObject({ gsm: 'GSM903', rows: 1, reason });
    expect(rows(THREE)[0]).toContain(reason);
    expect(data).toMatchObject({ totalRows: 4, matchedRows: 4 });
    expect(data.notice).toBe(
      'Files whose columns differ from the others: 1. Their rows are left out; read them in another call.',
    );
  });

  it('is quoted with ten columns at most', async () => {
    serveThree();
    const wide = Array.from({ length: 12 }, (_, n) => `c${n + 1}`);
    serveFile(
      ncbi,
      THREE,
      tsv(
        wide,
        wide.map((_, n) => n),
      ),
    );
    const { data } = await readFile({ files: [ONE, TWO, THREE] });
    expect(data.files[2]?.reason).toMatch(/^.*It has 12: "c1", .*"c10", and 2 more\.$/);
  });
});

describe('a file that fails beside others', () => {
  it('leaves the rest of the answer whole, and its entry says why', async () => {
    serveThree();
    ncbi.missing(filePath(TWO));
    const { data, rows } = await readFile({ files: ['mine.csv', ONE, TWO, 'GSM903_a.CEL.gz'] });
    expect(outcomesOf(data)).toEqual([
      [ONE, 'read'],
      ['mine.csv', 'failed'],
      [TWO, 'not_found'],
      ['GSM903_a.CEL.gz', 'unsupported_format'],
    ]);
    expect(data.rows).toEqual([
      ['TP53', '1'],
      ['ACTB', '100'],
    ]);
    expect(data.files[1]).toEqual({
      name: 'mine.csv',
      outcome: 'failed',
      reason: '"mine.csv" is not the name or URL of a supplementary file of a study or sample.',
    });
    expect(rows('GSM903_a.CEL.gz')[0]).toContain('This is a raw array file, not a table.');
    expect(data.notice).toBe('Files not read: 3. The entry of each in files says why.');
    expect(data.gaps).toEqual([]);
  });

  it('may fit in a call of its own when it is too large beside them', async () => {
    serveThree();
    const headers = { 'content-length': String(100 * 2 ** 20) };
    serveFile(ncbi, TWO, tsv(['Gene', 'CA02'], ['TP53', 2]), { headers });
    const { data } = await readFile({ files: [ONE, TWO] });
    expect(outcomesOf(data)).toEqual([
      [ONE, 'read'],
      [TWO, 'too_large'],
    ]);
    expect(data.notice).toBe(
      'Files not read: 1. The entry of each in files says why. A file that is too_large beside others can fit in a call of its own.',
    );
  });

  it('is a gap when NCBI did not deliver it, and not a fault of the file', async () => {
    serveThree();
    ncbi.file(filePath(TWO), status(503));
    const { data } = await readFile({ files: [ONE, TWO] });
    expect(outcomesOf(data)).toEqual([[ONE, 'read']]);
    expect(data.gaps).toEqual([{ part: TWO, reason: expect.stringContaining('HTTP status 503') }]);
  });

  it('is an outage of the call when no other file was read, whatever became of the rest', async () => {
    serveThree();
    ncbi.missing(filePath(ONE));
    ncbi.file(filePath(TWO), status(503));
    const answer = await readFile({ files: [ONE, TWO] });
    const hint = 'Repeat the same call in a minute.';
    expectFailure(answer, JsonRpcErrorCode.ServiceUnavailable, 'upstream_unavailable', hint);
  });
});

describe('files left for another call', () => {
  it('are those past the first 50, by the names they were given', async () => {
    const count = 52;
    const samples = Array.from({ length: count }, (_, n) => ({ gsm: `GSM${901 + n}` }));
    serveStudies(ncbi, { gse: 'GSE900', samples });
    const files = samples.map(({ gsm }) => `${gsm}_a.txt.gz`);
    for (const [n, file] of files.entries()) {
      serveFile(ncbi, file, tsv(['Gene', 'count'], ['TP53', n]));
    }
    const { data, text } = await readFile({ files, limit: 1000 });
    expect(data.rows).toHaveLength(50);
    expect(data.deferred).toEqual(['GSM951_a.txt.gz', 'GSM952_a.txt.gz']);
    expect(data.notice).toBe(
      'Files left for another call: 2, in deferred. One call reads at most 50, and fewer when they are slow to arrive.',
    );
    expect(text).toContain('Not read in this call: `GSM951_a.txt.gz`, `GSM952_a.txt.gz`');
  });

  it('are those that no 20 seconds are left for', async () => {
    serveThree();
    const slow: Reply = async () => {
      await new Promise((resolve) => setTimeout(resolve, 31_000));
      return new Response(gz(tsv(['Gene', 'CA01'], ['TP53', 1])));
    };
    ncbi.file(filePath(ONE), slow);
    const url = `https://ftp.ncbi.nlm.nih.gov/geo/${filePath(TWO)}`;
    const answer = callTool(readFileTool, { files: [ONE, url, THREE] });
    await clock.advance(31_000);
    const { data } = await clock.settle(answer);
    expect(outcomesOf(data)).toEqual([[ONE, 'read']]);
    // As the caller named them, to pass again.
    expect(data.deferred).toEqual([url, THREE]);
    expect(data.rows).toEqual([['TP53', '1']]);
  });

  it('are not a way around the end of the call', async () => {
    serveThree();
    ncbi.file(filePath(ONE), stalled);
    const answer = callTool(readFileTool, { files: [ONE, TWO] });
    await clock.advance(50_000);
    const failed = await clock.settle(answer);
    expectFailure(failed, JsonRpcErrorCode.Timeout, 'call_timed_out', 'fewer files');
  });
});

describe('workbooks and text files together', () => {
  it('stack, and the notice names the workbook with more sheets', async () => {
    serveThree();
    serveFile(
      ncbi,
      'GSM902_CA02.xlsx',
      await xlsx({
        Counts: [
          ['Gene', 'CA02'],
          ['TP53', 2],
        ],
        Notes: [['by hand']],
      }),
    );
    const { data } = await readFile({ files: [ONE, 'GSM902_CA02.xlsx'], sheet: 'counts' });
    expect(data.rows).toEqual([
      [ONE, 'GSM901', 'TP53', '1'],
      [ONE, 'GSM901', 'ACTB', '100'],
      // A workbook's number is a number, and a text file's is as written.
      ['GSM902_CA02.xlsx', 'GSM902', 'TP53', 2],
    ]);
    expect(data.notice).toBe(
      'The workbook GSM902_CA02.xlsx has 2 sheets; this is Counts. sheet was not used where a file is text and not a workbook.',
    );
  });
});
