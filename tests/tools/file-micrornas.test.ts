/**
 * @fileoverview Tests for microRNAs in `genes` of `ncbigeo_read_file`: which rows name one, in which columns and spellings, and what one without a row says about the file.
 * @module tests/tools/file-micrornas.test
 */

import { describe, expect, it } from 'vitest';
import { readFileTool } from '@/mcp-server/tools/definitions/read-file.tool.js';
import { useCanvas } from '../helpers/canvas.js';
import {
  genePath,
  HUMAN_TABLE_PATH,
  MIR21,
  serveGeneNames,
  TP53,
} from '../helpers/expression-data.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { status, useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';
import { serveFile, serveStudies, tsv } from '../helpers/submitter-files.js';
import { callTool } from '../helpers/tool-calls.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();

const FILE = 'GSE900_mirna.txt.gz';
type Input = Parameters<typeof callTool<typeof readFileTool>>[1];
const readFile = (input: Omit<Input, 'files'>) =>
  clock.settle(callTool(readFileTool, { files: [FILE], ...input }));
type Data = Awaited<ReturnType<typeof readFile>>['data'];

/** GSE900, made up: one human sample, S1, and one file of its counts. */
function serveTable(header: string[], ...rows: (string | number)[][]): void {
  serveStudies(ncbi, { gse: 'GSE900', samples: [{ gsm: 'GSM901', title: 'S1' }] });
  serveFile(ncbi, FILE, tsv(header, ...rows));
}

/** What small RNA pipelines write: mature microRNAs beside the stem-loops they come from. */
const serveSmallRna = () =>
  serveTable(
    ['miRNA', 'S1'],
    ['hsa-miR-21-5p', 5],
    ['hsa-miR-21-3p', 6],
    ['hsa-mir-21', 7],
    ['hsa-miR-155-5p', 8],
  );

const rowsOf = ({ rows }: Data) => rows.map(([id]) => id);
const statuses = ({ geneMatches }: Data) =>
  geneMatches.map(({ input, status: found, nearNames = [] }) => [input, found, ...nearNames]);

describe('a microRNA', () => {
  it('shows the spelling found in a file when a gene symbol matches by a microRNA alias', async () => {
    serveTable(['miRNA', 'S1'], ['hsa-miR-21', 5], ['hsa-miR-21*', 7]);
    serveGeneNames(ncbi, ['MIR21', 'miR-21'], [MIR21]);
    const { data, text } = await readFile({ genes: ['MIR21', 'miR-21'] });
    expect(data.geneMatches.map(({ identifiers }) => identifiers)).toEqual([
      ['hsa-miR-21'],
      ['hsa-miR-21'],
    ]);
    expect(text).not.toContain('hsa-mir-21');
  });

  it('selects the row with its whole name, and no gene is looked up', async () => {
    serveSmallRna();
    const { data, rows } = await readFile({ genes: ['HSA-MIR-21-5P'] });
    expect(data).toMatchObject({ rows: [['hsa-miR-21-5p', '5']], matchedRows: 1, gaps: [] });
    expect(data.geneMatches).toEqual([
      {
        input: 'HSA-MIR-21-5P',
        status: 'matched',
        rows: 1,
        column: 'miRNA',
        identifiers: ['hsa-miR-21-5p'],
      },
    ]);
    expect(rows('`HSA-MIR-21-5P`')).toEqual([
      '| `HSA-MIR-21-5P` | matched | 1 | `miRNA` | hsa-miR-21-5p |  |',
    ]);
    expect(ncbi.requests('datasets')).toEqual([]);
  });

  it('is told from its stem-loop, which is a gene first', async () => {
    serveTable(['miRNA', 'S1'], ['hsa-miR-21', 5], ['hsa-mir-21', 7], ['MIR21', 9]);
    serveGeneNames(ncbi, ['hsa-miR-21'], [MIR21]);
    serveGeneNames(ncbi, ['hsa-mir-21'], [MIR21]);
    expect(rowsOf((await readFile({ genes: ['hsa-miR-21'] })).data)).toEqual(['hsa-miR-21']);
    expect(rowsOf((await readFile({ genes: ['hsa-mir-21'] })).data)).toEqual(['MIR21']);
  });

  it('has a stem-loop asked for found by its name where the file has no symbol', async () => {
    serveSmallRna();
    serveGeneNames(ncbi, ['hsa-mir-21'], [MIR21]);
    const { data } = await readFile({ genes: ['hsa-mir-21'] });
    expect(rowsOf(data)).toEqual(['hsa-mir-21']);
    expect(data.notice).toContain('Found by an alias alone: hsa-mir-21.');
    expect(data.notice).toContain(
      'hsa-mir-21 is the stem-loop. For its mature microRNAs pass hsa-miR-21-5p, hsa-miR-21-3p.',
    );
  });

  it('is found beside a column of probes, and by its accession', async () => {
    serveTable(
      ['ID', 'Name', 'Accession', 'S1'],
      [1, 'hsa-miR-21-5p', 'MIMAT0000076', 5],
      [2, 'hsa-miR-21-star', 'MIMAT0004494', 6],
      [3, 'hsa-miR-199a-3p/hsa-miR-199b-3p', '', 7],
    );
    const { data } = await readFile({
      genes: ['mimat0000076', 'hsa-miR-21*', 'hsa-miR-199b-3p'],
    });
    expect(rowsOf(data)).toEqual(['1', '2', '3']);
    expect(data.geneMatches).toMatchObject([
      { column: 'Accession', identifiers: ['MIMAT0000076'] },
      { column: 'Name', identifiers: ['hsa-miR-21*'] },
      { column: 'Name', identifiers: ['hsa-miR-199b-3p'] },
    ]);
  });

  it.each(['hsa-miR-21-5p|0', 'MIMAT0000076;hsa-miR-21-5p', 'hsa-miR-21-5p /// x1'])(
    'is found in a cell that has other things: %s',
    async (cell) => {
      serveTable(['Name', 'S1'], [cell, 5], ['hsa-miR-210-3p', 6]);
      const { data } = await readFile({ genes: ['hsa-miR-21-5p'] });
      expect(rowsOf(data)).toEqual([cell]);
    },
  );

  it('is found beside a gene, each by its own column', async () => {
    serveTable(
      ['miRNA', 'Gene', 'S1'],
      ['hsa-miR-21-5p', 'PTEN', 5],
      ['hsa-miR-34a-5p', 'TP53', 6],
      ['hsa-miR-155-5p', 'SOCS1', 7],
    );
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    const { data } = await readFile({ genes: ['TP53', 'hsa-miR-21-5p'] });
    expect(rowsOf(data)).toEqual(['hsa-miR-21-5p', 'hsa-miR-34a-5p']);
    expect(data.geneMatches.map(({ column }) => column)).toEqual(['Gene', 'miRNA']);
  });
});

describe('a microRNA without a row', () => {
  it('has the names that can be it listed, on both surfaces', async () => {
    serveSmallRna();
    serveGeneNames(ncbi, ['hsa-miR-21', 'miR-155'], [MIR21]);
    const genes = ['hsa-miR-21', 'miR-155', 'hsa-miR-21*'];
    const { data, text, rows } = await readFile({ genes });
    expect(statuses(data)).toEqual([
      ['hsa-miR-21', 'ambiguous', 'hsa-miR-21-5p', 'hsa-miR-21-3p'],
      ['miR-155', 'unknown_gene', 'hsa-miR-155-5p'],
      ['hsa-miR-21*', 'ambiguous', 'hsa-miR-21-5p', 'hsa-miR-21-3p'],
    ]);
    expect(data.geneMatches[0]?.candidates).toMatchObject([{ geneId: '406991' }]);
    expect(data.rows).toEqual([]);
    expect(text).toContain('| Identifiers found | Candidates | Near names |');
    expect(rows('`hsa-miR-21*`')).toEqual([
      '| `hsa-miR-21*` | ambiguous | 0 |  |  |  | hsa-miR-21-5p, hsa-miR-21-3p |  |',
    ]);
  });

  it('has none where the file names others, and is not known by an accession where it has names alone', async () => {
    serveSmallRna();
    const { data } = await readFile({ genes: ['hsa-miR-16-5p', 'MIMAT0000069'] });
    expect(statuses(data)).toEqual([
      ['hsa-miR-16-5p', 'no_row'],
      ['MIMAT0000069', 'not_searchable'],
    ]);
    expect(data.notice).toContain('No row names hsa-miR-16-5p, which is not zero expression.');
    expect(data.notice).toContain('Whether the file has MIMAT0000069 is not known.');
  });

  it('has none in a file of genes without its gene, and is not known there with its strand', async () => {
    serveTable(['Gene', 'S1'], ['TP53', 5]);
    serveGeneNames(ncbi, ['hsa-miR-21'], [MIR21]);
    const { data } = await readFile({ genes: ['hsa-miR-21', 'hsa-miR-21-5p'] });
    expect(data.geneMatches).toMatchObject([
      { status: 'no_row', rows: 0, candidates: [{ geneId: '406991' }] },
      { status: 'not_searchable', rows: 0 },
    ]);
    expect(data.notice).toContain('No row names hsa-miR-21, which is not zero expression.');
    expect(data.notice).toContain('Whether the file has hsa-miR-21-5p is not known.');
  });

  it('is not known in a file of genes while its gene could not be looked up', async () => {
    serveTable(['Gene', 'S1'], ['TP53', 5]);
    ncbi.datasets(genePath(['hsa-miR-21']), status(503));
    ncbi.file(HUMAN_TABLE_PATH, status(503));
    const { data } = await readFile({ genes: ['hsa-miR-21'] });
    expect(statuses(data)).toEqual([['hsa-miR-21', 'not_searchable']]);
  });

  it('has the names that worm and fly files write without a species listed, never "no row"', async () => {
    // GSE267367 has rows such as these.
    serveTable(
      ['gene', 'S1'],
      ['let-7', 5],
      ['let-7*', 6],
      ['lin-4', 7],
      ['lin-4*', 8],
      ['bantam', 9],
      ['mir-35', 10],
      ['mir-35*', 11],
    );
    serveGeneNames(ncbi, ['cel-let-7', 'dme-bantam'], []);
    const { data } = await readFile({
      genes: ['cel-let-7-5p', 'cel-let-7', 'cel-lin-4-3p', 'dme-bantam', 'cel-miR-35-3p'],
    });
    expect(statuses(data)).toEqual([
      ['cel-let-7-5p', 'ambiguous', 'let-7', 'let-7*'],
      ['cel-let-7', 'ambiguous', 'let-7'],
      ['cel-lin-4-3p', 'ambiguous', 'lin-4', 'lin-4*'],
      ['dme-bantam', 'ambiguous', 'bantam'],
      ['cel-miR-35-3p', 'ambiguous', 'mir-35', 'mir-35*'],
    ]);
    expect(data.notice).not.toContain('zero expression');
  });

  it('is not said to be missing from a file of worm genes, let-7 among them', async () => {
    serveTable(['gene', 'S1'], ['let-7', 5], ['unc-22', 6]);
    const { data } = await readFile({ genes: ['cel-miR-1-3p'] });
    expect(statuses(data)).toEqual([['cel-miR-1-3p', 'not_searchable']]);
  });

  it('leaves the rows of worm genes to be found by their symbols', async () => {
    serveTable(['gene', 'S1'], ['let-7', 5], ['unc-22', 6]);
    serveGeneNames(ncbi, ['let-7'], []);
    const { data } = await readFile({ genes: ['let-7', 'cel-let-7-5p'] });
    expect(rowsOf(data)).toEqual(['let-7']);
    expect(statuses(data)).toEqual([
      ['let-7', 'matched'],
      ['cel-let-7-5p', 'ambiguous', 'let-7'],
    ]);
  });
});

describe('a mature microRNA without its strand', () => {
  it('has the row of its gene in a file of genes, and one with a strand has not', async () => {
    serveTable(['Gene', 'S1'], ['TP53', 5], ['MIR21', 6]);
    serveGeneNames(ncbi, ['hsa-miR-21'], [MIR21]);
    const { data } = await readFile({ genes: ['hsa-miR-21', 'hsa-miR-21-5p'] });
    expect(rowsOf(data)).toEqual(['MIR21']);
    expect(data.geneMatches).toMatchObject([
      { status: 'matched', rows: 1, column: 'Gene', identifiers: ['MIR21'] },
      { status: 'not_searchable', rows: 0 },
    ]);
    expect(data.notice).not.toContain('alias');
  });

  it('has no row that names its stem-loop or another strand, whatever gene stands beside it', async () => {
    serveTable(
      ['miRNA', 'Gene', 'S1'],
      ['hsa-mir-21', 'MIR21', 5],
      ['hsa-miR-21-5p', 'MIR21', 6],
      ['hsa-miR-21-3p', 'MIR21', 7],
    );
    serveGeneNames(ncbi, ['hsa-miR-21'], [MIR21]);
    const { data } = await readFile({ genes: ['hsa-miR-21'] });
    expect(data.rows).toEqual([]);
    expect(statuses(data)).toEqual([['hsa-miR-21', 'ambiguous', 'hsa-miR-21-5p', 'hsa-miR-21-3p']]);
  });

  it('stays ambiguous between genes in a file of genes', async () => {
    serveTable(['Gene', 'S1'], ['TP53', 5]);
    const alias = { synonyms: ['hsa-let-7a'] };
    const genes = [
      { id: '406881', symbol: 'MIRLET7A1', ...alias },
      { id: '406882', symbol: 'MIRLET7A2', ...alias },
    ];
    serveGeneNames(ncbi, ['hsa-let-7a'], genes);
    const { data } = await readFile({ genes: ['hsa-let-7a'] });
    expect(data.geneMatches).toMatchObject([
      { status: 'ambiguous', candidates: [{ geneId: '406881' }, { geneId: '406882' }] },
    ]);
  });
});

describe('a gene service that does not answer', () => {
  it('fails no call that asks for a microRNA', async () => {
    serveSmallRna();
    ncbi.datasets(genePath(['TP53']), status(503));
    ncbi.file(HUMAN_TABLE_PATH, status(503));
    const { data } = await readFile({ genes: ['hsa-miR-21-5p', 'TP53'] });
    expect(rowsOf(data)).toEqual(['hsa-miR-21-5p']);
    expect(statuses(data)).toEqual([
      ['hsa-miR-21-5p', 'matched'],
      ['TP53', 'not_searchable'],
    ]);
    expect(data.gaps).toMatchObject([{ part: 'genes of Homo sapiens' }]);
  });
});

describe('a load into SQL', () => {
  const canvas = useCanvas();

  it('uses just the species of a corresponding synonym, preserving the requested mature form', async () => {
    const others = [
      'hsa-mir-21',
      'hsa-miR-21*',
      'hsa-miR-21-5p',
      'hsa-miR-21-1',
      'hsa-miR-21.1',
      'hsa-miR-210',
      'mmu-miR-21',
    ];
    serveTable(['miRNA', 'S1'], ['hsa-miR-21', 1], ...others.map((name) => [name, 2]));
    serveGeneNames(ncbi, ['miR-21'], [MIR21]);
    const { data, text } = await readFile({ genes: ['miR-21'], stage: true });
    expect(data.rows).toEqual([['hsa-miR-21', '1']]);
    expect(data.geneMatches).toMatchObject([
      { genes: [{ geneId: '406991', symbol: 'MIR21' }], identifiers: ['hsa-miR-21'] },
    ]);
    expect(text).toContain('MIR21 (406991)');
    expect(data.notice ?? '').not.toContain('alias');
    const { canvasId = '', tables = [] } = data.staged ?? {};
    const name = tables.find(({ name }) => !/_(?:samples|columns)$/.test(name))?.name;
    expect(await canvas.rows({ canvasId }, `SELECT mirna FROM ${name}`)).toEqual([
      { mirna: 'hsa-miR-21' },
    ]);
  });

  it('never guesses between two qualifying species', async () => {
    serveTable(['miRNA', 'S1'], ['hsa-miR-21', 1], ['mmu-miR-21', 2]);
    serveGeneNames(
      ncbi,
      ['miR-21'],
      [{ ...MIR21, synonyms: ['miR-21', 'hsa-mir-21', 'mmu-mir-21'] }],
    );
    const { data } = await readFile({ genes: ['miR-21'] });
    expect(data.rows).toEqual([]);
    expect(data.geneMatches[0]?.nearNames).toEqual(['hsa-miR-21', 'mmu-miR-21']);
  });

  it('holds the row of a gene, without those that name another microRNA beside it', async () => {
    serveTable(
      ['miRNA', 'Gene', 'S1'],
      ['hsa-miR-21-5p', 'MIR21', 5],
      ['', 'MIR21', 6],
      ['', 'TP53', 7],
    );
    serveGeneNames(ncbi, ['hsa-miR-21'], [MIR21]);
    const { data } = await readFile({ genes: ['hsa-miR-21'], stage: true });
    expect(data.rows).toEqual([['', 'MIR21', '6']]);
    const { canvasId = '', tables = [] } = data.staged ?? {};
    const staged = tables.filter(({ name: table }) => !/_(?:samples|columns)$/.test(table));
    const sql = `SELECT gene FROM ${staged[0]?.name}`;
    expect(await canvas.rows({ canvasId }, sql)).toEqual([{ gene: 'MIR21' }]);
  });

  it('holds the rows the answer shows, whatever the case asked for', async () => {
    serveSmallRna();
    const { data } = await readFile({ genes: ['HSA-MIR-21-5P', 'hsa-miR-155-5p'], stage: true });
    const { canvasId = '', tables = [] } = data.staged ?? {};
    const name = tables.find(({ rows: count }) => count === 2)?.name;
    expect(await canvas.rows({ canvasId }, `SELECT mirna FROM ${name} ORDER BY 1`)).toEqual([
      { mirna: 'hsa-miR-155-5p' },
      { mirna: 'hsa-miR-21-5p' },
    ]);
  });
});
