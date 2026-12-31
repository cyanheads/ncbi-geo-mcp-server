/**
 * @fileoverview Tests for `genes` of `ncbigeo_read_file`: which rows name a gene, by which of its identifiers, and what a gene without a row says about the file.
 * @module tests/tools/file-genes.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { readFileTool } from '@/mcp-server/tools/definitions/read-file.tool.js';
import {
  ERBB2,
  type GeneSpec,
  genePath,
  HUMAN_TABLE_PATH,
  serveGeneIds,
  serveGeneNames,
  TP53,
} from '../helpers/expression-data.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { fixture, gz, lines } from '../helpers/fixtures.js';
import { found } from '../helpers/geo-answers.js';
import { matrixFolder } from '../helpers/geo-records.js';
import { textOf, toHtml } from '../helpers/markdown.js';
import { status, useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';
import { serveFile, serveStudies, tsv } from '../helpers/submitter-files.js';
import { callTool, expectFailure } from '../helpers/tool-calls.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();

const FILE = 'GSE900_counts.txt.gz';
type Input = Parameters<typeof callTool<typeof readFileTool>>[1];
const readFile = (input: Omit<Input, 'files'>) =>
  clock.settle(callTool(readFileTool, { files: [FILE], ...input }));

const MDM2: GeneSpec = { id: '4193', symbol: 'MDM2', ensembl: ['ENSG00000135679'] };
/** A gene that NCBI gives no Ensembl ID. */
const ONLY_NCBI: GeneSpec = { id: '100616332', symbol: 'MIR4713' };

/** GSE900, made up: a sample of each organism, and one file. */
function serveTable(body: string | Uint8Array<ArrayBuffer>, organisms = ['Homo sapiens']): void {
  const samples = organisms.map((organism, n) => ({
    gsm: `GSM${901 + n}`,
    title: `S${n + 1}`,
    organism,
  }));
  serveStudies(ncbi, { gse: 'GSE900', samples });
  serveFile(ncbi, FILE, body);
}

const bySymbol = tsv(['Gene', 'S1'], ['TP53', 5], ['ERBB2', 7], ['ACTB', 100]);
const byEnsembl = tsv(
  ['id', 'S1'],
  ['ENSG00000141510.18', 5],
  ['ENSG00000141736.2', 7],
  ['ENSG00000075624.17', 100],
);

/** NCBI's human gene table, which holds the Ensembl IDs. */
function serveHumanTable(...genes: GeneSpec[]): void {
  const rows = genes.map(({ id, symbol = '', ensembl = [] }) =>
    [id, symbol, '', '', 'protein-coding', ensembl[0] ?? '', 'active'].join('\t'),
  );
  ncbi.file(
    HUMAN_TABLE_PATH,
    gz(lines('GeneID\tSymbol\tDescription\tSynonyms\tGeneType\tEnsemblGeneID\tStatus', ...rows)),
  );
}

describe('a gene', () => {
  it('selects its rows, and leaves the sums those of the whole file', async () => {
    serveTable(bySymbol);
    serveGeneNames(ncbi, ['tp53'], [TP53]);
    const { data, rows } = await readFile({ genes: ['tp53'] });
    expect(data).toMatchObject({
      rows: [['TP53', '5']],
      totalRows: 3,
      matchedRows: 1,
      gaps: [],
    });
    expect(data.columns[1]?.sum).toBe(112);
    expect(data.geneMatches).toEqual([
      {
        input: 'tp53',
        status: 'matched',
        rows: 1,
        column: 'Gene',
        identifiers: ['TP53'],
        genes: [{ geneId: '7157', symbol: 'TP53' }],
      },
    ]);
    expect(rows('`tp53`')).toEqual(['| `tp53` | matched | 1 | `Gene` | TP53 |  | TP53 (7157) |']);
    expect(data.notice).toBeUndefined();
  });

  it('is found by an official symbol when the caller gives an alias', async () => {
    serveTable(bySymbol);
    serveGeneNames(ncbi, ['HER2'], [ERBB2]);
    const { data } = await readFile({ genes: ['HER2'] });
    expect(data.rows).toEqual([['ERBB2', '7']]);
    expect(data.geneMatches).toMatchObject([{ input: 'HER2', identifiers: ['ERBB2'] }]);
    // The row has the gene's own name, so nothing is doubtful about it.
    expect(data.notice).toBeUndefined();
  });

  it('is found by its symbol when the caller gives a Gene ID', async () => {
    serveTable(bySymbol);
    serveGeneIds(ncbi, ['7157'], [TP53]);
    const { data } = await readFile({ genes: ['7157'] });
    expect(data.rows).toEqual([['TP53', '5']]);
  });

  it('is found by its symbol when the caller gives an Ensembl ID, with or without a version', async () => {
    serveTable(bySymbol);
    serveHumanTable(TP53);
    for (const gene of ['ENSG00000141510', 'ensg00000141510.16']) {
      const { data } = await readFile({ genes: [gene] });
      expect(data.rows, gene).toEqual([['TP53', '5']]);
    }
  });

  it('is found by its Ensembl ID, whatever version the file writes', async () => {
    serveTable(byEnsembl);
    serveGeneNames(ncbi, ['TP53', 'ERBB2'], [TP53, ERBB2]);
    const { data } = await readFile({ genes: ['TP53', 'ERBB2'] });
    expect(data.rows).toEqual([
      ['ENSG00000141510.18', '5'],
      ['ENSG00000141736.2', '7'],
    ]);
    expect(data.geneMatches).toEqual([
      {
        input: 'TP53',
        status: 'matched',
        rows: 1,
        column: 'id',
        identifiers: ['ENSG00000141510'],
        genes: [{ geneId: '7157', symbol: 'TP53' }],
      },
      expect.objectContaining({ input: 'ERBB2', identifiers: ['ENSG00000141736'] }),
    ]);
  });

  it('is found in a real table of Ensembl IDs by its symbol', async () => {
    serveTable(fixture('files/GSE249301_CountMatrix.txt'));
    const gene = { id: '8784', symbol: 'TNFRSF18', ensembl: ['ENSG00000186891'] };
    serveGeneNames(ncbi, ['TNFRSF18'], [gene]);
    const { data } = await readFile({ genes: ['TNFRSF18'] });
    expect(data.rows).toEqual([['ENSG00000186891', '23', '18', '26', '2', '22', '5']]);
  });

  it('is found by its Gene ID in a column of Gene IDs, and never by a number that counts rows', async () => {
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    serveTable(tsv(['GeneID', 'S1'], [7157, 5], [2064, 7]));
    const ids = await readFile({ genes: ['TP53'] });
    expect(ids.data.rows).toEqual([['7157', '5']]);
    expect(ids.data.geneMatches).toMatchObject([{ column: 'GeneID', identifiers: ['7157'] }]);

    serveTable(tsv(['', 'symbol', 'S1'], [7157, 'ACTB', 1], [7158, 'TP53', 2]));
    const numbers = await readFile({ genes: ['TP53'] });
    expect(numbers.data.rows).toEqual([['7158', 'TP53', '2']]);
  });

  it('is found among several in one cell, and in every row that names it', async () => {
    serveTable(
      tsv(
        ['probe', 'Gene Symbol', 'S1'],
        ['1_at', 'TP53 /// WRAP53', 1],
        ['2_at', 'WRAP53', 2],
        ['3_at', 'ACTB; tp53', 3],
        ['4_at', 'TP53BP1', 4],
      ),
    );
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    const { data } = await readFile({ genes: ['TP53'], columns: ['probe'] });
    expect(data.rows).toEqual([['1_at'], ['3_at']]);
    // The column that names it, though it is not shown.
    expect(data.geneMatches).toMatchObject([{ rows: 2, column: 'Gene Symbol' }]);
  });

  it('tells the rows of its Ensembl IDs apart', async () => {
    serveTable(tsv(['id', 'S1'], ['ENSG00000000001', 1], ['ENSG00000000002', 2]));
    const gene = {
      id: '9',
      symbol: 'TWICE',
      ensembl: ['ENSG00000000001', 'ENSG00000000002', 'ENSG00000000003'],
    };
    serveGeneNames(ncbi, ['TWICE'], [gene]);
    const { data } = await readFile({ genes: ['TWICE'] });
    expect(data.geneMatches).toMatchObject([
      { rows: 2, identifiers: ['ENSG00000000001', 'ENSG00000000002'] },
    ]);
  });

  it('gives its row once when it is asked for twice', async () => {
    serveTable(bySymbol);
    serveGeneNames(ncbi, ['TP53', 'P53'], [TP53]);
    const { data } = await readFile({ genes: ['TP53', ' TP53 ', 'P53'] });
    expect(data.geneMatches.map(({ input }) => input)).toEqual(['TP53', 'P53']);
    expect(data.rows).toEqual([['TP53', '5']]);
    expect(data.matchedRows).toBe(1);
  });

  it('is found by a name as people paste it', async () => {
    serveTable(tsv(['Gene', 'S1'], ['HLA-A', 3], ['TP53', 5]));
    serveGeneNames(ncbi, ['HLA-A'], [{ id: '3105', symbol: 'HLA-A' }]);
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    for (const [genes, row] of [
      [['HLA–A'], ['HLA-A', '3']],
      [[`TP53${String.fromCodePoint(0x200b)}`], ['TP53', '5']],
      [[`${String.fromCodePoint(0xa0)}TP53`], ['TP53', '5']],
    ] as const) {
      const { data } = await readFile({ genes: [...genes] });
      expect(data.rows, genes[0]).toEqual([row]);
    }
  });
});

describe('a gene found under another name', () => {
  it('is matched by an alias that the file uses, with a word of doubt', async () => {
    serveTable(tsv(['Gene', 'S1'], ['HER2', 7], ['ACTB', 100]));
    serveGeneNames(ncbi, ['ERBB2'], [ERBB2]);
    const { data } = await readFile({ genes: ['ERBB2'] });
    expect(data.rows).toEqual([['HER2', '7']]);
    expect(data.geneMatches).toMatchObject([{ status: 'matched', identifiers: ['HER2'] }]);
    expect(data.notice).toBe(
      'Found by an alias alone: ERBB2. Another gene can have that name, so check identifiers in geneMatches.',
    );
  });

  it('does not take the rows of an alias beside those of its own symbol', async () => {
    serveTable(tsv(['Gene', 'S1'], ['HER2', 7], ['ERBB2', 9]));
    serveGeneNames(ncbi, ['HER2'], [ERBB2]);
    const { data } = await readFile({ genes: ['HER2'] });
    expect(data.rows).toEqual([['ERBB2', '9']]);
    expect(data.notice).toBeUndefined();
  });

  it('is matched by a name NCBI does not know, when the file has it', async () => {
    serveTable(fixture('files/GSE272731_counts.txt'), ['Homo sapiens']);
    serveGeneNames(ncbi, ['amex60dd000002'], []);
    const { data } = await readFile({ genes: ['amex60dd000002'] });
    expect(data.rows[0]?.slice(0, 3)).toEqual(['AMEX60DD000002', '7.24', '2.74']);
    expect(data.geneMatches).toMatchObject([{ status: 'matched', rows: 1, column: 'row_id' }]);
  });
});

describe('a gene without a row', () => {
  it('distinguishes incompatible identifiers from a comparable missing tag', async () => {
    serveTable(
      tsv(
        ['probe', 'gene_name', 'S1'],
        ['x', 'Solyc10g006880.3', 1],
        ['y', 'Solyc09g010800.5.1', 2],
        ['z', '-', 3],
      ),
    );
    serveGeneNames(ncbi, ['NOR', 'Solyc10g006880.3'], [{ id: '778200', symbol: 'NOR' }]);
    const { data, text } = await readFile({ genes: ['NOR', 'Solyc10g006880.3'] });
    expect(data.columns[1]).toMatchObject({
      role: 'identifier',
      idType: 'other',
      examples: ['Solyc10g006880.3', 'Solyc09g010800.5.1'],
    });
    expect(data.geneMatches).toMatchObject([{ status: 'not_searchable' }, { status: 'matched' }]);
    expect(data.geneMatches[1]).not.toHaveProperty('genes');
    expect(text).toContain('Whether the file has NOR is not known.');
  });

  it.each(['LOC107928594', 'Gm12345', 'YAL001C'])(
    'can still search a column of symbols such as %s',
    async (symbol) => {
      serveTable(tsv(['Gene', 'S1'], [symbol, 1]));
      serveGeneNames(ncbi, ['TP53'], [TP53]);
      expect((await readFile({ genes: ['TP53'] })).data.geneMatches[0]?.status).toBe('no_row');
    },
  );
  it('is said to have none, which is not zero expression', async () => {
    serveTable(bySymbol);
    serveGeneNames(ncbi, ['TP53', 'MDM2'], [TP53, MDM2]);
    const { data, rows } = await readFile({ genes: ['TP53', 'MDM2'] });
    expect(data.geneMatches[1]).toEqual({
      input: 'MDM2',
      status: 'no_row',
      rows: 0,
      genes: [{ geneId: '4193', symbol: 'MDM2' }],
    });
    expect(rows('`MDM2`')).toEqual(['| `MDM2` | no_row | 0 |  |  |  | MDM2 (4193) |']);
    expect(data.rows).toHaveLength(1);
    expect(data.notice).toBe('No row names MDM2, which is not zero expression.');
  });

  it('is not known to be absent where the identifiers cannot be mapped', async () => {
    serveTable(fixture('files/GSE272731_counts.txt'));
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    const { data } = await readFile({ genes: ['TP53'] });
    expect(data.columns[0]).toMatchObject({ role: 'identifier', idType: 'other' });
    expect(data.geneMatches).toEqual([
      {
        input: 'TP53',
        status: 'not_searchable',
        rows: 0,
        genes: [{ geneId: '7157', symbol: 'TP53' }],
      },
    ]);
    expect(data.notice).toContain(
      'Whether the file has TP53 is not known. Column row_id holds identifiers such as AMEX60DD000001. Use contains with one of them.',
    );
  });

  it('is not known to be absent where NCBI gives it no identifier of the kind in the file', async () => {
    serveTable(byEnsembl);
    serveGeneNames(ncbi, ['MIR4713'], [ONLY_NCBI]);
    const { data } = await readFile({ genes: ['MIR4713'] });
    expect(data.geneMatches).toMatchObject([{ status: 'not_searchable' }]);
    expect(data.notice).toBe(
      'Whether the file has MIR4713 is not known. Column id holds identifiers such as ENSG00000141736.2. Use contains with one of them.',
    );
  });

  it('comes with an identifier to look for even when another gene has a row', async () => {
    serveTable(byEnsembl);
    serveGeneNames(ncbi, ['TP53', 'MIR4713'], [TP53, ONLY_NCBI]);
    const { data } = await readFile({ genes: ['TP53', 'MIR4713'] });
    expect(data.matchedRows).toBe(1);
    expect(data.notice).toContain('MIR4713 is not known. Column id holds identifiers such as');
  });

  it('is told from a name that NCBI does not know either', async () => {
    serveTable(bySymbol);
    serveGeneNames(ncbi, ['TP35'], []);
    const { data, text } = await readFile({ genes: ['TP35'] });
    expect(data).toMatchObject({ rows: [], matchedRows: 0 });
    expect(data.geneMatches).toEqual([{ input: 'TP35', status: 'unknown_gene', rows: 0 }]);
    expect(data.notice ?? '').not.toContain('Greek');
    expect(text).toContain('| `TP35` | unknown_gene | 0 |');
  });

  it('gets the way to write a Greek letter when NCBI does not know the name', async () => {
    serveTable(bySymbol);
    serveGeneNames(ncbi, ['IL-1beta'], []);
    const { data } = await readFile({ genes: ['IL-1β'] });
    expect(data.geneMatches).toEqual([{ input: 'IL-1β', status: 'unknown_gene', rows: 0 }]);
    expect(data.notice).toContain('For IL-1β pass the official symbol');
  });

  it('lists the genes an alias could mean, with what a caller needs to pick one', async () => {
    serveTable(bySymbol);
    const genes = [
      { id: '1', symbol: 'AAA1', synonyms: ['SHARED'], description: 'first gene' },
      { id: '2', symbol: 'BBB2', synonyms: ['SHARED'] },
    ];
    serveGeneNames(ncbi, ['SHARED'], genes);
    const { data, rows } = await readFile({ genes: ['SHARED'] });
    expect(data.geneMatches).toEqual([
      {
        input: 'SHARED',
        status: 'ambiguous',
        rows: 0,
        candidates: [
          { geneId: '1', symbol: 'AAA1', description: 'first gene', taxId: 9606 },
          { geneId: '2', symbol: 'BBB2', taxId: 9606 },
        ],
      },
    ]);
    expect(rows('`SHARED`')[0]).toContain(
      'AAA1 (1), taxonomy ID 9606, first gene; BBB2 (2), taxonomy ID 9606',
    );
  });

  it('stays data in the text, whatever it is called', async () => {
    serveTable(bySymbol);
    ncbi.eutils('esearch', {}, found([]));
    const genes = ['a|b', '`x`', '<img src=x>', '![x](https://evil.example/a.png)', '\\|'];
    const { data, text } = await readFile({ genes });
    expect(data.geneMatches.map(({ input }) => input)).toEqual(genes);
    const [html = ''] = toHtml([text]);
    const table = html.split('<table>').at(3) ?? '';
    expect(textOf(table, 'td').filter((_, n) => n % 6 === 0)).toEqual(genes);
  });
});

describe('genes beside other inputs', () => {
  it('have to pass contains as well, and are counted before it', async () => {
    serveTable(tsv(['Gene', 'note', 'S1'], ['TP53', 'exon', 1], ['TP53', 'intron', 2]));
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    const { data } = await readFile({ genes: ['TP53'], contains: 'INTRON' });
    expect(data.rows).toEqual([['TP53', 'intron', '2']]);
    expect(data).toMatchObject({ matchedRows: 1, geneMatches: [{ rows: 2 }] });
  });

  it('page like any other rows', async () => {
    serveTable(tsv(['Gene', 'S1'], ['TP53', 1], ['ACTB', 9], ['TP53', 2], ['TP53', 3]));
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    const first = await readFile({ genes: ['TP53'], limit: 2 });
    expect(first.data).toMatchObject({
      rows: [
        ['TP53', '1'],
        ['TP53', '2'],
      ],
      matchedRows: 3,
      nextOffset: 2,
    });
    const last = await readFile({ genes: ['TP53'], limit: 2, offset: 2 });
    expect(last.data.rows).toEqual([['TP53', '3']]);
    expect(last.data).not.toHaveProperty('nextOffset');
  });

  it('accepts 500 genes, including duplicates, independently of the page', async () => {
    serveTable(bySymbol);
    serveGeneNames(ncbi, ['TP53', 'ERBB2'], [TP53, ERBB2]);
    const { data, text } = await readFile({
      genes: [...Array<string>(499).fill('TP53'), 'ERBB2'],
      offset: 2,
    });
    expect(data.rows).toEqual([]);
    expect(data.matchedRows).toBe(2);
    expect(data.geneMatches[1]?.genes).toEqual([{ geneId: '2064', symbol: 'ERBB2' }]);
    expect(text).toContain('ERBB2 (2064)');
  });

  it('are at most 500', async () => {
    const { failure } = await readFile({ genes: Array.from({ length: 501 }, (_, n) => `G${n}`) });
    expect(failure?.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure?.message).toContain('genes');
  });
});

describe('a study of two organisms', () => {
  const both = ['Homo sapiens', 'Mus musculus'];
  const Trp53: GeneSpec = {
    id: '22059',
    symbol: 'Trp53',
    ensembl: ['ENSMUSG00000059552'],
    taxId: 10090,
    taxname: 'Mus musculus',
  };

  it('is searched for the genes of each', async () => {
    serveTable(
      tsv(['id', 'S1', 'S2'], ['ENSMUSG00000059552', 1, 2], ['ENSG00000141510', 3, 4]),
      both,
    );
    serveGeneNames(ncbi, ['Trp53', 'TP53'], [TP53]);
    serveGeneNames(ncbi, ['Trp53', 'TP53'], [Trp53], 'Mus musculus');
    ncbi.eutils('esearch', {}, found([]));
    const { data } = await readFile({ genes: ['Trp53', 'TP53'] });
    expect(data.geneMatches).toMatchObject([
      { input: 'Trp53', status: 'matched', identifiers: ['ENSMUSG00000059552'] },
      { input: 'TP53', status: 'matched', identifiers: ['ENSG00000141510'] },
    ]);
  });

  it('leaves open what the genes of one could not be asked for, and says which', async () => {
    serveTable(tsv(['Gene', 'S1', 'S2'], ['TP53', 1, 2]), both);
    serveGeneNames(ncbi, ['TP53', 'Trp53'], [TP53]);
    ncbi.datasets(genePath(['TP53', 'Trp53'], 'Mus musculus'), status(503));
    const { data } = await readFile({ genes: ['TP53', 'Trp53'] });
    expect(data.geneMatches).toMatchObject([
      { input: 'TP53', status: 'matched' },
      { input: 'Trp53', status: 'not_searchable' },
    ]);
    expect(data.gaps).toMatchObject([{ part: 'genes of Mus musculus' }]);
  });
});

describe('a gene service that does not answer', () => {
  it('is made up for by NCBI’s human gene table, which the gaps say', async () => {
    serveTable(byEnsembl);
    ncbi.datasets(genePath(['TP53']), status(503));
    serveHumanTable(TP53);
    const { data } = await readFile({ genes: ['TP53'] });
    expect(data.rows).toEqual([['ENSG00000141510.18', '5']]);
    expect(data.gaps).toEqual([
      { part: 'gene names', reason: expect.stringContaining("NCBI's human gene table of") },
    ]);
  });

  it('fails the call when nothing stands in for it, and never says that a gene is unknown', async () => {
    serveTable(tsv(['Gene', 'S1'], ['Trp53', 1]), ['Mus musculus']);
    ncbi.datasets(genePath(['Trp53'], 'Mus musculus'), status(503));
    const answer = await readFile({ genes: ['Trp53'] });
    expectFailure(
      answer,
      JsonRpcErrorCode.ServiceUnavailable,
      'upstream_unavailable',
      'Repeat the same call in a minute.',
    );
  });

  it('is not asked when the samples, and so the organism, cannot be read', async () => {
    serveTable(bySymbol);
    ncbi.file(matrixFolder('GSE900'), status(503));
    ncbi.viewer({ acc: 'GSE900' }, status(503));
    const { data } = await readFile({ genes: ['tp53', 'MDM2'] });
    // A name the file has is a match whoever's gene it is. One it lacks may be there under another.
    expect(data.rows).toEqual([['TP53', '5']]);
    expect(data.geneMatches).toMatchObject([
      { input: 'tp53', status: 'matched', rows: 1 },
      { input: 'MDM2', status: 'not_searchable', rows: 0 },
    ]);
    expect(data.gaps.map(({ part }) => part)).toContain('samples of GSE900');
    expect(ncbi.requests('datasets')).toHaveLength(0);
  });
});
