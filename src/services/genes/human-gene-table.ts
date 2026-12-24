/**
 * @fileoverview NCBI's human gene table: the 39,376 genes its RNA-seq count files have a row for.
 * @module services/genes/human-gene-table
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { modifiedDate } from '@/services/ncbi/dates.js';
import { STATIC_HOST, STATIC_URL } from '@/services/ncbi/hosts.js';
import { PLATFORM_TABLE_LIMITS } from '@/services/ncbi/limits.js';
import { decodedChunks, textLines } from '@/services/ncbi/read-body.js';
import { retryRead } from '@/services/ncbi/retry-read.js';
import type { GeneRef, HumanGeneTable } from '@/services/ncbi/types.js';
import { unrecognizedAnswer, upstreamUnavailable } from '@/services/ncbi/upstream-errors.js';
import { getServices } from '@/services/services.js';

export const HUMAN_GENE_TABLE_URL = `${STATIC_URL}rnaseq_counts/annot/Human.GRCh38.p13.annot.tsv.gz`;

export const HUMAN_TAX_ID = 9606;

/**
 * Downloads and indexes the table. Keys of `byName` are symbols and synonyms in lower case; those of `byEnsembl`
 * are Ensembl gene IDs without a version. A third of the genes have no Ensembl ID in it.
 */
export function readHumanGeneTable(ctx: Context): Promise<HumanGeneTable> {
  return retryRead('read the human gene table', ctx, async () => {
    const { http } = getServices();
    const response = await http.staticFile(HUMAN_GENE_TABLE_URL, { allow404: true }, ctx);
    if (!response) throw upstreamUnavailable(STATIC_HOST, 'no longer has the human gene table');
    const date = modifiedDate(response);
    if (!date) throw unrecognizedAnswer(STATIC_HOST);

    const table: HumanGeneTable = {
      date,
      byId: new Map(),
      byName: new Map(),
      byEnsembl: new Map(),
    };
    let columns: Columns | undefined;
    for await (const line of textLines(decodedChunks(response, PLATFORM_TABLE_LIMITS, ctx))) {
      const cells = line.split('\t');
      if (columns) addGene(table, readGene(cells, columns));
      else columns = readColumns(cells);
    }
    if (table.byId.size === 0) throw unrecognizedAnswer(STATIC_HOST);
    return table;
  });
}

interface Columns {
  description: number;
  ensembl: number;
  geneId: number;
  symbol: number;
  synonyms: number;
}

function readColumns(header: string[]): Columns {
  const at = (name: string) => {
    const index = header.indexOf(name);
    if (index === -1) throw unrecognizedAnswer(STATIC_HOST);
    return index;
  };
  return {
    geneId: at('GeneID'),
    symbol: at('Symbol'),
    description: at('Description'),
    synonyms: at('Synonyms'),
    ensembl: at('EnsemblGeneID'),
  };
}

function readGene(cells: string[], columns: Columns): GeneRef {
  // A copy: a slice of the line would keep the text it was cut from in memory for as long as the table is cached.
  const cell = (index: number) => Buffer.from(cells[index] ?? '').toString();
  const geneId = cell(columns.geneId);
  if (!/^\d+$/.test(geneId)) throw unrecognizedAnswer(STATIC_HOST);
  const symbol = cell(columns.symbol);
  const description = cell(columns.description);
  return {
    taxId: HUMAN_TAX_ID,
    geneId,
    ...(symbol && { symbol }),
    synonyms: cell(columns.synonyms).split('|').filter(Boolean),
    ensemblIds: [cell(columns.ensembl)].filter(Boolean),
    ...(description && { description }),
  };
}

function addGene(table: HumanGeneTable, gene: GeneRef): void {
  table.byId.set(gene.geneId, gene);
  const names = [...(gene.symbol ? [gene.symbol] : []), ...gene.synonyms];
  for (const name of new Set(names.map((text) => text.toLowerCase()))) {
    addTo(table.byName, name, gene);
  }
  for (const id of gene.ensemblIds) addTo(table.byEnsembl, id, gene);
}

function addTo(index: Map<string, GeneRef[]>, key: string, gene: GeneRef): void {
  const genes = index.get(key);
  if (genes) genes.push(gene);
  else index.set(key, [gene]);
}
