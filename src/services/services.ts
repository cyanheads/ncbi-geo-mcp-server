/**
 * @fileoverview The interface of every service, and the one place they reach each other. Implementations export a factory; `setup()` builds them and calls {@link setServices}.
 * @module services/services
 */

import type { Context, z } from '@cyanheads/mcp-ts-core';
import type {
  Accession,
  AccessionState,
  AttributeSummary,
  ColumnDefinitions,
  EntrezSummary,
  FeatureAnnotation,
  Gap,
  GeneResolution,
  HumanGeneTable,
  MatrixHeader,
  MatrixRef,
  MatrixRowIds,
  MatrixRows,
  MatrixSelection,
  OpenTable,
  PlatformAnnotation,
  ProcessingNote,
  RemoteFile,
  Sample,
  SampleMatch,
  SampleSheet,
  SraRun,
  Staged,
  StageTarget,
  StudyRecord,
  TableSelection,
  UnavailableSample,
  Where,
} from './ncbi/types.js';

/**
 * Pacing, retries, the call budget, and the User-Agent: the only caller of `fetch`. Every method throws the
 * declared `upstream_unavailable`, `rate_limited`, and `call_timed_out` failures.
 */
export interface NcbiHttp {
  /** `path` follows `datasets/v2/`, with its caller-supplied segments already percent-encoded. */
  datasets<T>(path: string, schema: z.ZodType<T>, ctx: Context): Promise<T>;
  /** Adds `retmode`, `tool`, and the configured identity. A shorter queue wait leaves room for primary searches. */
  eutils<T>(
    util: 'esearch' | 'esummary' | 'elink',
    params: Record<string, string>,
    schema: z.ZodType<T>,
    ctx: Context,
    maxWaitMs?: number,
  ): Promise<T>;
  /** The JATS article set for one PubMed Central ID. */
  pmcArticle(pmcid: string, ctx: Context): Promise<string>;
  /**
   * SRA's table of the public runs of these experiments: CSV with a header line. An experiment without a public run
   * has no row, and a long list can lose some that have one. `undefined` when SRA knows none of the accessions.
   */
  runTable(experiments: readonly string[], ctx: Context): Promise<string | undefined>;
  /**
   * A file under GEO's static root, by URL or by path from that root. A missing file is `undefined` with
   * `allow404`, and `upstream_unavailable` without. `range` is the header value: `bytes=0-65535`. With `headOnly`
   * the answer has headers and no body.
   *
   * The body holds one of the host's four request slots until it is read to its end or cancelled, so cancel one
   * you stop reading: `body.cancel()`, or leave a `for await` over it. It fails with `call_timed_out` when the
   * call's budget ends. Wrap the whole read in `retryRead`.
   */
  staticFile(
    url: string,
    opts: { range?: string; allow404?: boolean; headOnly?: boolean },
    ctx: Context,
  ): Promise<Response | undefined>;
  /** The record viewer, which answers 200 for missing records too. The body follows the rules of {@link NcbiHttp.staticFile}. */
  viewer(params: Record<string, string>, ctx: Context): Promise<Response>;
}

export interface StaticListing {
  /** Files in a directory under GEO's static root; `undefined` when it does not exist. */
  directory(path: string, ctx: Context): Promise<RemoteFile[] | undefined>;
  /** The raw archive and its members, from `filelist.txt`; `undefined` when the study has no archive. */
  fileList(study: string, ctx: Context): Promise<RemoteFile[] | undefined>;
  /** The study's count files made by NCBI; empty when it has none. */
  ncbiCounts(study: string, ctx: Context): Promise<RemoteFile[]>;
}

export interface RecordService {
  columnDefinitions(gsm: string, ctx: Context): Promise<ColumnDefinitions>;
  state(acc: Accession, ctx: Context): Promise<AccessionState>;
  /** Throws the `accession_*` reasons. A gap says when the record comes from a matrix file. */
  study(gse: string, ctx: Context): Promise<{ study: StudyRecord; gaps: Gap[] }>;
}

export interface SampleSheetService {
  headers(gse: string, ctx: Context): Promise<{ headers: MatrixHeader[]; gaps: Gap[] }>;
  processing(samples: Sample[]): ProcessingNote[];
  select(
    sheet: SampleSheet,
    sel: { where?: Where[]; contains?: string; samples?: string[] },
  ): Sample[];
  /** Throws the `accession_*` reasons. Without samples when the study's record lists none, which is no gap. */
  sheet(gse: string, ctx: Context): Promise<SampleSheet>;
  sheetForSamples(
    gsms: string[],
    ctx: Context,
  ): Promise<{ sheet: SampleSheet; unavailable: UnavailableSample[]; deferred: string[] }>;
  summarize(sheet: SampleSheet, samples: Sample[], valueLimit: number): AttributeSummary[];
}

/** The records of every type that one term of a search matches by itself. */
export interface TermCount {
  count: number;
  term: string;
}

export interface EntrezService {
  /** PMC mentions, separate from the citations GEO records. */
  articlesNaming(
    study: string,
    gaps: Gap[],
    ctx: Context,
  ): Promise<
    | {
        total: number;
        articles: { pmcid: string; pmid?: string; title?: string; date?: string }[];
      }
    | undefined
  >;
  /** Full-text mentions in a resolved paper. An absent list means the text could not be read. */
  namedStudies(
    paper: { pmid: string; pmcid?: string },
    gaps: Gap[],
    ctx: Context,
  ): Promise<{ pmcid?: string; namedStudies?: string[] }>;
  /** The GPL accession for an accession or a platform name. */
  platform(nameOrAccession: string, organism: string | undefined, ctx: Context): Promise<string>;
  /**
   * The public runs of SRA experiments, by experiment. An empty list is an experiment SRA lists none of. One that is
   * not in the map could not be read, and `gaps` says why. It throws only the caller's cancellation.
   */
  runs(
    experiments: readonly string[],
    ctx: Context,
  ): Promise<{ runs: Map<string, SraRun[]>; gaps: Gap[] }>;
  search(
    term: string,
    opts: { offset: number; limit: number },
    ctx: Context,
  ): Promise<{
    total: number;
    uids: string[];
    /** The query as Entrez read it. */
    read: string;
    /** What each filter of the query matches by itself, with the terms of one `OR` together. */
    termCounts: TermCount[][];
    notFound: string[];
  }>;
  /** `doi` or `pmcid` is what `publication` named. `pmid` is absent when PubMed has no record of it. */
  studiesForPaper(
    publication: string,
    ctx: Context,
  ): Promise<{ pmid?: string; pmcid?: string; doi?: string; accessions: string[] }>;
  /** By UID. Unassigned UIDs are left out. */
  summaries(uids: string[], ctx: Context): Promise<Map<string, EntrezSummary>>;
}

export interface GeneService {
  /** The human gene table, by Gene ID, name, and Ensembl ID. */
  humanTable(ctx: Context): Promise<HumanGeneTable>;
  /**
   * One resolution per input, in order. `organism` is a scientific name or a taxonomy ID. A gap says when human
   * genes were looked up in the dated gene table because the gene service did not answer.
   */
  resolve(
    inputs: string[],
    organism: string,
    ctx: Context,
  ): Promise<{ genes: GeneResolution[]; gaps: Gap[] }>;
}

export interface PlatformAnnotationService {
  /** NCBI's own annotation; `undefined` when it has none for the platform. */
  ncbi(gpl: string, ctx: Context): Promise<PlatformAnnotation | undefined>;
  submitter(gpl: string, ctx: Context): Promise<PlatformAnnotation>;
}

export interface MatrixService {
  extract(ref: MatrixRef, featureIds: MatrixRowIds, ctx: Context): Promise<MatrixRows>;
  locate(gse: string, ctx: Context): Promise<{ matrices: MatrixRef[]; gaps: Gap[] }>;
  rows(
    ref: MatrixRef,
    ctx: Context,
  ): AsyncGenerator<{ featureId: string; values: (number | null)[] }>;
}

export interface TableReader {
  /** Reads the whole file once, and serves its rows again from the bytes it kept. */
  open(
    file: RemoteFile,
    opts: { sheet?: string; headerRow?: number },
    ctx: Context,
  ): Promise<OpenTable>;
}

export interface StagingService {
  file(
    tables: OpenTable[],
    match: SampleMatch | undefined,
    selection: TableSelection,
    target: StageTarget,
    ctx: Context,
  ): Promise<void>;
  finish(target: StageTarget, ctx: Context): Promise<Staged>;
  matrix(
    ref: MatrixRef,
    selection: MatrixSelection,
    annotation: ReadonlyMap<string, FeatureAnnotation>,
    target: StageTarget,
    ctx: Context,
  ): Promise<void>;
  /** Opens or mints the canvas. Call it before anything is downloaded, so an expired ID fails at once. */
  open(canvasId: string | undefined, ctx: Context): Promise<StageTarget>;
  /** `samples` is `undefined` for the whole sheet. */
  samples(
    sheet: SampleSheet,
    samples: Sample[] | undefined,
    target: StageTarget,
    ctx: Context,
  ): Promise<void>;
}

export interface Services {
  entrez: EntrezService;
  genes: GeneService;
  http: NcbiHttp;
  listing: StaticListing;
  matrices: MatrixService;
  platforms: PlatformAnnotationService;
  records: RecordService;
  sheets: SampleSheetService;
  staging: StagingService;
  tables: TableReader;
}

let current: Services | undefined;

/** Registers the built services. Called once, from `setup()`. */
export function setServices(services: Services): void {
  current = services;
}

/** The registered services. Call it inside a method, never while a module loads or a factory runs. */
export function getServices(): Services {
  if (!current) throw new Error('Services are not set: setServices() runs in setup().');
  return current;
}
