/**
 * @fileoverview The rows of submitter tables that name the genes and microRNAs a caller asks for, and why one has none.
 * @module mcp-server/tools/file-genes
 */

import type { Cell } from '@/services/files/cells.js';
import {
  geneRowToken,
  microRnaFinder,
  microRnaSymbolFinder,
  microRnaToken,
  tokenFinder,
} from '@/services/files/row-filter.js';
import {
  canNameGene,
  isMicroRna,
  type MicroRnaName,
  type MicroRnaQuery,
  matureOfStemLoop,
  nearMicroRnas,
  qualifiedMatureName,
  readMicroRnaQuery,
  textsOf,
} from '@/services/genes/microrna-names.js';
import { rowIdsNamingGene } from '@/services/genes/platform-annotation-service.js';
import { canIdentify, ensemblGene, mappedCopyGene } from '@/services/genes/systematic-ids.js';
import { plainText } from '@/services/ncbi/plain-text.js';
import type { GeneRef, OpenTable } from '@/services/ncbi/types.js';
import { type GeneLookups, genesNamed } from './gene-rows.js';
import type { StemLoopMatch } from './stem-loops.js';

/** Identifiers to look for: in lower case, or as {@link microRnaToken} has them, with the way they are written. */
type Tokens = ReadonlyMap<string, string>;

/** One input, and what can stand for it in a table. */
interface WantedGene {
  /** Other names. A row named by one can belong to another gene, so they count only when nothing else is found. */
  aliases: Tokens;
  /** Genes the input can mean, to list when it has no row. */
  candidates: GeneRef[];
  genes: GeneRef[];
  input: string;
  /** Whether every organism of the samples could be asked for the gene. */
  isAskedOfAll: boolean;
  /** The microRNA the input can name, whether or not it is a gene first. */
  microRna?: MicroRnaQuery;
  names: Tokens;
  /** For a microRNA, the identifiers of its gene. They count only when no {@link names} is found. */
  ofGene?: Tokens;
  /** An otherwise identical mature name with its species supplied by a resolved synonym. */
  qualified?: Tokens;
}

const NO_TOKENS: Tokens = new Map();

const toTokens = (names: readonly string[]): Tokens =>
  new Map(names.map((name) => [name.toLowerCase(), name]));

/** A gene ID without the version a table's own are compared without. */
const withoutVersion = (input: string) => ensemblGene(input) ?? input;

/** A microRNA by its token, written as the caller has it. */
const microRnaTokens = (query: MicroRnaQuery): Tokens =>
  new Map([[microRnaToken(query), query.accession ?? query.name.text]]);

/** What `hsa-miR-21` finds in a file of genes. A row that names a microRNA is the stem-loop's or another strand's. */
const inGeneRows = (names: readonly string[]): Tokens =>
  new Map(Array.from(toTokens(names), ([token, name]) => [geneRowToken(token), name]));

/**
 * The aliases of a gene that was asked for as a microRNA, `hsa-mir-21` or `miR-21`. Those that name microRNAs are
 * looked for as such, and only in the form asked for: `mir` never finds `miR`, though it is the same gene's.
 */
function aliasesOfForm(asked: MicroRnaQuery, synonyms: readonly string[]): Tokens {
  const form = asked.name?.form;
  const all = synonyms.flatMap((synonym): [string, string][] => {
    const read = readMicroRnaQuery(synonym);
    if (!read) return [[synonym.toLowerCase(), synonym]];
    const isOfForm = form === 'unclear' || read.name?.form === form;
    return isOfForm ? [[microRnaToken(read), synonym]] : [];
  });
  return new Map([...all, ...microRnaTokens(asked)]);
}

/** What to look for, from each organism's answer for every input. A microRNA needs no answer. */
export function wantedGenes(inputs: readonly string[], lookups: GeneLookups): WantedGene[] {
  const answers = [...lookups.values()];
  const isAskedOfAll = answers.length > 0 && !answers.includes(undefined);
  return inputs.map((input, place) => {
    const found = answers.flatMap((answer) => answer?.[place] ?? []);
    const resolved = found.filter((one) => one.status === 'resolved');
    const genes = [...new Map(resolved.map(({ gene }) => [gene.geneId, gene])).values()];
    const identifiers = genes.flatMap((gene) => [gene.geneId, ...rowIdsNamingGene(gene)]);
    const synonyms = genes.flatMap((gene) => gene.synonyms);
    const candidates = found.flatMap((one) => (one.status === 'ambiguous' ? one.candidates : []));
    const microRna = readMicroRnaQuery(input);
    if (microRna && (microRna.accession || microRna.name?.form === 'mature')) {
      const qualified = microRna.name && qualifiedMatureName(microRna.name, synonyms);
      return {
        input,
        microRna,
        genes,
        candidates: isMicroRna(input) ? genesNamed(found) : candidates,
        isAskedOfAll,
        names: microRnaTokens(microRna),
        ...(qualified && { qualified: microRnaTokens({ name: qualified }) }),
        ofGene: inGeneRows(identifiers),
        // Those that name a microRNA are the stem-loop's names, or this one's without its species.
        aliases: inGeneRows(synonyms.filter((name) => !readMicroRnaQuery(name))),
      };
    }
    // Where the input is itself an alias, it waits with the others. A name no organism knows is looked for as it is.
    const isAlias = resolved.length > 0 && resolved.every(({ as }) => as === 'alias');
    const isAmbiguous = resolved.length === 0 && candidates.length > 0;
    const text = plainText(input);
    // A remapping or PAR suffix identifies one row. The resolved gene alone cannot distinguish it.
    if (mappedCopyGene(text)) {
      return {
        input,
        genes,
        candidates,
        isAskedOfAll,
        names: toTokens([text]),
        aliases: NO_TOKENS,
      };
    }
    const asGiven = isAlias || isAmbiguous || microRna ? [] : [input, text].map(withoutVersion);
    return {
      input,
      ...(microRna && { microRna }),
      genes,
      candidates: genes.length > 0 ? [] : candidates,
      isAskedOfAll,
      names: new Map([
        ...toTokens([...asGiven, ...identifiers]),
        ...(microRna && genes.length === 0 ? microRnaTokens(microRna) : []),
      ]),
      aliases: microRna ? aliasesOfForm(microRna, synonyms) : toTokens(synonyms),
    };
  });
}

export interface GeneMatch {
  candidates?: GeneRef[];
  /** The column that names the gene, by its name in a selection. */
  column?: string;
  genes?: Pick<GeneRef, 'geneId' | 'symbol'>[];
  /** The identifiers found, as NCBI writes them, and microRNAs as the file does. */
  identifiers?: string[];
  input: string;
  /** MicroRNAs the file names that can be the one asked for. */
  nearNames?: string[];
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
  /** Inputs whose rows are those of a stem-loop, where the files name its mature microRNAs too. */
  stemLoops: StemLoopMatch[];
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
  const all = new Set(
    wanted.flatMap(({ names, qualified = NO_TOKENS, ofGene = NO_TOKENS, aliases }) =>
      [names, qualified, ofGene, aliases].flatMap((tokens) => [...tokens.keys()]),
    ),
  );
  const found: (GeneRow & { places: Map<string, number> })[] = [];
  const inFile: FileMicroRnas = { names: new Map(), symbols: new Map(), texts: new Map() };
  const hasMicroRna = wanted.some(
    ({ microRna, aliases }) => microRna || [...aliases.values()].some(readMicroRnaQuery),
  );
  const spellings = new Map<string, Set<string>>();
  const families = tables.map(() => new Set<string>());
  if (all.size > 0) {
    for (const [place, table] of tables.entries()) {
      const find = tokenFinder(table.columns, all, families[place]);
      const findMicroRnas = hasMicroRna ? microRnaFinder(table.columns) : undefined;
      const findSymbols = hasMicroRna ? microRnaSymbolFinder(table.columns) : undefined;
      for await (const cells of table.rows()) {
        for (const { token, name, text } of findMicroRnas?.(cells) ?? []) {
          const key = text.toLowerCase();
          if (all.has(key)) spellings.set(key, (spellings.get(key) ?? new Set()).add(text));
          if (inFile.texts.has(token)) continue;
          inFile.texts.set(token, text);
          if (name) inFile.names.set(token, name);
        }
        for (const name of findSymbols?.(cells) ?? []) inFile.symbols.set(name.key, name);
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
  const stemLoops: StemLoopMatch[] = [];
  const used = new Set<string>();
  const matches = wanted.map((gene): GeneMatch => {
    const { names, qualified = NO_TOKENS, ofGene = NO_TOKENS, aliases } = gene;
    const tokens = [names, qualified, ofGene, aliases].find(has) ?? names;
    if (tokens === aliases) byAlias.push(gene.input);
    for (const token of tokens.keys()) used.add(token);

    const identifiers = [...tokens].filter(([token]) => present.has(token));
    const rows = found.filter(({ places }) => identifiers.some(([token]) => places.has(token)));
    const [first] = rows;
    const genes = gene.genes.map(({ geneId, symbol }) => ({ geneId, ...(symbol && { symbol }) }));
    const resolution = { input: gene.input, ...(genes.length > 0 && { genes }) };
    if (!first) return { ...resolution, rows: 0, ...problemOf(gene, families, inFile) };
    const { name } = gene.microRna ?? {};
    if (name && identifiers.every(([token]) => inFile.texts.has(token))) {
      const matureNames = matureOfStemLoop(name, inFile.names.values());
      if (matureNames.length > 0) stemLoops.push({ input: gene.input, matureNames });
    }
    const positions = identifiers.flatMap(([token]) => first.places.get(token) ?? []);
    const column = columnNames[Math.min(...positions)];
    return {
      ...resolution,
      status: 'matched',
      rows: rows.length,
      ...(column !== undefined && { column }),
      identifiers: identifiers.flatMap(([token, written]) => {
        const names = spellings.get(token);
        return names ? [...names] : [inFile.texts.get(token) ?? written];
      }),
    };
  });
  return {
    matches,
    byAlias,
    stemLoops,
    tokens: used,
    rows: found.filter(({ places }) => [...places.keys()].some((token) => used.has(token))),
  };
}

/** The microRNAs the files name, by token. */
interface FileMicroRnas {
  /** Without those named by accession. */
  names: Map<string, MicroRnaName>;
  /** Those that rows have as symbols of genes, by key. They can be a microRNA's, and do not say that it is. */
  symbols: Map<string, MicroRnaName>;
  /** As the first row with it writes it. */
  texts: Map<string, string>;
}

function problemOf(
  gene: WantedGene,
  tables: readonly ReadonlySet<string>[],
  inFile: FileMicroRnas,
): Pick<GeneMatch, 'status' | 'candidates' | 'nearNames'> {
  const { name, accession } = gene.microRna ?? {};
  const known = [...inFile.symbols.values(), ...inFile.names.values()];
  const near = name ? textsOf(nearMicroRnas(name, known)) : [];
  const nearNames = near.length > 0 && { nearNames: near };
  if (!isMicroRna(gene.input)) return { ...geneProblemOf(gene, tables), ...nearNames };
  const candidates = gene.candidates.length > 0 && { candidates: gene.candidates };
  if (nearNames) return { status: 'ambiguous', ...candidates, ...nearNames };
  // That no row has it says something only where rows have its kind: a name, or an accession.
  const kindOf = (text = '') => text.replace(/\d{7}$/, '');
  const hasKind = accession
    ? [...inFile.texts.values()].some((text) => kindOf(text) === kindOf(accession))
    : [...inFile.names.values()].some(({ form }) => form !== 'stem_loop');
  if (hasKind) return { status: 'no_row', ...candidates };
  if (gene.candidates.length > gene.genes.length) return { status: 'ambiguous', ...candidates };
  // NCBI has a name without a strand as an alias, so a file of genes can lack the gene it is of.
  const isGene = canNameGene(gene.input) && gene.genes.length > 0;
  const { status } = isGene
    ? geneProblemOf({ ...gene, candidates: [] }, tables)
    : ({ status: 'not_searchable' } as const);
  return { status, ...candidates };
}

function geneProblemOf(
  { input, genes, candidates, isAskedOfAll }: WantedGene,
  tables: readonly ReadonlySet<string>[],
): Pick<GeneMatch, 'status' | 'candidates'> {
  if (candidates.length > 0) return { status: 'ambiguous', candidates };
  if (!isAskedOfAll) return { status: 'not_searchable' };
  if (genes.length === 0) return { status: 'unknown_gene' };
  if (mappedCopyGene(plainText(input)) && !tables.every((families) => families.has('ensembl')))
    return { status: 'not_searchable' };
  const isSearchable = tables.every((families) =>
    genes.some((gene) => canIdentify(gene, families)),
  );
  return { status: isSearchable ? 'no_row' : 'not_searchable' };
}
