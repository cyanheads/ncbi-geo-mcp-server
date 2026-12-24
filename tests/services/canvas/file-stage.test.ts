/**
 * @fileoverview Tests for loading submitters' files into DuckDB, from the file on NCBI's server to rows of SQL.
 * @module tests/services/canvas/file-stage.test
 */

import { describe, expect, it } from 'vitest';
import { tableRecords } from '@/services/canvas/table-metadata.js';
import type { OpenTable, RemoteFile, SampleMatch, TableSelection } from '@/services/ncbi/types.js';
import { useCanvas } from '../../helpers/canvas.js';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixture, gz, lines } from '../../helpers/fixtures.js';
import { useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';
import { sampleOf, sheetOf } from '../../helpers/staged-data.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();
const canvas = useCanvas();

/** Opens a file of GSE1, or of one of its samples when the name starts with one, through the server's own reader. */
async function open(name: string, body: string | Uint8Array): Promise<OpenTable> {
  const gsm = /^GSM\d+/.exec(name)?.[0];
  const path = gsm ? `samples/GSMnnn/${gsm}/suppl/${name}` : `series/GSEnnn/GSE1/suppl/${name}`;
  ncbi.file(path, gz(body), { modified: 'Sat, 06 May 2023 12:00:00 GMT' });
  const file: RemoteFile = {
    name,
    type: 'TXT',
    level: gsm ? 'sample' : 'study',
    origin: 'submitter',
    url: `https://ftp.ncbi.nlm.nih.gov/geo/${path}`,
    ...(gsm && { gsm }),
  };
  return await clock.settle(services.tables.open(file, {}, testContext()));
}

/** A canvas, and a function that stages files on it, each time as another call of the same caller. */
async function newCanvas() {
  const ctx = testContext({ toolName: 'ncbigeo_read_file' });
  const { canvasId } = await services.staging.open(undefined, ctx);
  const stage = async (
    tables: OpenTable[],
    selection: TableSelection = {},
    match?: SampleMatch,
    { withSamples = false } = {},
  ) => {
    const call = laterCall(ctx, { toolName: 'ncbigeo_read_file' });
    const target = {
      canvasId,
      tables: [] as { name: string; rows: number }[],
      replaced: [] as string[],
    };
    if (withSamples) {
      const sheet = sheetOf([sampleOf('GSM1'), sampleOf('GSM2')]);
      await services.staging.samples(sheet, undefined, target as never, call);
    }
    const before = target.tables.length;
    await services.staging.file(tables, match, selection, target as never, call);
    const [table = '', columns = ''] = target.tables.slice(before).map(({ name }) => name);
    return { table, columns, replaced: target.replaced, rows: target.tables[before]?.rows };
  };
  const rows = (sql: string) => canvas.rows({ canvasId }, sql);
  const record = async (name: string) => (await tableRecords(canvasId, [name], ctx)).get(name);
  return { canvasId, record, rows, stage };
}

const odd = lines(
  'Gene ID\tend\tEnd\tconstructor\t1st note',
  'TP53\t1.5\tInf\ta\tx',
  'MDM2\tNA\t-2\t\ty',
  'ACTB\t2e3\t0\t3\tz',
);

describe('one file', () => {
  it('is a table of its rows, and a table that says what each column is', async () => {
    const table = await open('GSE1_x.txt.gz', odd);
    const match: SampleMatch = {
      matched: [{ column: 'end', gsm: 'GSM1', title: 'one', measure: 'count' }],
      unmatchedColumns: ['End'],
      unmatchedSamples: [],
    };
    const { stage, rows, record } = await newCanvas();
    const staged = await stage([table], {}, match);
    expect(staged).toEqual({ table: 'gse1_x', columns: 'gse1_x_columns', replaced: [], rows: 3 });
    expect(await rows('SELECT * FROM gse1_x')).toEqual([
      { gene_id: 'TP53', c_end: 1.5, c_end_2: null, constructor: 'a', c_1st_note: 'x' },
      {
        gene_id: 'MDM2',
        c_end: null,
        c_end_2: -2,
        // An empty cell of a text column, as it is in the file.
        constructor: '',
        c_1st_note: 'y',
      },
      { gene_id: 'ACTB', c_end: 2000, c_end_2: 0, constructor: '3', c_1st_note: 'z' },
    ]);
    const [id, first, second] = await rows('SELECT * FROM gse1_x_columns');
    expect(id).toEqual({
      column_name: 'gene_id',
      header: 'Gene ID',
      role: 'identifier',
      gsm: null,
      measure: null,
      sum: null,
    });
    expect(first).toMatchObject({
      column_name: 'c_end',
      header: 'end',
      gsm: 'GSM1',
      measure: 'count',
      sum: 2001.5,
    });
    expect(second).toMatchObject({ column_name: 'c_end_2', header: 'End', gsm: null, sum: -2 });
    expect(await record('gse1_x')).toEqual({
      identity: expect.any(String),
      kind: 'table',
      labels: [
        ['gene_id', 'Gene ID'],
        ['c_end', 'end'],
        ['c_end_2', 'End'],
        ['constructor', 'constructor'],
        ['c_1st_note', '1st note'],
      ],
      sourceTool: 'ncbigeo_read_file',
      study: 'GSE1',
      sourceFile: 'GSE1_x.txt.gz',
      sourceUrl: 'https://ftp.ncbi.nlm.nih.gov/geo/series/GSEnnn/GSE1/suppl/GSE1_x.txt.gz',
      sourceDate: '2023-05-06',
      size: {
        columnCount: 5,
        otherChars: 0,
        rowCount: 3,
        texts: [
          ['gene_id', 4],
          ['constructor', 1],
          ['c_1st_note', 1],
        ],
      },
    });
  });

  it('keeps both columns of a repeated header, as a real file has', async () => {
    const table = await open('GSE1_RNAseq.txt.gz', fixture('files/GSE207704_CLDN4_RNAseq.txt'));
    const { stage, rows } = await newCanvas();
    await stage([table]);
    const read =
      "SELECT gene_id, gene_id_2, mcf7_wt_fpkm_fpkm FROM gse1_rnaseq WHERE gene_short_name = 'ISG15'";
    expect(await rows(read)).toEqual([
      {
        gene_id: 'XLOC_000005',
        gene_id_2: 9636,
        mcf7_wt_fpkm_fpkm: 40.0522,
      },
    ]);
  });

  it("is its sample's in every column but the identifiers, when it is the file of one sample", async () => {
    const table = await open('GSM1_CA01.txt.gz', lines('Gene\tCA01', 'TP53\t1', 'ACTB\t4'));
    const { stage, rows } = await newCanvas();
    await stage([table]);
    expect(await rows('SELECT column_name, gsm, sum FROM gsm1_ca01_columns')).toEqual([
      { column_name: 'gene', gsm: null, sum: null },
      { column_name: 'ca01', gsm: 'GSM1', sum: 5 },
    ]);
  });
});

describe('a part of a file', () => {
  const genes = lines(
    'symbol\tensembl\tentrez\tS1\tS2',
    'TP53\tENSG00000141510.18\t7157\t1\t10',
    'MDM2;TP53\tENSG00000135679.22\t4193\t2\t20',
    'ACTB\tENSG00000075624\t60\t3\t7157',
    'TP53BP1\tENSG00000067369\t7158\t4\t40',
  );

  const symbolsIn = async (selection: TableSelection) => {
    const { stage, rows } = await newCanvas();
    const { table } = await stage([await open('GSE1_x.txt.gz', genes)], selection);
    return (await rows(`SELECT symbol FROM ${table}`)).map(({ symbol }) => symbol);
  };

  it.each([
    ['a symbol, whole, also among several', { tokens: new Set(['tp53']) }, ['TP53', 'MDM2;TP53']],
    ['an Ensembl ID without its version', { tokens: new Set(['ensg00000135679']) }, ['MDM2;TP53']],
    ['text anywhere in a row', { contains: 'Tp53' }, ['TP53', 'MDM2;TP53', 'TP53BP1']],
    ['both', { contains: 'mdm', tokens: new Set(['tp53']) }, ['MDM2;TP53']],
    ['nothing there', { contains: 'zzz' }, []],
  ] as [string, TableSelection, string[]][])(
    'holds the rows with %s',
    async (_what, selection, expected) => {
      expect(await symbolsIn(selection)).toEqual(expected);
    },
  );

  it('has names of its own, the same for one selection, and leaves the whole file in place', async () => {
    const table = await open('GSE1_x.txt.gz', genes);
    const { stage, rows, record } = await newCanvas();
    await stage([table]);
    const columns = await stage([table], { columns: ['S2', 'symbol'] });
    const same = await stage([table], { columns: ['symbol', 'S2'] });
    const others = [
      await stage([table], { contains: 'tp53' }),
      await stage([table], { sheet: 'tp53' }),
      await stage([table], { headerRow: 1 }),
      await stage([table], { tokens: new Set(['tp53']) }),
    ];
    expect(columns.table).toMatch(/^gse1_x_[0-9a-f]{6}$/);
    expect(columns.columns).toBe(`${columns.table}_columns`);
    expect(same.replaced).toEqual([columns.table, columns.columns]);
    expect(new Set([columns, ...others].map(({ table }) => table)).size).toBe(5);
    expect(await rows(`SELECT * FROM ${columns.table} LIMIT 1`)).toEqual([
      { symbol: 'TP53', s2: 10 },
    ]);
    // The sum is of the whole file, whatever was loaded of it.
    const sums = await rows(
      `SELECT column_name, sum FROM ${others[0]?.columns} WHERE header = 'S1'`,
    );
    expect(sums).toEqual([{ column_name: 's1', sum: 10 }]);
    expect(await rows('SELECT count(*)::INT AS n FROM gse1_x')).toEqual([{ n: 4 }]);
    expect(await record(columns.table)).toMatchObject({ narrowedBy: '2 of 5 columns' });
    expect(await record(others[0]?.table ?? '')).toMatchObject({
      narrowedBy: 'rows containing "tp53"',
    });
  });

  it('gives a column the same name however few are loaded', async () => {
    const { stage, rows } = await newCanvas();
    const { table } = await stage([await open('GSE1_x.txt.gz', odd)], { columns: ['End'] });
    expect(await rows(`SELECT * FROM ${table} LIMIT 1 OFFSET 1`)).toEqual([{ c_end_2: -2 }]);
  });
});

describe('names that meet', () => {
  it('keeps two files apart whose names differ only in what a table name drops', async () => {
    const txt = await open('GSE1_x.txt.gz', lines('gene\ta', 'TP53\t1'));
    const csv = await open('GSE1_x.csv.gz', lines('gene,a', 'TP53,2'));
    const { stage, rows } = await newCanvas();
    const first = await stage([txt]);
    const second = await stage([csv]);
    const again = await stage([csv]);
    expect(first.table).toBe('gse1_x');
    expect(second).toMatchObject({
      table: expect.stringMatching(/^gse1_x_[0-9a-f]{6}$/),
      replaced: [],
    });
    expect(again).toMatchObject({
      table: second.table,
      replaced: [second.table, second.columns],
    });
    expect(await rows('SELECT a FROM gse1_x')).toEqual([{ a: 1 }]);
    expect(await rows(`SELECT a FROM ${second.table}`)).toEqual([{ a: 2 }]);
  });

  it("does not take the name of another file's table of columns", async () => {
    const plain = await open('GSE1_x.txt.gz', lines('gene\ta', 'TP53\t1'));
    const columns = await open('GSE1_x_columns.txt.gz', lines('gene\ta', 'TP53\t1'));
    const { stage, rows } = await newCanvas();
    await stage([plain]);
    expect((await stage([columns])).table).toMatch(/^gse1_x_columns_[0-9a-f]{6}$/);
    expect(await rows('SELECT header FROM gse1_x_columns')).toEqual([
      { header: 'gene' },
      { header: 'a' },
    ]);
  });
});

describe('stacked files', () => {
  const sampleFile = (gsm: string, header: string, value: string) =>
    open(`${gsm}_${header}.txt.gz`, lines(`Gene\t${header}`, `TP53\t${value}`, 'ACTB\t2'));

  it('are one table with the file and sample of each row, and no sums', async () => {
    const files = [await sampleFile('GSM1', 'CA01', '1'), await sampleFile('GSM2', 'CA02', '5')];
    const { stage, rows, record } = await newCanvas();
    const { table, columns } = await stage(files, {}, undefined, { withSamples: true });
    // The study comes from the samples staged by the same call.
    expect(table).toMatch(/^gse1_files_[0-9a-f]{6}$/);
    expect(await rows(`SELECT * FROM ${table} WHERE gene = 'TP53' ORDER BY gsm`)).toEqual([
      { file: 'GSM1_CA01.txt.gz', gsm: 'GSM1', gene: 'TP53', value: 1 },
      { file: 'GSM2_CA02.txt.gz', gsm: 'GSM2', gene: 'TP53', value: 5 },
    ]);
    expect(await rows(`SELECT * FROM ${columns}`)).toEqual([
      {
        column_name: 'gene',
        header: 'Gene',
        role: 'identifier',
        gsm: null,
        measure: null,
        sum: null,
      },
      expect.objectContaining({ column_name: 'value', header: null, gsm: null, sum: null }),
    ]);
    const kept = await record(table);
    expect(kept).toMatchObject({ study: 'GSE1', sourceDate: '2023-05-06' });
    expect(kept).not.toHaveProperty('sourceFile');
    expect(kept).not.toHaveProperty('sourceUrl');
  });

  it('are the same table in another order, and carry no study when none is known', async () => {
    const files = [await sampleFile('GSM1', 'CA01', '1'), await sampleFile('GSM2', 'CA02', '5')];
    const { stage } = await newCanvas();
    const first = await stage(files);
    const again = await stage([...files].reverse());
    expect(first.table).toMatch(/^files_[0-9a-f]{6}$/);
    expect(again).toMatchObject({ table: first.table, replaced: [first.table, first.columns] });
  });

  it('hold text where one file has text and another has numbers', async () => {
    const files = [await sampleFile('GSM1', 'v', '1'), await sampleFile('GSM2', 'v', 'high')];
    const { stage, rows } = await newCanvas();
    const { table } = await stage(files);
    expect(await rows(`SELECT gsm, v FROM ${table} WHERE gene = 'TP53' ORDER BY gsm`)).toEqual([
      { gsm: 'GSM1', v: '1' },
      { gsm: 'GSM2', v: 'high' },
    ]);
  });

  it('move a column of their own called file or gsm out of the way', async () => {
    const text = (n: number) => lines('gene\tfile\tgsm', `TP53\tf${n}\tg${n}`);
    const files = [await open('GSM1_a.txt.gz', text(1)), await open('GSM2_b.txt.gz', text(2))];
    const { stage, rows } = await newCanvas();
    const { table } = await stage(files);
    expect(await rows(`SELECT * FROM ${table} ORDER BY gsm LIMIT 1`)).toEqual([
      { file: 'GSM1_a.txt.gz', gsm: 'GSM1', gene: 'TP53', file_2: 'f1', gsm_2: 'g1' },
    ]);
  });
});

it('refuses text in a column read as numbers, and keeps the table that was there', async () => {
  const table = await open('GSE1_x.txt.gz', lines('gene\ta', 'TP53\t1'));
  const { stage, rows } = await newCanvas();
  await stage([table]);
  const changed: OpenTable = {
    ...table,
    async *rows() {
      yield ['TP53', '2'];
      yield ['MDM2', 'high'];
    },
  };
  expect(await outcome(stage([changed]))).toMatchObject({
    message: expect.stringContaining('holds a cell of text'),
  });
  expect(await rows('SELECT * FROM gse1_x')).toEqual([{ gene: 'TP53', a: 1 }]);
});
