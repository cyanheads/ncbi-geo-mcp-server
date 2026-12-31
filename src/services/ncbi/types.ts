/**
 * @fileoverview Domain types every service and tool shares. Optional fields are absent when GEO does not say.
 * @module services/ncbi/types
 */

export type AccessionKind = 'GSE' | 'GSM' | 'GPL' | 'GDS';

/** A GEO accession; `id` is the whole accession, upper-cased: `GSE164073`. */
export interface Accession {
  id: string;
  kind: AccessionKind;
}

/** What the record viewer says about an accession. Dates are ISO, and absent when GEO's text did not parse. */
export type AccessionState =
  | { state: 'found' /** SOFT text. */; record: string }
  | { state: 'private'; releaseDate?: string; message: string }
  | { state: 'deleted'; deletedOn?: string; message: string }
  | { state: 'not_found'; message: string };

/** A part of an answer that could not be read, and why. */
export interface Gap {
  part: string;
  reason: string;
}

export interface Channel {
  channel: 1 | 2;
  label?: string;
  molecule?: string;
  organism?: string;
  source?: string;
  taxId?: number;
}

export interface Sample {
  /** Values by {@link AttributeKey.key}. A null-prototype record: keys are submitter text. */
  attributes: Record<string, string>;
  /** One or two entries. */
  channels: Channel[];
  dataRowCount?: number;
  description: string[];
  /** `https` URLs of the sample's own files. */
  files: string[];
  gsm: string;
  identifiers: { srx?: string; biosample?: string; relations: string[] };
  library?: { strategy?: string; source?: string; selection?: string; instrument?: string };
  platform: string;
  processing: string[];
  protocols: { name: string; channel?: 1 | 2; text: string }[];
  studies: string[];
  title: string;
  type?: string;
}

export interface AttributeKey {
  channel?: 1 | 2;
  /** The attribute's column in the staged samples table. */
  column: string;
  /** `treatment`, `ch2:treatment`, `curated:disease state`. */
  key: string;
  kind: 'characteristic' | 'field' | 'curated';
  /** The submitter's most common spelling. */
  name: string;
  /** 1 unless a sample repeats the name. */
  occurrence: number;
  /** The other spellings, when there are any. */
  spellings?: string[];
}

export interface SampleSheet {
  attributes: AttributeKey[];
  gaps: Gap[];
  /** Those of the samples or, when the study lists none, those its record names. */
  organisms: string[];
  platforms: string[];
  /** Empty when the study's record lists none, and for a GSM list when none could be read. */
  samples: Sample[];
  sources: { study: string; from: 'series_matrix' | 'record_viewer'; fileDate?: string }[];
  /** One, or every study a GSM list was read from. */
  studies: string[];
  twoChannel: boolean;
}

/** One Series Matrix file, read up to the first row of its table. */
export interface MatrixHeader {
  compressedBytes?: number;
  fileDate?: string;
  /** The IDs its table starts with, three at most. Absent when the table is empty. */
  firstRowIds?: string[];
  platform: string;
  /** 0 when the table is empty or holds blank rows alone. */
  rowCount: number;
  sampleIds: string[];
  /** The scientific names of its samples' organisms, of both channels. */
  sampleOrganisms: string[];
  study: string;
  /** `!Series_platform_taxid`: the organisms of every platform of the study, not of this file. */
  studyTaxIds: number[];
  superSeriesOf: string[];
  url: string;
}

export interface ProcessingNote {
  lines: string[];
  sampleCount: number;
}

export interface ColumnDefinitions {
  columns: { name: string; definition: string }[];
  gsm: string;
}

export interface StudyRecord {
  accession: string;
  bioproject?: string;
  citations: string[];
  contributors: string[];
  institute?: string;
  organisms: string[];
  /** The relation lines that no other field holds, as the record writes them. */
  otherRelations: string[];
  overallDesign?: string;
  platforms: string[];
  pmids: string[];
  /** The studies and samples whose data this study reanalyzes, GSE and GSM. */
  reanalysisOf: string[];
  /** The studies and samples that reanalyze data of this one, GSE and GSM. */
  reanalyzedBy: string[];
  releaseDate?: string;
  sampleIds: string[];
  sraStudy?: string;
  studyTypes: string[];
  submittedDate?: string;
  subSeriesOf: string[];
  summary?: string;
  superSeriesOf: string[];
  taxIds: number[];
  title: string;
  updatedDate?: string;
}

export interface RemoteFile {
  /** ISO date, US Eastern, as GEO's listings give it. */
  date?: string;
  /** The sample a file belongs to. */
  gsm?: string;
  /** The archive that holds a member with no URL of its own. */
  inArchive?: string;
  level: 'study' | 'sample';
  name: string;
  origin: 'submitter' | 'ncbi';
  sizeBytes?: number;
  /** Present and `true` when the size came from a listing that rounds (`413K`). */
  sizeIsRounded?: boolean;
  /** Upper-cased extension without the compression suffix: `CSV`, `XLSX`, `H5AD`. */
  type: string;
  url?: string;
}

export interface GeneRef {
  authorityId?: string;
  description?: string;
  ensemblIds: string[];
  geneId: string;
  /** The systematic name: `YFL039C` in yeast, `AT4G18960` in Arabidopsis. Human and mouse genes have none. */
  locusTag?: string;
  symbol?: string;
  synonyms: string[];
  taxId: number;
}

export type GeneResolution =
  | {
      input: string;
      status: 'resolved';
      gene: GeneRef;
      as: 'symbol' | 'locus_tag' | 'alias' | 'gene_id' | 'ensembl_id';
      /** Genes that have the input only as an alias. */
      alsoAliasOf: GeneRef[];
    }
  | { input: string; status: 'ambiguous'; candidates: GeneRef[] }
  | { input: string; status: 'unknown_gene' };

/** Genomic location as given for one probe on its own reference build. */
export interface ProbeSite {
  chromosome: string;
  geneRegions?: string[];
  genomeBuild: string;
  island?: string;
  position: number;
}

export interface FeatureAnnotation {
  ensemblIds: string[];
  featureId: string;
  geneIds: string[];
  /** Systematic names beside the symbols. In a row without a symbol they are in `symbols` instead. */
  locusTags?: string[];
  /** The microRNAs the row measures, by the names in its table or, where it has none, by accession. */
  microRNAs?: string[];
  /** miRBase accessions in the row: `MIMAT0000076` of a mature microRNA, `MI0000077` of a stem-loop. */
  mirbaseIds?: string[];
  site?: ProbeSite;
  symbols: string[];
  /** Parallel transcript lists before deduplication, only when genes can have different regions. */
  transcripts?: { names: string[]; regions: string[] };
}

export interface MatrixRef {
  compressedBytes?: number;
  fileDate?: string;
  /** As in {@link MatrixHeader}. Absent for a count file, whose rows are the Gene IDs of NCBI's human gene table. */
  firstRowIds?: string[];
  /** The platform's scientific names; empty when unknown. */
  organisms: string[];
  platform?: string;
  rowCount?: number;
  sampleIds: string[];
  source: 'ncbi_counts' | 'series_matrix';
  study: string;
  url: string;
  valueType: 'tpm' | 'fpkm' | 'raw_count' | 'submitter';
}

/** Values of selected rows. Arrays follow {@link MatrixRef.sampleIds}. */
export interface MatrixRows {
  /** Over every value in the file; absent when it has none. */
  range?: { min: number; max: number; missing: number };
  rows: Map<string, (number | null)[]>;
  /** Each sample's sum over every row of the file. */
  totals: number[];
}

export interface Stats {
  max?: number;
  mean?: number;
  median?: number;
  min?: number;
  missing: number;
  n: number;
  sd?: number;
}

export interface Where {
  attribute: string;
  values: string[];
}

export interface UnavailableSample {
  date?: string;
  gsm: string;
  state: 'private' | 'deleted' | 'not_found' | 'not_in_study' | 'unknown';
}

/** What the values of an attribute run between when all of them are numbers. */
export interface NumericSpan {
  max: number;
  min: number;
  /** Samples whose value says that there is none, such as `NA`. */
  missing: number;
  /** The unit every number is written with, in its most common spelling. */
  unit?: string;
}

export interface AttributeSummary extends AttributeKey {
  distinct: number;
  numeric?: NumericSpan;
  samplesWith: number;
  values: { value: string; count: number }[];
  valuesOmitted: number;
  varies: boolean;
}

/** A public run of an SRA experiment. Its counts are absent where SRA leaves them blank. */
export interface SraRun {
  bases?: number;
  layout?: 'SINGLE' | 'PAIRED';
  /** Whole megabytes, so 0 is a run of less than one. */
  sizeMb?: number;
  spots?: number;
  srr: string;
}

export interface EntrezSummary {
  accession: string;
  bioproject?: string;
  curatedDataSets: string[];
  date?: string;
  fileTypes: string[];
  geo2r: boolean;
  organisms: string[];
  platforms: string[];
  pmids: string[];
  sampleCount?: number;
  srx?: string;
  studies: string[];
  studyTypes: string[];
  summary?: string;
  technology?: string;
  title: string;
  uid: string;
}

export interface HumanGeneTable {
  byEnsembl: Map<string, GeneRef[]>;
  byId: Map<string, GeneRef>;
  byName: Map<string, GeneRef[]>;
  date: string;
}

export interface PlatformAnnotation {
  byFeature: Map<string, FeatureAnnotation>;
  date?: string;
  /** Empty when the table names no genes. */
  geneColumns: string[];
  gpl: string;
  source: 'ncbi' | 'submitter';
  url: string;
}

export interface TableColumn {
  /** The first different cells of an identifier column, as written. Absent when it has none, and for every other column. */
  examples?: string[];
  idType?: 'gene_id' | 'symbol' | 'ensembl' | 'other';
  /** Missing cells over every row of the file. */
  missing: number;
  name: string;
  role: 'identifier' | 'sample' | 'statistic' | 'number' | 'text';
  /** Number columns only, over every row of the file. */
  sum?: number;
  /** The cells that make a column of mostly numbers a text column, `0,14` among them. Absent for every other column. */
  textCells?: NotedCells;
  type: 'number' | 'text';
}

/** Cells of a column that are not what the column seems to hold, with some of them as written. */
export interface NotedCells {
  count: number;
  examples: string[];
}

export interface OpenTable {
  columns: TableColumn[];
  delimiter?: string;
  file: RemoteFile;
  headerRow?: number;
  /** Over every row of the identifier columns. Absent when nothing there looks like a date. */
  identifierWarnings?: NotedCells;
  /** Cells of number columns that hold `Inf` or `-Inf`, over every row of the file. */
  infiniteCells: number;
  /** The first filled lines before the header, each cut where it is very long. */
  preamble: string[];
  /** How many filled lines the file has there. */
  preambleTotal: number;
  rowCount: number;
  /** Every row, from the bytes already fetched. Each call starts over. */
  rows(): AsyncGenerator<(string | number | null)[]>;
  sheet?: string;
  sheets?: string[];
  /** The names of rows that count reads given to no gene, such as `__no_feature`. The sums leave them out. */
  unassignedRows: string[];
  /** Column names that can belong to no sample: those made up for unnamed columns, and a header on several columns. */
  unclearNames: ReadonlySet<string>;
}

export interface SampleMatch {
  matched: { column: string; gsm: string; title: string; measure?: string }[];
  rule?: string;
  /** GSM numbers inside the study's run that the study does not list. */
  skippedAccessions?: string[];
  unmatchedColumns: string[];
  unmatchedSamples: { gsm: string; title: string }[];
}

/** Exact feature IDs, plus any systematic gene identifiers that may carry a version in a matrix. */
export interface MatrixRowIds extends ReadonlySet<string> {
  systematicIds?: ReadonlySet<string>;
}

export interface MatrixSelection {
  /** Absent selects every row. */
  featureIds?: MatrixRowIds;
  samples: Sample[];
  totals?: number[];
}

/** What a caller narrowed a submitter table to. All of it is part of the table name's hash. */
export interface TableSelection {
  columns?: string[];
  contains?: string;
  headerRow?: number;
  sheet?: string;
  /** Lower-cased gene identifiers, and tokens of microRNAs. */
  tokens?: ReadonlySet<string>;
}

export interface StagedTable {
  description: string;
  kind: 'table' | 'view';
  name: string;
  rows: number;
}

/** An open canvas; each stage call adds to its lists. */
export interface StageTarget {
  canvasId: string;
  replaced: string[];
  tables: StagedTable[];
}

export interface Staged extends StageTarget {
  expiresAt: string;
  next: string;
}
