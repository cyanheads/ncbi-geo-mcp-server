/**
 * @fileoverview From the genes and row IDs a caller asks for to the rows of one matrix, and why the others have none.
 * @module mcp-server/tools/gene-rows
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { ResolvedGene } from '@/services/genes/gene-service.js';
import { HUMAN_GENE_TABLE_URL } from '@/services/genes/human-gene-table.js';
import {
  findGeneRows,
  type GeneRow,
  rowIdsNamingGene,
} from '@/services/genes/platform-annotation-service.js';
import { optionalPart } from '@/services/ncbi/call-budget.js';
import type {
  FeatureAnnotation,
  Gap,
  GeneRef,
  GeneResolution,
  HumanGeneTable,
  MatrixRef,
  PlatformAnnotation,
} from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';

/** The rows a caller asks for. */
export interface RowQuery {
  features: readonly string[];
  genes: readonly string[];
}

/** What a caller's input was read as. */
export type InputKind = ResolvedGene['as'] | 'feature_id';

/** What ties a row to the gene. */
export type RowLink = GeneRow['via'] | 'feature_id';

export interface NamedGene {
  geneId?: string;
  symbol?: string;
}

export interface FoundRow {
  featureId: string;
  genes: NamedGene[];
  matched: { input: string; as: InputKind; via: RowLink }[];
}

export type UnresolvedReason =
  | 'unknown_gene'
  | 'ambiguous'
  | 'not_measured'
  | 'not_checked'
  | 'platform_not_annotated'
  | 'unknown_feature';

export interface Unresolved {
  candidates?: GeneRef[];
  input: string;
  platform?: string;
  reason: UnresolvedReason;
}

/** A table that says which genes a matrix's rows measure. */
export interface GeneSource {
  date?: string;
  source: 'ncbi' | 'submitter' | 'human_gene_table';
  url: string;
}

/** Each organism's answer for every gene, in the order asked; `undefined` when its genes could not be looked up. */
export type GeneLookups = ReadonlyMap<string, readonly GeneResolution[] | undefined>;

/** An organism of a matrix as a reader knows it. It is a taxonomy ID while the platform's summary cannot be read. */
export function organismName(organism: string): string {
  return /^\d+$/.test(organism) ? `taxonomy ID ${organism}` : organism;
}

/**
 * Looks the genes up in each organism. One that fails is a gap, unless all do: then nothing is known, and the
 * first failure is thrown. `mayFail` keeps the gaps instead, for a call that asks for more than genes.
 */
export async function lookUpGenes(
  genes: readonly string[],
  organisms: Iterable<string>,
  { mayFail, gaps }: { mayFail: boolean; gaps: Gap[] },
  ctx: Context,
): Promise<GeneLookups> {
  const names = genes.length > 0 ? [...new Set(organisms)] : [];
  const failures: unknown[] = [];
  const lookups = await Promise.all(
    names.map(async (organism) => {
      const part = `genes of ${organismName(organism)}`;
      const found = await optionalPart(part, gaps, ctx, async (partCtx) => {
        try {
          return await getServices().genes.resolve([...genes], organism, partCtx);
        } catch (error) {
          failures.push(error);
          throw error;
        }
      });
      gaps.push(...(found?.gaps ?? []));
      return [organism, found?.genes] as const;
    }),
  );
  if (!mayFail && names.length > 0 && failures.length === names.length) throw failures[0];
  return new Map(lookups);
}

interface Candidate {
  as: InputKind;
  featureId: string;
  via: RowLink;
}

/** The rows one input may have, and what is wrong when the matrix has none of them. */
interface InputPlan {
  candidates: Candidate[];
  input: string;
  problem: Pick<Unresolved, 'reason' | 'candidates'>;
  resolved: ResolvedGene[];
}

/** Which rows to read from one matrix, and what the rows it turns out to have mean. */
export interface RowPlan {
  /** The genes of every row, for loading a whole matrix. */
  annotation: ReadonlyMap<string, FeatureAnnotation>;
  /** Row IDs to read. The matrix may lack some. */
  rowIds: ReadonlySet<string>;
  /** The rows the matrix has, in the order of the inputs and then of the file, and the genes without one. */
  settle(rows: ReadonlyMap<string, unknown>): {
    found: FoundRow[];
    /** Genes with more than one row, by symbol, and how many. */
    repeated: Map<string, number>;
    unresolved: Unresolved[];
  };
  sources: GeneSource[];
  /** The genes whose names are the problem, for a matrix that was not read. */
  unresolvedNames: Unresolved[];
}

/** Tables of one matrix, and the rows they give each input. */
interface GeneTables {
  annotation: ReadonlyMap<string, FeatureAnnotation>;
  /** Whether a table that could hold the genes was not read. */
  isIncomplete: boolean;
  /** Whether any table has a column of genes. */
  namesGenes: boolean;
  /** The annotation the row was matched by. */
  of(featureId: string): FeatureAnnotation | undefined;
  rows: ReadonlyMap<string, GeneRow[]>;
  sources: GeneSource[];
}

/**
 * Finds the rows of a matrix for each input, through the gene tables in their order. Without genes, features, or
 * a whole load to name, no table is read.
 */
export async function planRows(
  ref: MatrixRef,
  query: RowQuery,
  lookups: GeneLookups,
  gaps: Gap[],
  ctx: Context,
): Promise<RowPlan> {
  const answers = ref.organisms.map((organism) => lookups.get(organism));
  const lookupFailed = answers.length === 0 || answers.includes(undefined);
  const resolutions = query.genes.map((_, place) =>
    answers.flatMap((answer) => answer?.[place] ?? []),
  );
  const resolved = resolutions.map((found) => found.filter(isResolved));
  const unknown = query.genes.filter((_, place) =>
    (resolutions[place] ?? []).every(({ status }) => status === 'unknown_gene'),
  );

  // Rows asked for by ID, and those of a whole matrix, still need their genes named.
  const needsNames = query.features.length > 0 || query.genes.length === 0;
  const tables = ref.platform
    ? await readPlatformTables(ref.platform, resolved.flat(), unknown, needsNames, gaps, ctx)
    : await readHumanTable(resolved.flat(), gaps, ctx);

  const plans = query.genes.map((input, place): InputPlan => {
    const genes = resolved[place] ?? [];
    const rows = tables.rows.get(input) ?? [];
    return {
      input,
      resolved: genes,
      candidates:
        rows.length > 0
          ? rows.map((row) => ({ ...row, as: kindOf(genes, row, tables) }))
          : rowsByName(ref, input, genes, resolutions[place] ?? []),
      problem: problemOf(genes, rows, resolutions[place] ?? [], lookupFailed, tables),
    };
  });
  const about = ref.platform && { platform: ref.platform };

  return {
    annotation: tables.annotation,
    sources: tables.sources,
    rowIds: new Set([
      ...plans.flatMap(({ candidates }) => candidates.map(({ featureId }) => featureId)),
      ...query.features.flatMap((featureId) => [featureId, featureId.trim()]),
    ]),
    unresolvedNames: plans
      .filter(({ input, resolved }) => resolved.length === 0 && !tables.rows.get(input)?.length)
      .map(({ input, problem }) => ({ input, ...about, ...problem })),
    settle(rows) {
      const places = new Map([...rows.keys()].map((featureId, place) => [featureId, place]));
      const placeOf = ({ featureId }: Candidate) => places.get(featureId) ?? 0;
      const found = new Map<string, { matched: FoundRow['matched']; genes: ResolvedGene[] }>();
      const repeated = new Map<string, number>();
      const unresolved: Unresolved[] = [];
      const add = (input: string, { featureId, as, via }: Candidate, genes: ResolvedGene[]) => {
        const row = found.get(featureId) ?? { matched: [], genes: [] };
        found.set(featureId, row);
        row.matched.push({ input, as, via });
        if (via !== 'feature_id') row.genes.push(...genes);
      };

      for (const { input, candidates, resolved: genes, problem } of plans) {
        const present = candidates.filter(({ featureId }) => rows.has(featureId));
        for (const row of present.toSorted((a, b) => placeOf(a) - placeOf(b))) {
          add(input, row, genes);
        }
        if (present.length === 0) unresolved.push({ input, ...about, ...problem });
        for (const [name, count] of rowsPerGene(input, present, genes, tables)) {
          if (count > 1) repeated.set(name, count);
        }
      }
      for (const input of query.features) {
        // An ID can hold spaces of its own. One without a row is looked for without those around it.
        const featureId = rows.has(input) ? input : input.trim();
        if (!rows.has(featureId)) continue;
        add(input, { featureId, as: 'feature_id', via: 'feature_id' }, []);
      }
      return {
        found: Array.from(found, ([featureId, { matched, genes }]) => ({
          featureId,
          matched,
          genes: genesOf(featureId, tables.of(featureId), genes),
        })),
        repeated,
        unresolved,
      };
    },
  };
}

function isResolved(resolution: GeneResolution): resolution is ResolvedGene {
  return resolution.status === 'resolved';
}

/**
 * Those of an input's genes that the row names, by the row's own ID or by its table. The input has several when
 * its platform has several organisms. All of them when the row names none, as one matched by an alias does.
 */
function genesNamedBy(
  featureId: string,
  row: FeatureAnnotation | undefined,
  genes: readonly ResolvedGene[],
): readonly ResolvedGene[] {
  const { geneIds = [], symbols = [], locusTags = [], ensemblIds = [] } = row ?? {};
  const names = new Set(
    [featureId, ...symbols, ...locusTags, ...ensemblIds].map((name) => name.toLowerCase()),
  );
  const byId = genes.filter(({ gene }) => geneIds.includes(gene.geneId));
  const byName = genes.filter(({ gene }) =>
    rowIdsNamingGene(gene).some((name) => names.has(name.toLowerCase())),
  );
  return [byId, byName].find((named) => named.length > 0) ?? genes;
}

/** How the input was read, in the organism of the gene the row names. One that NCBI does not know was read as the table has it. */
function kindOf(
  genes: readonly ResolvedGene[],
  { featureId, via }: GeneRow,
  tables: GeneTables,
): InputKind {
  return genesNamedBy(featureId, tables.of(featureId), genes)[0]?.as ?? via;
}

/**
 * The rows of each gene an input stands for, by symbol, or by the input where the rows go by another name than the
 * symbol. An input has a gene for each organism of its platform.
 */
function rowsPerGene(
  input: string,
  rows: readonly Candidate[],
  genes: readonly ResolvedGene[],
  tables: GeneTables,
): Map<string, number> {
  const isShared = (symbol: string | undefined) =>
    genes.filter(({ gene }) => gene.symbol === symbol).length > 1;
  const nameOf = ({ gene: { symbol, geneId } }: ResolvedGene, shown: readonly string[]) => {
    if (symbol === undefined || isShared(symbol)) return `${symbol ?? input} (Gene ID ${geneId})`;
    if (shown.includes(symbol)) return symbol;
    return genes.length > 1 ? `${input} (Gene ID ${geneId})` : input;
  };
  const counts = new Map<string, number>();
  for (const { featureId } of rows) {
    const row = tables.of(featureId);
    const shown = [featureId, ...(row?.symbols ?? [])];
    const named = genesNamedBy(featureId, row, genes).map((gene) => nameOf(gene, shown));
    for (const name of named.length > 0 ? named : [input]) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Rows no gene table leads to: those named by the gene itself, and the row whose ID the input is, when it is the
 * name of no gene. A plain number is only ever a Gene ID.
 */
function rowsByName(
  { source }: MatrixRef,
  input: string,
  genes: readonly ResolvedGene[],
  resolutions: readonly GeneResolution[],
): Candidate[] {
  if (source === 'ncbi_counts') return [];
  if (genes.length > 0) {
    const rows = genes.flatMap(({ gene, as }) =>
      rowIdsNamingGene(gene).map((featureId): [string, Candidate] => [
        featureId,
        { featureId, as, via: nameKind(gene, featureId) },
      ]),
    );
    return [...new Map(rows).values()];
  }
  const isAmbiguous = resolutions.some(({ status }) => status === 'ambiguous');
  if (isAmbiguous || /^\d+$/.test(input)) return [];
  return [{ featureId: input, as: 'feature_id', via: 'feature_id' }];
}

/** Which of its names a gene has a row by. */
function nameKind({ symbol, ensemblIds }: GeneRef, rowId: string): RowLink {
  if (rowId === symbol) return 'symbol';
  return ensemblIds.includes(rowId.replace(/_at$/, '')) ? 'ensembl_id' : 'locus_tag';
}

function problemOf(
  genes: readonly ResolvedGene[],
  tableRows: readonly GeneRow[],
  resolutions: readonly GeneResolution[],
  lookupFailed: boolean,
  { isIncomplete, namesGenes }: GeneTables,
): InputPlan['problem'] {
  if (genes.length > 0) {
    if (lookupFailed || isIncomplete) return { reason: 'not_checked' };
    return { reason: namesGenes ? 'not_measured' : 'platform_not_annotated' };
  }
  const candidates = resolutions.flatMap((found) =>
    found.status === 'ambiguous' ? found.candidates : [],
  );
  if (candidates.length > 0) return { reason: 'ambiguous', candidates };
  if (tableRows.length > 0) return { reason: 'not_measured' };
  return { reason: lookupFailed || isIncomplete ? 'not_checked' : 'unknown_gene' };
}

/**
 * The genes a row measures, as its table lists them. A row that its table ties to a gene without a Gene ID gets
 * the genes it was matched to.
 */
function genesOf(
  featureId: string,
  row: FeatureAnnotation | undefined,
  matched: readonly ResolvedGene[],
): NamedGene[] {
  const { geneIds = [], symbols = [] } = row ?? {};
  // Lists of one length name the same genes in the same order. Otherwise which symbol is whose is not known.
  const listed: NamedGene[] =
    geneIds.length === symbols.length
      ? geneIds.map((geneId, place) => ({ geneId, symbol: symbols[place] ?? '' }))
      : [...geneIds.map((geneId) => ({ geneId })), ...symbols.map((symbol) => ({ symbol }))];
  if (geneIds.length > 0) return listed;

  const named = genesNamedBy(featureId, row, matched);
  const genes = [...new Map(named.map(({ gene }) => [gene.geneId, gene])).values()];
  const matchedNames = new Set(
    genes.flatMap((gene) => rowIdsNamingGene(gene).map((name) => name.toLowerCase())),
  );
  const isMatched = ({ symbol = '' }: NamedGene) => matchedNames.has(symbol.toLowerCase());
  return [
    ...genes.map(({ geneId, symbol }) => ({ geneId, ...(symbol && { symbol }) })),
    ...listed.filter((gene) => !isMatched(gene)),
  ];
}

/** The genes of found rows, for loading those rows alone. */
export function annotationOf(found: readonly FoundRow[]): Map<string, FeatureAnnotation> {
  return new Map(
    found.map(({ featureId, genes }) => [
      featureId,
      {
        featureId,
        geneIds: genes.flatMap(({ geneId }) => geneId ?? []),
        symbols: genes.flatMap(({ symbol }) => symbol ?? []),
        ensemblIds: [],
      },
    ]),
  );
}

/**
 * NCBI's annotation of an array first, then the submitter's own table for the genes that has no row for. Inputs that
 * NCBI knows no gene for are looked for in NCBI's annotation, and in the submitter's table when there is no other.
 */
async function readPlatformTables(
  gpl: string,
  genes: ResolvedGene[],
  unknown: readonly string[],
  isForNames: boolean,
  gaps: Gap[],
  ctx: Context,
): Promise<GeneTables> {
  const { platforms } = getServices();
  const missed: Gap[] = [];
  const ncbi = await optionalPart(`NCBI's gene table of ${gpl}`, missed, ctx, (part) =>
    platforms.ncbi(gpl, part),
  );
  const rows = ncbi ? findGeneRows(ncbi, genes, unknown) : new Map<string, GeneRow[]>();
  const rest = genes.filter(({ input }) => !rows.get(input)?.length);
  const submitter =
    rest.length > 0 || (!ncbi && (isForNames || unknown.length > 0))
      ? await optionalPart(`the submitter's gene table of ${gpl}`, missed, ctx, (part) =>
          platforms.submitter(gpl, part),
        )
      : undefined;
  const bySubmitter = new Set<string>();
  if (submitter) {
    const unknownYet = unknown.filter((input) => !rows.get(input)?.length);
    for (const [input, found] of findGeneRows(submitter, rest, unknownYet)) {
      rows.set(input, found);
      for (const { featureId } of found) bySubmitter.add(featureId);
    }
  }
  gaps.push(...missed);

  const read = [ncbi, submitter].filter((table) => table !== undefined);
  return {
    rows,
    annotation: (ncbi ?? submitter)?.byFeature ?? new Map(),
    isIncomplete: missed.length > 0,
    namesGenes: read.some(({ geneColumns }) => geneColumns.length > 0),
    sources: read.map(sourceOf),
    of(featureId) {
      const [first, second] = read.map(({ byFeature }) => byFeature.get(featureId));
      return bySubmitter.has(featureId) && first && second
        ? joined(first, second)
        : (first ?? second);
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
  };
}

/** The rows of NCBI's count files are Gene IDs. The human gene table names them, and says which there are. */
async function readHumanTable(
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
    isIncomplete: !table,
    namesGenes: true,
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
