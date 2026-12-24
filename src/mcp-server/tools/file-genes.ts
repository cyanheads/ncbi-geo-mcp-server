/**
 * @fileoverview The rows of submitter tables that name the genes a caller asks for, and why a gene has none.
 * @module mcp-server/tools/file-genes
 */

import type { Cell } from '@/services/files/cells.js';
import { tokenFinder } from '@/services/files/row-filter.js';
import type { ResolvedGene } from '@/services/genes/gene-service.js';
import { rowIdsNamingGene } from '@/services/genes/platform-annotation-service.js';
import { plainText } from '@/services/ncbi/plain-text.js';
import type { GeneRef, OpenTable, TableColumn } from '@/services/ncbi/types.js';
import type { GeneLookups } from './gene-rows.js';

/** Identifiers to look for: in lower case, with the way they are written. */
type Tokens = ReadonlyMap<string, string>;

/** One input, and what can stand for it in a table. */
interface WantedGene {
  /** Other names. A row named by one can belong to another gene, so they count only when no {@link names} is found. */
  aliases: Tokens;
  candidates: GeneRef[];
  genes: GeneRef[];
  input: string;
  /** Whether every organism of the samples could be asked for the gene. */
  isAskedOfAll: boolean;
  names: Tokens;
}

const toTokens = (names: readonly string[]): Tokens =>
  new Map(names.map((name) => [name.toLowerCase(), name]));

/** A gene ID without the version a table's own are compared without. */
const withoutVersion = (input: string) => input.replace(/^(ENS[A-Z]*\d+)\.\d+$/i, '$1');

/** What to look for, from each organism's answer for every input. */
export function wantedGenes(inputs: readonly string[], lookups: GeneLookups): WantedGene[] {
  const answers = [...lookups.values()];
  return inputs.map((input, place) => {
    const found = answers.flatMap((answer) => answer?.[place] ?? []);
    const resolved = found.filter((one): one is ResolvedGene => one.status === 'resolved');
    const genes = resolved.map(({ gene }) => gene);
    const candidates = found.flatMap((one) => (one.status === 'ambiguous' ? one.candidates : []));
    // Where the input is itself an alias, it waits with the others. A name no organism knows is looked for as it is.
    const isAlias = resolved.length > 0 && resolved.every(({ as }) => as === 'alias');
    const isAmbiguous = resolved.length === 0 && candidates.length > 0;
    const asGiven = isAlias || isAmbiguous ? [] : [input, plainText(input)].map(withoutVersion);
    return {
      input,
      genes,
      candidates: genes.length > 0 ? [] : candidates,
      isAskedOfAll: answers.length > 0 && !answers.includes(undefined),
      names: toTokens([
        ...asGiven,
        ...genes.flatMap((gene) => [gene.geneId, ...rowIdsNamingGene(gene)]),
      ]),
      aliases: toTokens(genes.flatMap(({ synonyms }) => synonyms)),
    };
  });
}

export interface GeneMatch {
  candidates?: GeneRef[];
  /** The column that names the gene, by its name in a selection. */
  column?: string;
  /** The identifiers found, as NCBI writes them. */
  identifiers?: string[];
  input: string;
  /** Rows that name the gene, whatever else the call filters by. */
  rows: number;
  status: 'matched' | 'no_row' | 'not_searchable' | 'ambiguous' | 'unknown_gene';
}

/** A row that names a wanted gene. */
export interface GeneRow {
  cells: Cell[];
  /** The place of its table. */
  table: number;
}

export interface GeneSearch {
  /** Inputs whose rows were found by an alias alone. */
  byAlias: string[];
  matches: GeneMatch[];
  rows: GeneRow[];
  /** What selects the same rows again, for a load into SQL. */
  tokens: ReadonlySet<string>;
}

/**
 * Reads every table once for the rows of all genes. `columnNames` are the names of the tables' shared columns, by
 * place.
 */
export async function findGenes(
  tables: readonly OpenTable[],
  wanted: readonly WantedGene[],
  columnNames: readonly string[],
): Promise<GeneSearch> {
  const all = new Set(wanted.flatMap(({ names, aliases }) => [...names.keys(), ...aliases.keys()]));
  const found: (GeneRow & { places: Map<string, number> })[] = [];
  if (all.size > 0) {
    for (const [place, table] of tables.entries()) {
      const find = tokenFinder(table.columns, all);
      for await (const cells of table.rows()) {
        const tokens = find(cells);
        if (tokens.length === 0) continue;
        const places = new Map<string, number>();
        for (const { token, position } of tokens) {
          if (!places.has(token)) places.set(token, position);
        }
        found.push({ table: place, cells, places });
      }
    }
  }

  const present = new Set(found.flatMap(({ places }) => [...places.keys()]));
  const has = (tokens: Tokens) => [...tokens.keys()].some((token) => present.has(token));
  const byAlias: string[] = [];
  const used = new Set<string>();
  const matches = wanted.map((gene): GeneMatch => {
    const isByAlias = !has(gene.names) && has(gene.aliases);
    if (isByAlias) byAlias.push(gene.input);
    const tokens = isByAlias ? gene.aliases : gene.names;
    for (const token of tokens.keys()) used.add(token);

    const identifiers = [...tokens].filter(([token]) => present.has(token));
    const rows = found.filter(({ places }) => identifiers.some(([token]) => places.has(token)));
    const [first] = rows;
    if (!first) return { input: gene.input, rows: 0, ...problemOf(gene, tables) };
    const positions = identifiers.flatMap(([token]) => first.places.get(token) ?? []);
    const column = columnNames[Math.min(...positions)];
    return {
      input: gene.input,
      status: 'matched',
      rows: rows.length,
      ...(column !== undefined && { column }),
      identifiers: identifiers.map(([, written]) => written),
    };
  });
  return {
    matches,
    byAlias,
    tokens: used,
    rows: found.filter(({ places }) => [...places.keys()].some((token) => used.has(token))),
  };
}

function problemOf(
  { genes, candidates, isAskedOfAll }: WantedGene,
  tables: readonly OpenTable[],
): Pick<GeneMatch, 'status' | 'candidates'> {
  if (candidates.length > 0) return { status: 'ambiguous', candidates };
  if (!isAskedOfAll) return { status: 'not_searchable' };
  if (genes.length === 0) return { status: 'unknown_gene' };
  const isSearchable = tables.every(({ columns }) =>
    columns.some((column) => genes.some((gene) => canName(column, gene))),
  );
  return { status: isSearchable ? 'no_row' : 'not_searchable' };
}

/** Whether a column holds a kind of identifier that NCBI gives the gene. Without one, no row can be told to be its. */
function canName(
  { role, idType }: TableColumn,
  { symbol, locusTag, ensemblIds }: GeneRef,
): boolean {
  if (role !== 'identifier') return false;
  if (idType === 'symbol') return (symbol ?? locusTag) !== undefined;
  return idType === 'ensembl' ? ensemblIds.length > 0 : idType === 'gene_id';
}
