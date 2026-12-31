/**
 * @fileoverview From the genes, microRNAs, and row IDs a caller asks for to the rows of one matrix, and why the others have none.
 * @module mcp-server/tools/gene-rows
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { ResolvedGene } from '@/services/genes/gene-service.js';
import { canNameGene, isMicroRna, readMicroRnaQuery } from '@/services/genes/microrna-names.js';
import type { MicroRnaRows } from '@/services/genes/microrna-rows.js';
import { type GeneRow, rowIdsNamingGene } from '@/services/genes/platform-annotation-service.js';
import { mappedCopyGene, systematicKey } from '@/services/genes/systematic-ids.js';
import { optionalPart } from '@/services/ncbi/call-budget.js';
import { plainText } from '@/services/ncbi/plain-text.js';
import type {
  FeatureAnnotation,
  Gap,
  GeneRef,
  GeneResolution,
  MatrixRef,
  MatrixRowIds,
  ProbeSite,
} from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';
import {
  type GeneSource,
  type GeneTables,
  readHumanTable,
  readPlatformTables,
} from './gene-tables.js';
import type { StemLoopMatch } from './stem-loops.js';

/** How long genes are looked up for when a microRNA is asked for too, whose rows need the rest of the call's time. */
const LOOKUP_BESIDE_MICRORNA_MS = 20_000;

/** The rows a caller asks for. */
export interface RowQuery {
  features: readonly string[];
  /** Names of microRNAs too. */
  genes: readonly string[];
}

/** What a caller's input was read as. */
export type InputKind = ResolvedGene['as'] | 'mirna' | 'feature_id';

/** What ties a row to the gene or microRNA. */
export type RowLink = GeneRow['via'] | 'mirna' | 'feature_id';

export interface NamedGene {
  geneId?: string;
  symbol?: string;
}

export interface FoundRow {
  /** All regions for SQL when the answer only shows those of the requested genes. */
  allRegions?: string[];
  featureId: string;
  genes: NamedGene[];
  matched: { input: string; as: InputKind; via: RowLink }[];
  /** Absent when the tables read name none for the row. */
  microRNAs?: string[];
  site?: ProbeSite;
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
  /** MicroRNAs the tables name that can be the one asked for. */
  nearNames?: string[];
  platform?: string;
  reason: UnresolvedReason;
}

/**
 * Each organism's answer for every gene, in the order asked; `undefined` when its genes could not be looked up. An
 * input that can only be a microRNA was not looked up, and is among the unknown.
 */
export type GeneLookups = ReadonlyMap<string, readonly GeneResolution[] | undefined>;

/** An organism of a matrix as a reader knows it. It is a taxonomy ID while the platform's summary cannot be read. */
export function organismName(organism: string): string {
  return /^\d+$/.test(organism) ? `taxonomy ID ${organism}` : organism;
}

/**
 * Looks the genes up in each organism. One that fails is a gap, unless all do: then nothing is known, and the
 * first failure is thrown. `mayFail` keeps the gaps instead, for a call that asks for more than genes. So does a
 * microRNA among them: a table can have its name, and a lookup only leads to the rows of its gene.
 */
export async function lookUpGenes(
  genes: readonly string[],
  organisms: Iterable<string>,
  { mayFail, gaps }: { mayFail: boolean; gaps: Gap[] },
  ctx: Context,
): Promise<GeneLookups> {
  const asked = genes.filter(canNameGene);
  const names = asked.length > 0 ? [...new Set(organisms)] : [];
  const hasMicroRna = genes.some(isMicroRna);
  const limit = hasMicroRna ? { maxMs: LOOKUP_BESIDE_MICRORNA_MS } : {};
  const failures: unknown[] = [];
  const lookups = await Promise.all(
    names.map(async (organism) => {
      const part = `genes of ${organismName(organism)}`;
      const resolve = async (partCtx: Context) => {
        try {
          return await getServices().genes.resolve(asked, organism, partCtx);
        } catch (error) {
          failures.push(error);
          throw error;
        }
      };
      const found = await optionalPart(part, gaps, ctx, resolve, limit);
      gaps.push(...(found?.gaps ?? []));
      const answers = new Map(found?.genes.map((answer) => [answer.input, answer]));
      const inOrder = genes.map(
        (input): GeneResolution => answers.get(input) ?? { input, status: 'unknown_gene' },
      );
      return [organism, found && inOrder] as const;
    }),
  );
  if (!mayFail && !hasMicroRna && names.length > 0 && failures.length === names.length)
    throw failures[0];
  return new Map(lookups);
}

interface Candidate {
  as: InputKind;
  featureId: string;
  systematic?: string;
  via: RowLink;
}

/** The rows one input may have, and what is wrong when the matrix has none of them. */
interface InputPlan {
  candidates: Candidate[];
  /** The genes its rows are counted for. The rows of a microRNA's own name are counted for the input. */
  counted: readonly ResolvedGene[];
  input: string;
  /** Whether its name, and not the matrix, is why it has no row. */
  isNameProblem: boolean;
  /** For the name of a stem-loop, those of its mature microRNAs. */
  matureNames?: string[];
  problem: Pick<Unresolved, 'reason' | 'candidates' | 'nearNames'>;
  /** The genes it was read as, or for a microRNA those that have its name as an alias. */
  resolved: ResolvedGene[];
}

/** Which rows to read from one matrix, and what the rows it turns out to have mean. */
export interface RowPlan {
  /** The genes and microRNAs of every row, for loading a whole matrix. */
  annotation: ReadonlyMap<string, FeatureAnnotation>;
  /** Row IDs to read. The matrix may lack some. */
  rowIds: MatrixRowIds;
  /** The rows the matrix has, in the order of the inputs and then of the file, and the inputs of `genes` without one. */
  settle(rows: ReadonlyMap<string, unknown>): {
    found: FoundRow[];
    /** Genes with more than one row, by symbol, and how many. */
    repeated: Map<string, number>;
    /** Inputs whose rows are those of a stem-loop, on a platform that has its mature microRNAs too. */
    stemLoops: StemLoopMatch[];
    unresolved: Unresolved[];
  };
  sources: GeneSource[];
  /** The inputs of `genes` whose names are the problem, for a matrix that was not read. */
  unresolvedNames: Unresolved[];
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
  const wanted = { genes: resolved.flat(), unknown, inputs: query.genes };
  const tables = ref.platform
    ? await readPlatformTables(ref.platform, wanted, needsNames, gaps, ctx)
    : await readHumanTable(wanted.genes, gaps, ctx);

  const plans = query.genes.map((input, place): InputPlan => {
    const genes = resolved[place] ?? [];
    const rows = tables.rows.get(input) ?? [];
    const ofGene = rows.map((row) => ({ ...row, as: kindOf(genes, row, tables) }));
    const microRna = tables.microRnas.get(input) ?? { featureIds: [], nearNames: [] };
    const answers = resolutions[place] ?? [];
    const id = plainText(input);
    // Only a literal row can establish which copy it measures, even on an annotated array.
    const mapped = ref.source !== 'ncbi_counts' && mappedCopyGene(id)?.toLowerCase();
    if (mapped) {
      const kind = genes.length > 0 ? 'ensembl_id' : 'feature_id';
      return {
        input,
        resolved: genes,
        counted: genes,
        candidates: [{ featureId: id, as: kind, via: kind, systematic: mapped }],
        isNameProblem: false,
        problem: {
          reason: lookupFailed || tables.isIncomplete ? 'not_checked' : 'platform_not_annotated',
        },
      };
    }
    const mature = readMicroRnaQuery(input)?.name?.form === 'mature';
    if (isMicroRna(input) || (mature && microRna.featureIds.length)) {
      return planMicroRna(ref, input, { answers, ofGene, lookupFailed }, microRna, tables);
    }

    const byName = [
      ...rowsByName(ref, input, genes, answers),
      ...microRna.featureIds.map(asMicroRna),
    ];
    const geneRows = mature
      ? ofGene.filter(({ featureId }) => !tables.of(featureId)?.microRNAs)
      : ofGene;
    const hasRows = geneRows.length + microRna.featureIds.length > 0;
    return {
      input,
      resolved: genes,
      counted: genes,
      candidates: geneRows.length > 0 ? geneRows : distinctRows(byName),
      isNameProblem: genes.length === 0 && !hasRows,
      ...(microRna.matureNames && { matureNames: microRna.matureNames }),
      problem: {
        ...problemOf(genes, hasRows, answers, lookupFailed, tables),
        ...(microRna.nearNames.length > 0 && { nearNames: microRna.nearNames }),
      },
    };
  });
  const about = ref.platform && { platform: ref.platform };
  const candidates = plans.flatMap((plan) => plan.candidates);
  const systematicIds = new Set(candidates.flatMap(({ systematic }) => systematic ?? []));
  const rowIds = new Set([
    ...candidates.map(({ featureId }) => featureId),
    ...query.features.flatMap((featureId) => [featureId, featureId.trim()]),
  ]);

  return {
    annotation: tables.annotation,
    sources: tables.sources,
    rowIds: systematicIds.size ? Object.assign(rowIds, { systematicIds }) : rowIds,
    unresolvedNames: plans
      .filter(({ isNameProblem }) => isNameProblem)
      .map(({ input, problem }) => ({ input, ...about, ...problem })),
    settle(rows) {
      const places = new Map([...rows.keys()].map((featureId, place) => [featureId, place]));
      const versions = new Map<string, string[]>();
      if (systematicIds.size) {
        for (const featureId of rows.keys()) {
          const key = systematicKey(featureId);
          if (!key || !systematicIds.has(key)) continue;
          const ids = versions.get(key) ?? [];
          ids.push(featureId);
          versions.set(key, ids);
        }
      }
      const placeOf = ({ featureId }: Candidate) => places.get(featureId) ?? 0;
      const found = new Map<string, { matched: FoundRow['matched']; genes: ResolvedGene[] }>();
      const repeated = new Map<string, number>();
      const stemLoops: StemLoopMatch[] = [];
      const unresolved: Unresolved[] = [];
      const add = (input: string, { featureId, as, via }: Candidate, genes: ResolvedGene[]) => {
        const row = found.get(featureId) ?? { matched: [], genes: [] };
        found.set(featureId, row);
        row.matched.push({ input, as, via });
        // A row found by the microRNA's own name keeps to the genes that its table gives it.
        if (via !== 'feature_id' && via !== 'mirna') row.genes.push(...genes);
      };

      for (const plan of plans) {
        const { input, candidates, resolved: genes, counted, matureNames, problem } = plan;
        const present = distinctRows(
          candidates.flatMap((candidate) => {
            if (candidate.systematic) {
              const ids = versions.get(candidate.systematic) ?? [];
              const copy = mappedCopyGene(candidate.featureId) && candidate.featureId.toLowerCase();
              return ids
                .filter((id) => !copy || id.toLowerCase() === copy)
                .map((featureId) => ({ ...candidate, featureId }));
            }
            return rows.has(candidate.featureId) ? [candidate] : [];
          }),
        );
        for (const row of present.toSorted((a, b) => placeOf(a) - placeOf(b))) {
          add(input, row, genes);
        }
        if (present.length === 0) unresolved.push({ input, ...about, ...problem });
        if (matureNames && present.some(({ via }) => via === 'mirna')) {
          stemLoops.push({ input, matureNames });
        }
        for (const [name, count] of rowsPerGene(input, present, counted, tables)) {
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
        found: Array.from(found, ([featureId, { matched, genes }]) => {
          const row = tables.of(featureId);
          return {
            featureId,
            matched,
            genes: genesOf(featureId, row, genes),
            ...siteOf(row, matched, genes),
            ...(row?.microRNAs && { microRNAs: row.microRNAs }),
          };
        }),
        repeated,
        stemLoops,
        unresolved,
      };
    },
  };
}

/** What is known of a microRNA beside the rows that its own name or accession has. */
interface MicroRnaContext {
  /** Each organism's answer to the name as one of a gene. */
  answers: readonly GeneResolution[];
  lookupFailed: boolean;
  /** The rows a table gives the name as that of a gene, or in its columns of genes. */
  ofGene: readonly Candidate[];
}

/**
 * The rows of a microRNA by its whole name or accession, or the row that has it as its ID. A row that the gene tables
 * tie to the input as well is matched by them. NCBI has a name without a strand, and a few with one, as an alias of the
 * gene, so where no row has it, `hsa-miR-21` has the rows of MIR21 that name no microRNA themselves: one that does is
 * the stem-loop's, or another strand's.
 */
function planMicroRna(
  ref: MatrixRef,
  input: string,
  { answers, ofGene, lookupFailed }: MicroRnaContext,
  { featureIds, nearNames }: MicroRnaRows,
  tables: GeneTables,
): InputPlan {
  const itself: Candidate = { featureId: input, as: 'feature_id', via: 'feature_id' };
  const linked = new Map([itself, ...ofGene].map((row) => [row.featureId, row]));
  const own = featureIds.map((featureId) => linked.get(featureId) ?? asMicroRna(featureId));
  const isInCounts = ref.source === 'ncbi_counts';
  const genes = answers.filter(isResolved);
  const canBeGene = canNameGene(input);
  const ofGeneAlone = canBeGene
    ? ofGene.filter(({ featureId }) => !tables.of(featureId)?.microRNAs)
    : [];
  const named = genesNamed(answers);
  const reason = (): UnresolvedReason => {
    if (own.length + ofGeneAlone.length > 0) return 'not_measured';
    if (nearNames.length > 0) return 'ambiguous';
    const isGeneTable = !tables.tellsMicroRna(input);
    if (isGeneTable && answers.some(({ status }) => status === 'ambiguous')) return 'ambiguous';
    if (tables.isIncomplete || (isGeneTable && canBeGene && lookupFailed)) return 'not_checked';
    // Its gene is known, and a table that names genes has no row for it.
    if (canBeGene && genes.length > 0 && tables.namesGenes(genes)) return 'not_measured';
    // NCBI counts reads for genes. Those of microRNAs are the stem-loops, and no strand is among them.
    return isInCounts || !isGeneTable ? 'not_measured' : 'platform_not_annotated';
  };
  const byName = canBeGene ? rowsByName(ref, input, genes, answers) : [];
  return {
    input,
    resolved: genes,
    counted: own.length > 0 ? [] : genes,
    candidates:
      [own, ofGeneAlone].find((rows) => rows.length > 0) ??
      (isInCounts ? [] : distinctRows([itself, ...byName])),
    isNameProblem: own.length + ofGeneAlone.length === 0,
    problem: {
      reason: reason(),
      ...(named.length > 0 && { candidates: named }),
      ...(nearNames.length > 0 && { nearNames }),
    },
  };
}

const asMicroRna = (featureId: string): Candidate => ({ featureId, as: 'mirna', via: 'mirna' });

/** Each row once, by the first link that leads to it. */
function distinctRows(rows: readonly Candidate[]): Candidate[] {
  return [...new Map(rows.toReversed().map((row) => [row.featureId, row])).values()].toReversed();
}

/** Every gene that NCBI has a name for. */
export function genesNamed(answers: readonly GeneResolution[]): GeneRef[] {
  return answers.flatMap((answer) => {
    if (answer.status === 'resolved') return [answer.gene];
    return answer.status === 'ambiguous' ? answer.candidates : [];
  });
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
        { featureId, as, via: nameKind(gene, featureId), ...systematicLink(gene, featureId) },
      ]),
    );
    return [...new Map(rows).values()];
  }
  const isAmbiguous = resolutions.some(({ status }) => status === 'ambiguous');
  if (isAmbiguous || /^\d+$/.test(input)) return [];
  return [{ featureId: input, as: 'feature_id', via: 'feature_id' }];
}

/** Only identifiers supplied as such by the gene record may differ in version. */
function systematicLink(gene: GeneRef, featureId: string) {
  const systematic = featureId !== gene.symbol && systematicKey(featureId);
  return systematic ? { systematic } : {};
}

/** Which of its names a gene has a row by. */
function nameKind({ symbol, ensemblIds }: GeneRef, rowId: string): RowLink {
  if (rowId === symbol) return 'symbol';
  return ensemblIds.includes(rowId.replace(/_at$/, '')) ? 'ensembl_id' : 'locus_tag';
}

function problemOf(
  genes: readonly ResolvedGene[],
  hasRows: boolean,
  resolutions: readonly GeneResolution[],
  lookupFailed: boolean,
  { isIncomplete, namesGenes }: GeneTables,
): InputPlan['problem'] {
  if (genes.length > 0) {
    if (lookupFailed || isIncomplete) return { reason: 'not_checked' };
    return { reason: hasRows || namesGenes(genes) ? 'not_measured' : 'platform_not_annotated' };
  }
  const candidates = resolutions.flatMap((found) =>
    found.status === 'ambiguous' ? found.candidates : [],
  );
  if (candidates.length > 0) return { reason: 'ambiguous', candidates };
  if (hasRows) return { reason: 'not_measured' };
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

/** Filter paired regions by the names that led to this probe, retaining the full set for SQL. */
function siteOf(
  row: FeatureAnnotation | undefined,
  matched: FoundRow['matched'],
  genes: ResolvedGene[],
): Pick<FoundRow, 'site' | 'allRegions'> {
  const { site, transcripts } = row ?? {};
  if (!site) return {};
  if (!transcripts || !site.geneRegions || matched.some(({ via }) => via === 'feature_id'))
    return { site };
  const names = new Set<string>();
  const named = new Set(transcripts.names.map((name) => name.toLowerCase()));
  for (const { gene } of genes) {
    const symbol = gene.symbol?.toLowerCase();
    if (symbol && named.has(symbol)) names.add(symbol);
    else for (const alias of gene.synonyms) names.add(alias.toLowerCase());
  }
  const known = new Set(genes.map(({ input }) => input));
  for (const { input } of matched) if (!known.has(input)) names.add(input.trim().toLowerCase());
  const regions = transcripts.regions.filter((_, i) =>
    names.has(transcripts.names[i]?.toLowerCase() ?? ''),
  );
  if (regions.length === 0) return { site };
  return { site: { ...site, geneRegions: [...new Set(regions)] }, allRegions: site.geneRegions };
}

/** The genes, sites and microRNAs of found rows, for loading those rows alone. */
export function annotationOf(found: readonly FoundRow[]): Map<string, FeatureAnnotation> {
  return new Map(
    found.map(({ featureId, genes, microRNAs, site, allRegions }) => [
      featureId,
      {
        featureId,
        geneIds: genes.flatMap(({ geneId }) => geneId ?? []),
        symbols: genes.flatMap(({ symbol }) => symbol ?? []),
        ensemblIds: [],
        ...(site && { site: allRegions ? { ...site, geneRegions: allRegions } : site }),
        ...(microRNAs && { microRNAs }),
      },
    ]),
  );
}
