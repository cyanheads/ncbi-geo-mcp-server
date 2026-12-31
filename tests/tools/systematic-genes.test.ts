/**
 * @fileoverview Systematic gene IDs in staged rows and in a combined genes and features selection.
 * @module tests/tools/systematic-genes.test
 */

import { describe, expect, it } from 'vitest';
import { getExpressionTool } from '@/mcp-server/tools/definitions/get-expression.tool.js';
import { readFileTool } from '@/mcp-server/tools/definitions/read-file.tool.js';
import { useCanvas } from '../helpers/canvas.js';
import {
  HUMAN_TABLE_PATH,
  serveArrays,
  serveGeneNames,
  serveNoAnnotation,
  serveSubmitterTable,
} from '../helpers/expression-data.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { gz, lines } from '../helpers/fixtures.js';
import { useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';
import { serveFile, serveStudies, tsv } from '../helpers/submitter-files.js';
import { callTool } from '../helpers/tool-calls.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();
const samples = [{ gsm: 'GSM901', title: 'S1' }];
const study = 'GSE900';

describe('gene selections across pages', () => {
  const canvas = useCanvas();
  it('keeps a remapped Ensembl identifier distinct from its PAR copy on both surfaces and in SQL', async () => {
    const file = 'GSE900_counts.txt.gz';
    const id = 'ENSG00000002586.18_2';
    const copy = 'ENSG00000002586.18_2_PAR_Y';
    const literal = 'ENSG00000000003.14_1';
    serveStudies(ncbi, { gse: study, samples });
    serveFile(ncbi, file, tsv(['name', 'S1'], [id, 1], [copy, 2], [literal, 3]));
    ncbi.file(
      HUMAN_TABLE_PATH,
      gz(
        lines(
          'GeneID\tSymbol\tDescription\tSynonyms\tGeneType\tEnsemblGeneID\tStatus',
          '4267\tCD99\t\t\tprotein-coding\tENSG00000002586\tactive',
          '7105\tTSPAN6\t\t\tprotein-coding\tENSG00000000003\tactive',
        ),
      ),
    );
    const { data, text } = await clock.settle(
      callTool(readFileTool, { files: [file], genes: [copy, literal], stage: true, limit: 1 }),
    );
    expect(data.rows).toEqual([[copy, '2']]);
    expect(data.geneMatches).toMatchObject([
      { rows: 1, identifiers: [copy], genes: [{ geneId: '4267', symbol: 'CD99' }] },
      { rows: 1, identifiers: [literal] },
    ]);
    expect(text).toContain(literal);
    const { canvasId = '', tables = [] } = data.staged ?? {};
    const table = tables.find(({ name }) => !/_(?:samples|columns)$/.test(name));
    expect(await canvas.rows({ canvasId }, `SELECT name FROM ${table?.name} ORDER BY 1`)).toEqual([
      { name: literal },
      { name: copy },
    ]);
    const together = await clock.settle(
      callTool(readFileTool, { files: [file], genes: [copy, id, 'ENSG00000002586'] }),
    );
    expect(together.data.geneMatches).toMatchObject([
      { rows: 1, identifiers: [copy] },
      { rows: 1, identifiers: [id] },
      { rows: 2 },
    ]);
    const only = 'GSE900_one.txt.gz';
    serveFile(ncbi, only, tsv(['name', 'S1'], [id, 1], [literal, 3]));
    const absent = await clock.settle(
      callTool(readFileTool, { files: [only], genes: [copy, 'ENSG00000002586'] }),
    );
    expect(absent.data.geneMatches).toMatchObject([{ rows: 0 }, { rows: 1 }]);
    const other = 'GSE900_other.txt.gz';
    serveFile(ncbi, other, tsv(['name', 'S1'], [copy, 2], [literal, 3]));
    const reverse = await clock.settle(callTool(readFileTool, { files: [other], genes: [id] }));
    expect(reverse.data.rows).toEqual([]);
    expect(reverse.data.geneMatches[0]?.status).toBe('no_row');
    const symbols = 'GSE900_symbols.txt.gz';
    serveFile(ncbi, symbols, tsv(['Gene', 'S1'], ['CD99', 7]));
    const generic = await clock.settle(
      callTool(readFileTool, { files: [symbols], genes: [copy, 'ENSG00000002586'] }),
    );
    expect(generic.data.geneMatches).toMatchObject([
      { status: 'not_searchable', rows: 0 },
      { status: 'matched', rows: 1 },
    ]);
  });

  it('stages the full union at both input limits and keeps feature IDs exact', async () => {
    const genes = Array.from({ length: 500 }, (_, i) => `GENE${i}`);
    const features = Array.from({ length: 500 }, (_, i) => `p${i}`);
    features[499] = 'AT5G10140';
    const values = features.slice(0, -1).map((id, i) => [id, i] as const);
    serveArrays(ncbi, {
      gse: study,
      samples,
      values: { GPL1: [...values, ['AT5G10140.1', 10], ['AT5G10140.2', 11]] },
    });
    serveNoAnnotation(ncbi, 'GPL1');
    serveSubmitterTable(ncbi, 'GPL1', ['Gene'], [['p1', 'AT3G05730.1']]);
    for (let start = 0; start < 500; start += 100) {
      const names = genes.slice(start, start + 100);
      serveGeneNames(
        ncbi,
        names,
        names.map((symbol, i) => ({
          symbol,
          id: String(1 + start + i),
          ...(symbol === 'GENE499' && { locusTag: 'AT5G10140' }),
        })),
      );
    }
    const { data, text } = await clock.settle(
      callTool(getExpressionTool, { study, genes, features, stage: true }),
    );
    expect(data.matrices[0]?.features).toHaveLength(25);
    expect(data.matrices[0]?.totalFeatures).toBe(501);
    expect(data.nextOffset).toBe(25);
    expect(data.unresolved).toHaveLength(500);
    expect(data.unresolved.at(-1)).toMatchObject({ input: 'AT5G10140', reason: 'unknown_feature' });
    expect(text).toContain('GENE498');
    expect(text).toContain('platform_not_annotated');
    expect(ncbi.requests('datasets')).toHaveLength(5);
    const { canvasId = '', tables = [] } = data.staged ?? {};
    const wide = tables.find(({ name }) => name.endsWith('_wide'));
    expect(wide?.rows).toBe(501);
    expect(
      await canvas.rows(
        { canvasId },
        `SELECT feature_id, symbol FROM ${wide?.name} WHERE gene_id = '500' ORDER BY 1`,
      ),
    ).toEqual([
      { feature_id: 'AT5G10140.1', symbol: 'GENE499' },
      { feature_id: 'AT5G10140.2', symbol: 'GENE499' },
    ]);
  });

  it('keeps an incompatible file distinct from a mixed gene column, including when stacked', async () => {
    const first = 'GSE900_counts.txt.gz';
    const second = 'GSE900_other.txt.gz';
    serveStudies(ncbi, { gse: study, samples });
    serveFile(ncbi, first, tsv(['Gene', 'S1'], ['Gm12345', 1], ['AT3G05730.1', 2]));
    serveFile(ncbi, second, tsv(['Gene', 'S1'], ['AT5G10140.1', 3], ['AT3G05730.1', 4]));
    const genes = ['TP53', 'FLC'];
    serveGeneNames(ncbi, genes, [
      { id: '7157', symbol: 'TP53' },
      { id: '830878', symbol: 'FLC', locusTag: 'AT5G10140' },
    ]);
    const mixed = await clock.settle(callTool(readFileTool, { files: [first], genes }));
    expect(mixed.data.geneMatches.map(({ status }) => status)).toEqual(['no_row', 'no_row']);
    const stacked = await clock.settle(
      callTool(readFileTool, { files: [first, second], genes, stage: true }),
    );
    expect(stacked.data.geneMatches.map(({ status }) => status)).toEqual([
      'not_searchable',
      'matched',
    ]);
    const { canvasId = '', tables = [] } = stacked.data.staged ?? {};
    const table = tables.find(({ name }) => name.includes('_files_') && !name.endsWith('_columns'));
    expect(await canvas.rows({ canvasId }, `SELECT gene FROM ${table?.name}`)).toEqual([
      { gene: 'AT5G10140.1' },
    ]);
  });
});
