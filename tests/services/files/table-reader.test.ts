/**
 * @fileoverview Tests for opening a submitter's table, from the file on NCBI's server to its columns, sums, and rows.
 * @module tests/services/files/table-reader.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { matchTable } from '@/services/files/column-match.js';
import type { OpenTable, RemoteFile } from '@/services/ncbi/types.js';
import { laterCall, outcome, take, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixture, gz, lines } from '../../helpers/fixtures.js';
import {
  brokenOff,
  type FileOptions,
  type Reply,
  stalled,
  status,
  useNcbi,
} from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';
import { sampleOf, sheetOf } from '../../helpers/staged-data.js';
import { xls, xlsx } from '../../helpers/workbooks.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

const MB = 2 ** 20;

interface Opening {
  ctx?: Context;
  file?: Partial<RemoteFile>;
  headerRow?: number;
  served?: FileOptions;
  sheet?: string;
}

const folderOf = (name: string) => {
  const gsm = /^GSM\d+/.exec(name)?.[0];
  return gsm ? `samples/GSMnnn/${gsm}/suppl/` : 'series/GSEnnn/GSE1/suppl/';
};

/** Reads a file GEO already has, or fails as the reader does. */
function read(name: string, { ctx = testContext(), file = {}, ...options }: Opening = {}) {
  const asked: RemoteFile = { name, type: 'TXT', level: 'study', origin: 'submitter', ...file };
  return clock.settle(services.tables.open(asked, options, ctx));
}

type Content = Parameters<typeof ncbi.file>[1];

/** Puts a file of GSE1, or of one of its samples, on the server and opens it. */
function open(body: Content, { served, ...options }: Opening = {}, name = 'GSE1_table.txt') {
  ncbi.file(`${folderOf(name)}${name}`, body, served);
  return read(name, options);
}

const names = ({ columns }: OpenTable) => columns.map(({ name }) => name);
const roles = ({ columns }: OpenTable) =>
  columns.map(({ role, idType }) => (idType ? `${role}:${idType}` : role));
const sums = ({ columns }: OpenTable) => columns.map(({ sum }) => sum);
const rowsOf = (table: OpenTable) => take(table.rows());

const table = (count: number, row: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => row(index));

describe('a real table', () => {
  it('of counts, in a CSV with a byte-order mark', async () => {
    const opened = await open(fixture('files/GSE164073_counts.csv'));
    expect(opened).toMatchObject({ delimiter: ',', headerRow: 1, rowCount: 5, preamble: [] });
    expect(opened.columns[0]).toEqual({
      name: 'Gene',
      type: 'text',
      role: 'identifier',
      idType: 'symbol',
      examples: ['A1BG', 'A1BG-AS1', 'A1CF'],
      missing: 0,
    });
    expect(opened.columns[1]).toEqual({
      name: 'MW1_cornea_mock_1',
      type: 'number',
      role: 'number',
      missing: 0,
      sum: 646,
    });
    expect(sums(opened)).toEqual([undefined, 646, 697, 629, 470, 511, 500]);
    expect((await rowsOf(opened))[2]).toEqual(['A1CF', '0', '0', '0', '0', '0', '0']);
  });

  it('of counts by Ensembl ID', async () => {
    const opened = await open(fixture('files/GSE249301_CountMatrix.txt'));
    expect(roles(opened).slice(0, 2)).toEqual(['identifier:ensembl', 'number']);
    expect(sums(opened).slice(1)).toEqual([2707, 1850, 1809, 1864, 2528, 2187]);
  });

  it('whose column of row names has no header', async () => {
    const opened = await open(fixture('files/GSE272731_counts.txt'));
    expect(names(opened).slice(0, 2)).toEqual(['row_id', '0point1-uM-dist-sample-1']);
    expect([...opened.unclearNames]).toEqual(['row_id']);
    // AMEX60DD000001 is no identifier the server can look a gene up by.
    expect(opened.columns[0]).toMatchObject({ role: 'identifier', idType: 'other' });
    expect(opened.columns[1]?.sum).toBeCloseTo(46.56, 10);
    expect(opened.columns[15]?.sum).toBeCloseTo(37.69, 10);
  });

  it('from featureCounts, under its comment line', async () => {
    const opened = await open(fixture('files/featurecounts.txt'));
    expect(opened).toMatchObject({ headerRow: 2, rowCount: 4 });
    expect(opened.preamble).toEqual([
      expect.stringMatching(/^# Program:featureCounts v2\.0\.0; Command:/),
    ]);
    expect(names(opened).slice(5, 8)).toEqual(['Length', 'WT1', 'WT2']);
    expect(sums(opened).slice(5)).toEqual([7754, 0, 0, 0, 2, 21, 0]);
    // Three genes of one exon and one of seven.
    expect(opened.columns[2]).toMatchObject({
      name: 'Start',
      type: 'text',
      textCells: {
        count: 1,
        examples: ['3205901;3206523;3213439;3213609;3214482;3421702;3670552'],
      },
    });
  });

  it('of peaks from MACS, under 27 lines of settings', async () => {
    const opened = await open(fixture('files/macs-peaks.txt'));
    expect(opened).toMatchObject({ headerRow: 28, rowCount: 1 });
    // The empty line is left out.
    expect(opened.preamble).toHaveLength(26);
    expect(opened.columns.map(({ name, role }) => [name, role])).toEqual([
      ['chr', 'identifier'],
      ['start', 'number'],
      ['end', 'number'],
      ['length', 'number'],
      ['abs_summit', 'number'],
      ['pileup', 'number'],
      ['-log10(pvalue)', 'statistic'],
      ['fold_enrichment', 'number'],
      ['-log10(qvalue)', 'statistic'],
      ['name', 'text'],
    ]);
  });

  it('from Cufflinks, with commas in quotes and two columns of one name', async () => {
    const opened = await open(fixture('files/GSE207704_CLDN4_RNAseq.txt'));
    expect(names(opened)).toEqual([
      'tracking_id',
      'gene_id',
      'gene_short_name',
      'tss_id',
      'locus',
      'MCF7_CLDN4KO_FPKM (fpkm)',
      'MCF7_WT_FPKM (fpkm)',
      'T47D_CLDN4KO_FPKM (fpkm)',
      'T47D_WT_FPKM (fpkm)',
      'refseq',
      'gene_id_2',
    ]);
    expect([...opened.unclearNames]).toEqual(['gene_id', 'gene_id_2']);
    expect(opened.columns[2]).toMatchObject({ role: 'identifier', idType: 'symbol' });
    expect(opened.columns[5]?.sum).toBeCloseTo(61.23314, 10);
    const [first] = await rowsOf(opened);
    expect(first?.slice(2, 5)).toEqual(['LINC01128', 'TSS1,TSS2,TSS3,TSS4', 'chr1:855170-855604']);
  });
});

describe('a table under sample accessions', () => {
  it('gives every column of a sample to it', async () => {
    const opened = await open(
      lines(
        '\tGSM11\t\tGSM12\t',
        'ID_REF\tSAMPLE 1\tDetection Pval\tSAMPLE 2\tDetection Pval',
        'ILMN_1343048\t65.2\t0.01\t70.1\t0.02',
        'ILMN_1343049\t12.1\t0.5\t11.9\t0.6',
      ),
    );
    expect(opened).toMatchObject({ headerRow: 2, rowCount: 2 });
    const sheet = sheetOf([sampleOf('GSM11', { title: 'WT' }), sampleOf('GSM12', { title: 'KO' })]);
    const { match } = matchTable(opened, sheet);
    expect(match.matched.map(({ column, gsm, measure }) => [column, gsm, measure])).toEqual([
      ['GSM11 SAMPLE 1', 'GSM11', undefined],
      ['GSM11 Detection Pval', 'GSM11', 'detection pval'],
      ['GSM12 SAMPLE 2', 'GSM12', undefined],
      ['GSM12 Detection Pval', 'GSM12', 'detection pval'],
    ]);
    expect(match.unmatchedColumns).toEqual([]);
  });
});

describe('a header that repeats', () => {
  it('keeps its Gene IDs an identifier, and never sums them', async () => {
    const opened = await open(fixture('files/GSE207704_CLDN4_RNAseq.txt'));
    expect(opened.columns[10]).toEqual({
      name: 'gene_id_2',
      type: 'number',
      role: 'identifier',
      idType: 'gene_id',
      examples: ['643837', '148398', '339451'],
      missing: 0,
    });
  });

  // Illumina tables repeat this header.
  it('keeps each of its p-value columns a statistic', async () => {
    const opened = await open(
      lines(
        'ID_REF\tSAMPLE 1\tDetection Pval\tSAMPLE 2\tDetection Pval',
        'ILMN_1343048\t65.2\t0.01\t70.1\t0.02',
        'ILMN_1343049\t12.1\t0.5\t11.9\t0.6',
      ),
    );
    expect(roles(opened)).toEqual([
      'identifier:other',
      'number',
      'statistic',
      'number',
      'statistic',
    ]);
  });
});

describe('what the file is', () => {
  const TEXT = lines('Gene\tS1', 'TP53\t5');
  const EXPECTED = [['TP53', '5']];

  it('is read gzipped or not, and dated by the server', async () => {
    const plain = await open(TEXT);
    expect(await rowsOf(plain)).toEqual(EXPECTED);
    const bytes = gz(TEXT);
    const packed = await open(
      bytes,
      {
        file: { type: 'TXT', sizeBytes: 1024, sizeIsRounded: true, date: '2020-01-01' },
        served: { modified: 'Sat, 06 May 2023 12:00:00 GMT' },
      },
      'GSE1_table.txt.gz',
    );
    expect(await rowsOf(packed)).toEqual(EXPECTED);
    expect(packed.file).toEqual({
      name: 'GSE1_table.txt.gz',
      type: 'TXT',
      level: 'study',
      origin: 'submitter',
      url: 'https://ftp.ncbi.nlm.nih.gov/geo/series/GSEnnn/GSE1/suppl/GSE1_table.txt.gz',
      sizeBytes: bytes.length,
      date: '2023-05-06',
    });
  });

  it('names the sample it belongs to', async () => {
    const opened = await open(TEXT, { file: { level: 'sample' } }, 'GSM12_a.txt');
    expect(opened.file).toMatchObject({ gsm: 'GSM12', level: 'sample' });
  });

  it('is told by its first bytes and not by its name', async () => {
    const sheets = {
      Counts: [
        ['Gene', 'S1'],
        ['TP53', 5],
      ],
    };
    const workbook = { sheet: 'Counts', sheets: ['Counts'], headerRow: 1, rowCount: 1 };
    // A workbook named as text, one packed again, an old one, and text named as a workbook.
    expect(await open(await xlsx(sheets), {}, 'GSE1_a.txt')).toMatchObject(workbook);
    expect(await open(gz(await xlsx(sheets)), {}, 'GSE1_a.xlsx.gz')).toMatchObject(workbook);
    expect(await open(xls(sheets), {}, 'GSE1_a.xls')).toMatchObject(workbook);
    const text = await open(gz(TEXT), {}, 'GSE1_b.xls.gz');
    expect(text).toMatchObject({ delimiter: '\t', rowCount: 1 });
    expect(text).not.toHaveProperty('sheet');
  });

  it('can be UTF-16', async () => {
    const mark = String.fromCodePoint(0xfeff);
    const opened = await open(gz(Buffer.from(`${mark}Gene\tS1\r\ngé\t2\r\n`, 'utf16le')));
    expect(await rowsOf(opened)).toEqual([['gé', '2']]);
  });

  it('is Windows-1252 throughout when its last line is not UTF-8', async () => {
    const start = lines('Gene\tDose\tS1', 'é\tnone\t1', ...table(20_000, (n) => `g${n}\tnone\t1`));
    const bytes = Buffer.concat([Buffer.from(start), Buffer.from('x\t5 \u00b5M\t5\n', 'latin1')]);
    const opened = await open(gz(bytes));
    expect(opened).toMatchObject({ rowCount: 20_002, columns: [{}, {}, { sum: 20_006 }] });
    const rows = await rowsOf(opened);
    expect(rows.at(-1)).toEqual(['x', '5 µM', '5']);
    // Read by the same rule, the two bytes of the first é are two characters.
    expect(rows[0]?.[0]).toBe('Ã©');
  });
});

describe('the rows', () => {
  it('come again on each call, without another request', async () => {
    const opened = await open(gz(lines('Gene,S1', ...table(5000, (n) => `g${n},${n}`))), {
      served: { chunkBytes: 700 },
    });
    expect(opened.rowCount).toBe(5000);
    const rows = await rowsOf(opened);
    expect(rows).toHaveLength(5000);
    expect(rows.at(-1)).toEqual(['g4999', '4999']);
    expect(await rowsOf(opened)).toEqual(rows);
    expect(await take(opened.rows(), 2)).toEqual([
      ['g0', '0'],
      ['g1', '1'],
    ]);
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('have a cell for each column, with null where a row is short', async () => {
    const opened = await open('Gene\tS1\tS2\ng1\t1\ng2\t3\t4\ng3\t\t\n');
    expect(await rowsOf(opened)).toEqual([
      ['g1', '1', null],
      ['g2', '3', '4'],
      ['g3', '', ''],
    ]);
    expect(opened.columns.slice(1)).toMatchObject([
      { missing: 1, sum: 4 },
      { missing: 2, sum: 4 },
    ]);
  });

  it('that are longer than the header get columns of their own', async () => {
    const opened = await open('Gene\tS1\tS2\ng1\t1\t2\ng2\t3\t4\t5\ng3\t6\t7\n');
    expect(names(opened)).toEqual(['Gene', 'S1', 'S2', 'column_4']);
    expect(opened.columns[3]).toMatchObject({ missing: 2, sum: 5 });
  });

  it('that all end in a delimiter get no column for it', async () => {
    const opened = await open('Gene\tS1\ng1\t1\t\ng2\t3\t\n');
    expect(names(opened)).toEqual(['Gene', 'S1']);
    expect(await rowsOf(opened)).toEqual([
      ['g1', '1'],
      ['g2', '3'],
    ]);
  });

  it('do not include the end marker of a SOFT table, nor count it', async () => {
    const opened = await open(
      '!Sample_table_begin\nID_REF\tVALUE\n1007_s_at\t5\n1053_at\t6\n!Sample_table_end\n',
    );
    expect(opened).toMatchObject({ rowCount: 2, preamble: ['!Sample_table_begin'] });
    expect(opened.columns).toMatchObject([
      { name: 'ID_REF', missing: 0 },
      { name: 'VALUE', missing: 0, sum: 11 },
    ]);
    expect(await rowsOf(opened)).toEqual([
      ['1007_s_at', '5'],
      ['1053_at', '6'],
    ]);
  });

  it('are none under a header alone', async () => {
    const opened = await open('Gene\tS1\n');
    expect(opened).toMatchObject({ headerRow: 1, rowCount: 0 });
    expect(names(opened)).toEqual(['Gene', 'S1']);
    expect(await rowsOf(opened)).toEqual([]);
  });

  it('keep the numbers of a workbook as numbers', async () => {
    const opened = await open(
      await xlsx({
        a: [
          ['Gene', 'S1', 'Note'],
          ['TP53', 1.5, 'ok'],
          ['BRCA1', null, 7],
        ],
      }),
    );
    expect(await rowsOf(opened)).toEqual([
      ['TP53', 1.5, 'ok'],
      ['BRCA1', null, 7],
    ]);
    expect(opened.columns[1]).toMatchObject({ type: 'number', missing: 1, sum: 1.5 });
  });
});

describe('the columns, settled by every row', () => {
  it('are text for one word in the last of 5,000 rows, which is told', async () => {
    const opened = await open(
      lines('Gene,S1,S2', ...table(5000, (n) => `g${n},${n},1`), 'gx,Undetermined,1'),
    );
    expect(opened.columns[1]).toEqual({
      name: 'S1',
      type: 'text',
      role: 'text',
      missing: 0,
      textCells: { count: 1, examples: ['Undetermined'] },
    });
    expect(opened.columns[2]).toMatchObject({ type: 'number', sum: 5001 });
  });

  it('count infinite cells of number columns alone', async () => {
    const opened = await open('Gene\tS1\tNote\ng1\tInf\tInf\ng2\t-Inf\tx\ng3\t2\ty\n');
    expect(opened.infiniteCells).toBe(2);
    expect(opened.columns[1]).toMatchObject({ type: 'number', missing: 2, sum: 2 });
  });

  it('warn of identifiers that look like dates, over the whole file', async () => {
    const opened = await open(
      lines('Gene\tS1', ...table(3000, (n) => `GENE${n}\t42430`), '2-Sep\t1', '42430\t1'),
    );
    expect(opened.identifierWarnings).toEqual({ count: 2, examples: ['2-Sep', '42430'] });
    expect(await open('Gene\tS1\nTP53\t42430\n')).not.toHaveProperty('identifierWarnings');
  });

  it('are those of BED for a .bed file without a header', async () => {
    const opened = await open(
      'track name=x\nchr1\t1\t9\tp1\t5\t+\nchr2\t1\t9\tp2\t6\t-\n',
      {},
      'GSE1_peaks.bed',
    );
    expect(names(opened)).toEqual(['chrom', 'chromStart', 'chromEnd', 'name', 'score', 'strand']);
    expect(opened).not.toHaveProperty('headerRow');
    expect(opened.preamble).toEqual(['track name=x']);
    expect(opened.rowCount).toBe(2);
  });

  it('take their names from a comment line that has one for each', async () => {
    const opened = await open('#chrom\tstart\tend\nchr1\t1\t9\nchr2\t1\t9\n');
    expect(opened).toMatchObject({ headerRow: 1, rowCount: 2, preamble: [] });
    expect(names(opened)).toEqual(['#chrom', 'start', 'end']);
  });
});

describe('the lines before the header', () => {
  const TABLE = 'Gene\tS1\ng1\t5';

  it('are given up to the 50th, with how many there are', async () => {
    const notes = table(60, (n) => `# note ${n + 1}`);
    const all = await open(lines(...notes.slice(0, 50), TABLE));
    expect(all).toMatchObject({ preamble: notes.slice(0, 50), preambleTotal: 50, headerRow: 51 });
    // An empty line is none of them.
    const some = await open(lines(...notes, '', TABLE));
    expect(some).toMatchObject({ preamble: notes.slice(0, 50), preambleTotal: 60, headerRow: 62 });
    expect(await open(lines(TABLE))).toMatchObject({ preamble: [], preambleTotal: 0 });
  });

  it('are cut after 2,000 characters, and never inside one', async () => {
    const whole = `# ${'x'.repeat(1998)}`;
    const halved = `# ${'x'.repeat(1997)}🧬 and more`;
    const { preamble, preambleTotal } = await open(lines(whole, `${whole}y`, halved, TABLE));
    expect(preamble).toEqual([whole, `${whole}…`, `# ${'x'.repeat(1997)}…`]);
    expect(preambleTotal).toBe(3);
  });

  it('are cut alike in a workbook', async () => {
    const notes = Array.from({ length: 60 }, (_, n) => [
      n === 0 ? `# ${'x'.repeat(3000)}` : `# note ${n + 1}`,
    ]);
    const opened = await open(await xlsx({ a: [...notes, ['Gene', 'S1'], ['g1', 5]] }));
    expect(opened.preamble).toHaveLength(50);
    expect(opened.preamble.slice(0, 2)).toEqual([`# ${'x'.repeat(1998)}…`, '# note 2']);
    expect(opened).toMatchObject({ preambleTotal: 60, headerRow: 61, rowCount: 1 });
  });
});

describe('the number of columns', () => {
  const MOST = 50_000;
  const row = (first: string, count: number, cell: (n: number) => string | number) =>
    [first, ...Array.from({ length: count - 1 }, (_, n) => cell(n))].join('\t');
  const TOO_MANY = {
    message: 'The table has more than 50,000 columns, the most this server reads.',
    data: { reason: 'too_large' },
  };

  it('can be 50,000', async () => {
    const opened = await open(
      lines(
        row('Gene', MOST, () => 'cell'),
        row('g1', MOST, (n) => n),
      ),
    );
    expect(opened.columns).toHaveLength(MOST);
    expect(opened.columns.at(-1)).toMatchObject({ name: 'cell_49999', sum: 49_998 });
  });

  it.each([
    ['every line', [MOST + 1, MOST + 1]],
    ['the header alone', [MOST + 1, 2]],
    ['the first row alone', [2, MOST + 1]],
  ])('is refused over that in %s', async (_case, [header = 0, first = 0]) => {
    const text = lines(
      row('Gene', header, (n) => `S${n}`),
      row('g1', first, (n) => n),
    );
    expect(await outcome(open(text))).toMatchObject(TOO_MANY);
    expect(await outcome(open(text, { headerRow: 1 }))).toMatchObject(TOO_MANY);
  });

  it('is refused over that in a row far down', async () => {
    const rows = table(1000, (n) => `g${n}\t${n}`);
    const text = lines(
      'Gene\tS1',
      ...rows,
      row('last', MOST + 1, (n) => n),
    );
    expect(await outcome(open(text))).toMatchObject(TOO_MANY);
  });
});

describe('a header row the caller names', () => {
  const TEXT = 'Table S1\n\nGene\tS1\tS2\nid\tcount\ttpm\ng1\t1\t2\n';

  it('replaces the one that would be found', async () => {
    const opened = await open(TEXT, { headerRow: 4 });
    expect(opened).toMatchObject({ headerRow: 4, rowCount: 1 });
    expect(names(opened)).toEqual(['id', 'count', 'tpm']);
    expect(opened.preamble).toEqual(['Table S1', 'Gene\tS1\tS2']);
  });

  it('can be none, which makes every line a row', async () => {
    const opened = await open('g1\t1\ng2\t2\n', { headerRow: 0 });
    expect(opened).not.toHaveProperty('headerRow');
    expect(names(opened)).toEqual(['column_1', 'column_2']);
    expect(opened.rowCount).toBe(2);
  });

  it.each([2, 9])('is refused where line %d is empty or past the end', async (headerRow) => {
    expect(await outcome(open(TEXT, { headerRow }))).toMatchObject({
      message: `Line ${headerRow} is empty or past the end, so it cannot be the header. Pass another header_row, or leave it out.`,
      data: { reason: 'failed' },
    });
  });

  it('counts the rows of a sheet too', async () => {
    const book = await xlsx({ a: [['x']], b: [['title'], ['G', 'S1'], ['g1', 5]] });
    const opened = await open(book, { headerRow: 2, sheet: 'B' });
    expect(opened).toMatchObject({ sheet: 'b', headerRow: 2, rowCount: 1, preamble: ['title'] });
  });
});

describe('a file that is no table', () => {
  const refused = async (body: Content, name?: string) =>
    outcome(open(body, {}, name) as Promise<unknown>);

  it.each([
    [
      'GSE1_series_matrix.txt.gz',
      'This is a Series Matrix or a count file made by NCBI. ncbigeo_get_expression reads its values.',
    ],
    [
      'GSE1_raw_counts_GRCh38.p13_NCBI.tsv.gz',
      'This is a Series Matrix or a count file made by NCBI. ncbigeo_get_expression reads its values.',
    ],
    ['GSE1_cells.h5ad', 'This is a data container, such as an H5 or RDS file, not a table.'],
    ['GSE1_RAW.tar', 'This is an archive of other files, not a table.'],
  ])('is refused by its name, before any request: %s', async (name, message) => {
    expect(await outcome(read(name))).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message,
      data: { reason: 'unsupported_format' },
    });
    expect(ncbi.requests()).toEqual([]);
  });

  it('is refused when only the archive that holds it has an address', async () => {
    const file = { inArchive: 'GSE1_RAW.tar' };
    expect(await outcome(read('GSM1_a.txt.gz', { file }))).toMatchObject({
      message:
        'The file is inside GSE1_RAW.tar and has no address of its own. Download that archive to read it.',
      data: { reason: 'unsupported_format' },
    });
  });

  it('is refused at an address that is not a study’s or sample’s', async () => {
    const file = { url: 'https://example.com/geo/series/GSEnnn/GSE1/suppl/GSE1_a.txt' };
    expect(await outcome(read('GSE1_a.txt', { file }))).toMatchObject({
      data: { reason: 'invalid_file' },
    });
  });

  it.each([
    ['a web page', '<!DOCTYPE html><html></html>'],
    ['XML', '\n<?xml version="1.0"?><MINiML/>'],
    ['a web page without a head', '<html><body>x</body></html>'],
  ])('is told by its content: %s', async (_what, body) => {
    expect(await refused(gz(body))).toMatchObject({
      message: 'The file is a web page or XML, whatever its name says.',
      data: { reason: 'unsupported_format' },
    });
  });

  it('is told by its content: binary data', async () => {
    expect(await refused(new Uint8Array([1, 2, 0, 4]))).toMatchObject({
      message: 'The file holds binary data, not text or a workbook.',
      data: { reason: 'unsupported_format' },
    });
  });

  it('is empty, packed or not', async () => {
    const empty = { message: 'The file is empty.', data: { reason: 'failed' } };
    expect(await refused('')).toMatchObject(empty);
    expect(await refused(gz(''), 'GSE1_a.txt.gz')).toMatchObject(empty);
  });

  it('is not there', async () => {
    ncbi.missing('series/GSEnnn/GSE1/suppl/GSE1_table.txt');
    expect(await outcome(read('GSE1_table.txt'))).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      message:
        'GEO has no file GSE1_table.txt at https://ftp.ncbi.nlm.nih.gov/geo/series/GSEnnn/GSE1/suppl/GSE1_table.txt',
      data: { reason: 'not_found' },
    });
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('is damaged where GEO keeps it, so it is asked for once', async () => {
    const whole = gz(lines('Gene\tS1', ...table(9000, (n) => `g${n}\t${(n * 7919) % 10_007}`)));
    const failure = await refused(whole.subarray(0, 20_000));
    expect(failure).toMatchObject({
      message:
        'The file is damaged as GEO stores it: its gzip data is cut short or does not unpack.',
      data: { reason: 'failed' },
    });
    expect(ncbi.requests()).toHaveLength(1);
  });
});

describe('rows that count reads of no gene', () => {
  const GENES = ['TP53\t10', 'MDM2\t20'];

  it.each([
    [
      'HTSeq',
      ['__no_feature', '__ambiguous', '__too_low_aQual', '__not_aligned', '__alignment_not_unique'],
    ],
    // As in GSE67835 and GSE164073, whose submitters took the underscores off.
    ['older HTSeq', ['no_feature', 'ambiguous', 'alignment_not_unique']],
    ['STAR', ['N_unmapped', 'N_multimapping', 'N_noFeature', 'N_ambiguous']],
  ])(
    'are left out of the sums, by the names of %s, and stay in the table',
    async (_tool, unassigned) => {
      const body = lines(...GENES, ...unassigned.map((name) => `${name}\t1000`));
      const opened = await open(body);
      expect(sums(opened)).toEqual([undefined, 30]);
      expect(opened.unassignedRows).toEqual(unassigned);
      expect(opened.rowCount).toBe(2 + unassigned.length);
      expect((await rowsOf(opened)).at(-1)).toEqual([unassigned.at(-1), '1000']);
    },
  );

  it('are known behind a column of row numbers, and above the genes', async () => {
    const opened = await open(
      lines(
        'n,Gene,S1,S2',
        '1,N_unmapped,500,600',
        '2,TP53,1,2',
        '3,MDM2,3,4',
        '4,no_feature,70,80',
      ),
    );
    expect(sums(opened).slice(2)).toEqual([4, 6]);
    expect(opened.unassignedRows).toEqual(['N_unmapped', 'no_feature']);
  });

  it('are not genes whose names or notes resemble them', async () => {
    const opened = await open(
      lines('Gene\tcall\tS1', 'N_unmappedLike\tx\t1', 'TP53\tambiguous\t2', 'ambiguous-1\ty\t4'),
    );
    expect(sums(opened)).toEqual([undefined, undefined, 7]);
    expect(opened.unassignedRows).toEqual([]);
  });
});

describe('a download that goes wrong', () => {
  const BODY = lines('Gene\tS1', ...table(400, (n) => `g${n}\t1`));

  it('is repeated when it breaks off, and counted once', async () => {
    const opened = await open([brokenOff(BODY.slice(0, 900)), BODY]);
    expect(opened).toMatchObject({ rowCount: 400, columns: [{}, { sum: 400 }] });
    expect(ncbi.requests()).toHaveLength(2);
  });

  it('is repeated when it ends before its stated length', async () => {
    const short: Reply = () =>
      new Response(BODY.slice(0, 900), { headers: { 'content-length': `${BODY.length}` } });
    expect((await open([short, BODY])).rowCount).toBe(400);
  });

  it('is an outage after three tries, never a short table', async () => {
    const failure = await outcome(open([brokenOff(BODY.slice(0, 900))]) as Promise<unknown>);
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', host: 'ftp.ncbi.nlm.nih.gov' },
    });
    expect(ncbi.requests()).toHaveLength(3);
  });

  it('is an outage when the server fails', async () => {
    expect(await outcome(open([status(500)]) as Promise<unknown>)).toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });
});

describe('the end of a call', () => {
  /** Half a file, then silence until the request is aborted, as `fetch` has it. */
  const halfAFile: Reply = ({ signal }) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(Buffer.from('Gene\tS1\ng1\t')));
          signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
      }),
    );

  it.each([
    ['never answers', stalled],
    ['stops halfway', halfAFile],
  ])('is said after 50 seconds when the server %s', async (_what, reply) => {
    ncbi.file(`${folderOf('GSE1')}GSE1_table.txt`, [reply]);
    const asked = { name: 'GSE1_table.txt', type: 'TXT', level: 'study', origin: 'submitter' };
    const opened = outcome(services.tables.open(asked as RemoteFile, {}, testContext()));
    await clock.advance(50_000);
    expect(await opened).toMatchObject({ data: { reason: 'call_timed_out' } });
  });

  it('stops rows that are read past it', async () => {
    const opened = await open(lines('Gene\tS1', 'g1\t1'));
    await clock.advance(50_000);
    expect(await outcome(rowsOf(opened))).toMatchObject({ data: { reason: 'call_timed_out' } });
  });

  /** What `open` ends with when the caller stops it while the server gives `reply`. */
  async function stopped(reply: Reply, reason: Error) {
    ncbi.file(`${folderOf('GSE1')}GSE1_table.txt`, [reply]);
    const caller = new AbortController();
    const ctx = testContext({ signal: caller.signal });
    const asked = { name: 'GSE1_table.txt', type: 'TXT', level: 'study', origin: 'submitter' };
    const opened = outcome(services.tables.open(asked as RemoteFile, {}, ctx));
    await clock.tick();
    caller.abort(reason);
    await clock.tick();
    expect(ncbi.requests()).toHaveLength(1);
    return await opened;
  }

  it('is the caller’s own when the caller stops it, and no fault of the file', async () => {
    const reason = new Error('the caller has gone');
    expect(await stopped(halfAFile, reason)).toBe(reason);
  });

  it('is a cancellation when the caller stops it before the server answers', async () => {
    const failure = await stopped(stalled, new Error('the caller has gone'));
    expect(failure).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(failure).not.toHaveProperty('data.reason');
  });
});

describe('the most one call reads', () => {
  /** Lines of 64 KB, so that many megabytes are few cells. */
  const text = (megabytes: number) => {
    const line = `g\t${'a'.repeat(2 ** 16 - 3)}\n`;
    const member = gz(line.repeat(16));
    // A gzip file can be several in a row.
    return Buffer.concat([gz('Gene\tNote\n'), ...table(megabytes, () => '').map(() => member)]);
  };
  const tooLarge = (limit: string) => ({
    code: JsonRpcErrorCode.ValidationError,
    message: `The file does not fit in what one call reads: ${limit}, over all its files.`,
    data: { reason: 'too_large' },
  });
  const STORED = tooLarge('100 MB as stored');
  const UNPACKED = tooLarge('200 MB of text after unpacking');

  it('is 100 MB as stored, by the length the server states, before the body is read', async () => {
    const served = { headers: { 'content-length': `${100 * MB + 1}` } };
    expect(await outcome(open('x', { served }) as Promise<unknown>)).toMatchObject(STORED);
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('is 100 MB as stored, by what arrives when no length is stated', async () => {
    const piece = new Uint8Array(8 * MB);
    let sent = 0;
    const endless: Reply = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            sent++;
            controller.enqueue(piece);
          },
        }),
      );
    expect(await outcome(open([endless]) as Promise<unknown>)).toMatchObject(STORED);
    // Two more than fit can be on their way.
    expect(sent).toBeLessThan(18);
  });

  it('counts every file of the call, and starts anew with the next', async () => {
    const ctx = testContext();
    await open(Buffer.alloc(5 * MB, `g1\t${'a'.repeat(1000)}\n`), { ctx }, 'GSE1_a.txt');
    const served = { headers: { 'content-length': `${96 * MB}` } };
    const second = open('x', { ctx, served }, 'GSE1_b.txt') as Promise<unknown>;
    expect(await outcome(second)).toMatchObject(STORED);
    // Alone it would fit. Its body is shorter than stated here, which is another failure.
    const alone = read('GSE1_b.txt', { ctx: laterCall(ctx) });
    expect(await outcome(alone)).toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });

  it('is 200 MB of text unpacked, and a refused file gives its share back', async () => {
    const ctx = testContext();
    expect((await open(text(10), { ctx }, 'GSE1_a.txt.gz')).rowCount).toBe(160);
    // Alone it would fit.
    const second = open(text(195), { ctx }, 'GSE1_b.txt.gz') as Promise<unknown>;
    expect(await outcome(second)).toMatchObject(UNPACKED);
    expect((await open(text(20), { ctx }, 'GSE1_c.txt.gz')).rowCount).toBe(320);
  }, 30_000);

  it('is 30 MB for a workbook', async () => {
    const book = Buffer.concat([await xlsx({ a: [['x']] }), Buffer.alloc(30 * MB)]);
    expect(await outcome(open(book) as Promise<unknown>)).toMatchObject({
      message: 'The workbook is over 30 MB as stored.',
      data: { reason: 'too_large' },
    });
  });
});
