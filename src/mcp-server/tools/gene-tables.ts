/**
 * @fileoverview The tables that say which genes and microRNAs the rows of a matrix measure, and the rows they give each input.
 * @module mcp-server/tools/gene-tables
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { ResolvedGene } from '@/services/genes/gene-service.js';
import { HUMAN_GENE_TABLE_URL } from '@/services/genes/human-gene-table.js';
import {
  canNameGene,
  isMicroRna,
  type MicroRnaQuery,
  qualifiedMatureName,
  readMicroRnaQuery,
} from '@/services/genes/microrna-names.js';
import { findMicroRna, type MicroRnaRows, tellsMicroRnas } from '@/services/genes/microrna-rows.js';
import { findGeneRows, type GeneRow } from '@/services/genes/platform-annotation-service.js';
import { canIdentify } from '@/services/genes/systematic-ids.js';
import { optionalPart, remainingMs } from '@/services/ncbi/call-budget.js';
import { MATRIX_RESERVE_MS, OPTIONAL_PART_MARGIN_MS } from '@/services/ncbi/limits.js';
import type {
  FeatureAnnotation,
  Gap,
  HumanGeneTable,
  PlatformAnnotation,
} from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';

/** A table that says which genes a matrix's rows measure. */
export interface GeneSource {
  date?: string;
  source: 'ncbi' | 'submitter' | 'human_gene_table';
  url: string;
}

/** Tables of one matrix, and the rows they give each input. */
export interface GeneTables {
  annotation: ReadonlyMap<string, FeatureAnnotation>;
  /** Whether a table that could hold the genes was not read. */
  isIncomplete: boolean;
  /** What the tables have for each input that can name a microRNA. An input with rows of its gene can be left out. */
  microRnas: ReadonlyMap<string, MicroRnaRows>;
  /** Whether a table holds a kind of identifier known for these genes. */
  namesGenes(genes: readonly ResolvedGene[]): boolean;
  /** The annotation the row was matched by. */
  of(featureId: string): FeatureAnnotation | undefined;
  rows: ReadonlyMap<string, GeneRow[]>;
  sources: GeneSource[];
  /** Whether any table would have the microRNA an input names, if a row measured it. */
  tellsMicroRna(input: string): boolean;
}

/** What to find in the tables of a platform. */
interface TableQuery {
  genes: readonly ResolvedGene[];
  /** Everything asked for as a gene, microRNAs among it. */
  inputs: readonly string[];
  /** Inputs that NCBI knows no gene for. */
  unknown: readonly string[];
}

/**
 * NCBI's annotation of an array first, then the submitter's own table for the genes and microRNAs that has no row for.
 * Inputs that NCBI knows no gene for are looked for in NCBI's annotation, and in the submitter's table when there is
 * no other.
 */
export async function readPlatformTables(
  gpl: string,
  { genes, unknown, inputs }: TableQuery,
  isForNames: boolean,
  gaps: Gap[],
  ctx: Context,
): Promise<GeneTables> {
  const { platforms } = getServices();
  const missed: Gap[] = [];
  const rows = new Map<string, GeneRow[]>();
  const families = new Set<string>();
  const microRnas = new Map<string, MicroRnaRows>();
  const queries = new Map<string, MicroRnaQuery>(
    inputs.flatMap((input) => {
      const query = readMicroRnaQuery(input);
      return query ? [[input, query]] : [];
    }),
  );
  /** Looks for what has no row yet, and gives the rows it finds. */
  const findIn = (table: PlatformAnnotation): string[] => {
    const isOpen = (input: string) => !rows.get(input)?.length;
    const found = findGeneRows(
      table,
      genes.filter(({ input }) => isOpen(input)),
      unknown.filter(isOpen),
      families,
    );
    for (const [input, ofGene] of found) rows.set(input, ofGene);
    const named: string[] = [];
    for (const [input, query] of queries) {
      const before = microRnas.get(input);
      if (
        before?.featureIds.length ||
        !(isMicroRna(input) || isOpen(input) || query.name?.form === 'mature')
      )
        continue;
      let found = findMicroRna(table, query);
      if (!found.featureIds.length && query.name?.form === 'mature' && !query.name.species) {
        const qualified = qualifiedMatureName(
          query.name,
          genes.flatMap((resolved) => (resolved.input === input ? resolved.gene.synonyms : [])),
        );
        if (qualified) {
          const named = findMicroRna(table, { name: qualified });
          if (named.featureIds.length) found = named;
        }
      }
      const { featureIds } = found;
      const near = new Set([...(before?.nearNames ?? []), ...found.nearNames]);
      microRnas.set(input, { ...found, nearNames: featureIds.length > 0 ? [] : [...near] });
      named.push(...featureIds);
    }
    return [...named, ...[...found.values()].flat().map(({ featureId }) => featureId)];
  };

  // EPIC annotation alone can consume the call. Smaller platforms may still need a lookup late in it.
  const epic = gpl === 'GPL21145' || gpl === 'GPL23976' || gpl === 'GPL33022';
  const deadline = () =>
    epic
      ? { maxMs: Math.max(0, remainingMs(ctx) - OPTIONAL_PART_MARGIN_MS - MATRIX_RESERVE_MS) }
      : undefined;
  const ncbi = await optionalPart(
    `NCBI's gene table of ${gpl}`,
    missed,
    ctx,
    (part) => platforms.ncbi(gpl, part),
    deadline(),
  );
  if (ncbi) findIn(ncbi);
  const isMissing =
    genes.some(({ input }) => !isMicroRna(input) && !rows.get(input)?.length) ||
    inputs.some(
      (input) =>
        isMicroRna(input) &&
        !microRnas.get(input)?.featureIds.length &&
        // NCBI annotates arrays of genes. The rows it gives the microRNA's gene are those there are.
        !(canNameGene(input) && rows.get(input)?.length),
    );
  const submitter =
    isMissing || (!ncbi && (isForNames || unknown.length > 0))
      ? await optionalPart(
          `the submitter's gene table of ${gpl}`,
          missed,
          ctx,
          (part) => platforms.submitter(gpl, part),
          deadline(),
        )
      : undefined;
  const bySubmitter = new Set(submitter && findIn(submitter));
  gaps.push(...missed);

  const read = [ncbi, submitter].filter((table) => table !== undefined);
  return {
    rows,
    microRnas,
    annotation: (ncbi ?? submitter)?.byFeature ?? new Map(),
    isIncomplete: missed.length > 0,
    namesGenes: (wanted) => wanted.some(({ gene }) => canIdentify(gene, families)),
    sources: read.map(sourceOf),
    tellsMicroRna(input) {
      const query = queries.get(input);
      return query !== undefined && read.some((table) => tellsMicroRnas(table, query));
    },
    of(featureId) {
      const [first, second] = read.map(({ byFeature }) => byFeature.get(featureId));
      if (!first || !second) return first ?? second;
      return bySubmitter.has(featureId) ? joined(first, second) : first;
    },
  };
}

function sourceOf({ source, date, url }: PlatformAnnotation): GeneSource {
  return { source, ...(date && { date }), url };
}

/** What two tables say about one row. */
function joined(a: FeatureAnnotation, b: FeatureAnnotation): FeatureAnnotation {
  const union = (one: string[], other: string[]) => [...new Set([...one, ...other])];
  return {
    featureId: a.featureId,
    geneIds: union(a.geneIds, b.geneIds),
    symbols: union(a.symbols, b.symbols),
    locusTags: union(a.locusTags ?? [], b.locusTags ?? []),
    ensemblIds: union(a.ensemblIds, b.ensemblIds),
    ...((a.site || b.site) && { site: a.site ?? b.site }),
    ...((a.transcripts || b.transcripts) && { transcripts: a.transcripts ?? b.transcripts }),
    ...((a.microRNAs || b.microRNAs) && {
      microRNAs: union(a.microRNAs ?? [], b.microRNAs ?? []),
    }),
  };
}

/** The rows of NCBI's count files are Gene IDs. The human gene table names them, and says which there are. */
export async function readHumanTable(
  genes: ResolvedGene[],
  gaps: Gap[],
  ctx: Context,
): Promise<GeneTables> {
  const table = await optionalPart('human gene table', gaps, ctx, (part) =>
    getServices().genes.humanTable(part),
  );
  const annotation = new Map(
    Array.from(table?.byId.values() ?? [], ({ geneId, symbol, ensemblIds }) => [
      geneId,
      { featureId: geneId, geneIds: [geneId], symbols: symbol ? [symbol] : [], ensemblIds },
    ]),
  );
  return {
    annotation,
    rows: new Map(genes.map((gene) => [gene.input, countRows(gene, table)])),
    microRnas: new Map(),
    isIncomplete: !table,
    namesGenes: () => true,
    tellsMicroRna: () => false,
    sources: table
      ? [{ source: 'human_gene_table', date: table.date, url: HUMAN_GENE_TABLE_URL }]
      : [],
    of: (featureId) => annotation.get(featureId),
  };
}

/** A gene's rows in a count file: its Gene ID or, for a gene renumbered since the table was made, its symbol's. */
function countRows(
  { input, as, gene }: ResolvedGene,
  table: HumanGeneTable | undefined,
): GeneRow[] {
  // NCBI answers a merged Gene ID with the one it became, while the files can still hold the old one.
  const ids = new Set([gene.geneId, ...(as === 'gene_id' ? [input] : [])]);
  const known = [...ids].filter((id) => !table || table.byId.has(id));
  if (known.length > 0) return known.map((featureId) => ({ featureId, via: 'gene_id' }));
  const symbol = gene.symbol?.toLowerCase();
  const namesakes = symbol === undefined ? [] : (table?.byName.get(symbol) ?? []);
  return namesakes
    .filter((other) => other.symbol?.toLowerCase() === symbol)
    .map(({ geneId }) => ({ featureId: geneId, via: 'symbol' }));
}
