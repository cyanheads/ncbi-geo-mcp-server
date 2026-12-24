/**
 * @fileoverview What NCBI answers about the values of a study a test makes up: matrix files with rows, NCBI's count files, the gene tables of a platform, genes by name, and the column definitions of a sample.
 *
 * ```ts
 * const samples = [{ gsm: 'GSM901' }, { gsm: 'GSM902' }];
 * serveArrays(ncbi, { gse: 'GSE900', samples, values: { GPL1: [['p1', 5.5, null], ['p2', 1, 2]] } });
 * serveAnnotation(ncbi, 'GPL1', [['p1', '7157', 'TP53'], ['p2', '', '']]);
 * serveGeneNames(ncbi, ['TP53'], [TP53]);
 *
 * serveArrays(ncbi, { gse: 'GSE905', samples, values: {} });      // no values in its matrix file
 * serveCounts(ncbi, 'GSE905', ['GSM901', 'GSM902'], { raw_counts: [['7157', 10, 20]] });
 * ```
 *
 * A later call replaces what an earlier one registered for the same address, as the router does.
 * @module tests/helpers/expression-data
 */

import { gz, lines } from './fixtures.js';
import {
  countsFolder,
  type StudySpec,
  type SummaryFields,
  serveStudy,
  summaries,
  summary,
} from './geo-answers.js';
import { crlf, matrixFolder, type SampleSpec, seriesMatrix } from './geo-records.js';
import type { NcbiRouter } from './ncbi-router.js';
import { matrixText } from './staged-data.js';

/** A row of a matrix: its ID, and one value for each sample. `null` is an empty cell. */
export type ValueRow = readonly [featureId: string, ...values: (number | string | null)[]];

export interface ArrayStudySpec extends Omit<StudySpec, 'withValues'> {
  /** Column definitions in every sample's record: `VALUE = RMA signal`. */
  definitions?: string[];
  /** The study's own `esummary` record. */
  fields?: SummaryFields;
  /** The organisms of each platform as Entrez writes them: `Homo sapiens; Mus musculus`. Human when absent. */
  taxa?: Record<string, string>;
  /** Rows of each platform's matrix, in the order of its samples. A platform without any has an empty table. */
  values: Record<string, readonly ValueRow[]>;
}

/** The file of a platform's matrix, under the static host's root. `several` when the study has other platforms. */
export function matrixPath(gse: string, platform?: string): string {
  return `${matrixFolder(gse)}${gse}${platform ? `-${platform}` : ''}_series_matrix.txt.gz`;
}

/** A Series Matrix with a header and values, unpacked. */
export function matrixWithValues(
  gse: string,
  samples: readonly SampleSpec[],
  rows: readonly ValueRow[],
  options: { listed?: string[]; lines?: string[]; rowCount?: number } = {},
): string {
  const { rowCount = rows.length, ...header } = options;
  const head = seriesMatrix(gse, samples, { ...header, table: false }).replace(
    /^!Sample_data_row_count.*$/m,
    (line) => line.replaceAll('"3"', `"${rowCount}"`),
  );
  return `${head}${matrixText(
    samples.map(({ gsm }) => gsm),
    ...rows,
  )}`;
}

/** A public study whose matrix files hold `values`, with the summaries and sample records that go with them. */
export function serveArrays(ncbi: NcbiRouter, spec: ArrayStudySpec): void {
  const { values, taxa = {}, fields = {}, definitions = ['VALUE = RMA signal'], ...study } = spec;
  const { gse, samples, listed = samples.map(({ gsm }) => gsm), matrixLines = [] } = study;
  serveStudy(ncbi, study);
  const platforms = Map.groupBy(samples, ({ platform = 'GPL1' }) => platform);
  for (const [platform, members] of platforms) {
    const text = matrixWithValues(gse, members, values[platform] ?? [], {
      listed,
      lines: matrixLines,
    });
    ncbi.file(matrixPath(gse, platforms.size > 1 ? platform : undefined), gz(text));
  }
  ncbi.eutils(
    'esummary',
    {},
    summaries([
      summary(gse, fields),
      ...[...platforms.keys()].map((gpl) => summary(gpl, { taxon: taxa[gpl] ?? 'Homo sapiens' })),
    ]),
  );
  // One route for all samples, since a study can have thousands.
  ncbi.viewer({ targ: 'self', view: 'quick' }, ({ params: { acc = '' } }) => {
    const headers = { 'content-type': 'geo/text' };
    return new Response(sampleRecord(acc, definitions), { headers });
  });
}

/** The record of a sample that defines these columns: `NAME = definition`. */
function sampleRecord(gsm: string, definitions: readonly string[]): string {
  const record = lines(
    `^SAMPLE = ${gsm}`,
    `!Sample_title = title of ${gsm}`,
    `!Sample_geo_accession = ${gsm}`,
    '#ID_REF = ',
    ...definitions.map((line) => `#${line}`),
    '!sample_table_begin',
    'ID_REF\tVALUE',
    '!sample_table_end',
  );
  return crlf(record);
}

const COUNT_FILES = {
  norm_counts_TPM: 'norm_counts_TPM_GRCh38.p13_NCBI.tsv.gz',
  norm_counts_FPKM: 'norm_counts_FPKM_GRCh38.p13_NCBI.tsv.gz',
  raw_counts: 'raw_counts_GRCh38.p13_NCBI.tsv.gz',
} as const;

type CountKind = keyof typeof COUNT_FILES;

/** Where a count file of a study is, under the static host's root. */
export function countPath(gse: string, kind: CountKind): string {
  return `${countsFolder(gse)}${gse}_${COUNT_FILES[kind]}`;
}

/** NCBI's count files of a study, those that `kinds` names, each with rows of Gene IDs. */
export function serveCounts(
  ncbi: NcbiRouter,
  gse: string,
  gsms: readonly string[],
  kinds: Partial<Record<CountKind, readonly ValueRow[]>>,
): void {
  const named = Object.keys(kinds) as CountKind[];
  ncbi.directory(
    countsFolder(gse),
    named.map((kind) => ({ name: `${gse}_${COUNT_FILES[kind]}` })),
  );
  for (const kind of named) {
    const table = [['GeneID', ...gsms], ...(kinds[kind] ?? [])].map((row) => row.join('\t'));
    ncbi.file(countPath(gse, kind), gz(lines(...table)));
  }
}

/** NCBI's human gene table, under the static host's root. */
export const HUMAN_TABLE_PATH = 'rnaseq_counts/annot/Human.GRCh38.p13.annot.tsv.gz';

/** Where NCBI's annotation of a platform is, under the static host's root. */
export function annotationPath(gpl: string): string {
  return `platforms/GPL${gpl.slice(3, -3)}nnn/${gpl}/annot/${gpl}.annot.gz`;
}

/** NCBI's annotation of a platform: the ID, Gene ID, and symbol of each row, several joined with `///`. */
export function serveAnnotation(
  ncbi: NcbiRouter,
  gpl: string,
  rows: readonly (readonly [featureId: string, geneId: string, symbol: string])[],
): void {
  const text = lines(
    '^Annotation',
    '!Annotation_date = Aug 09 2016',
    `!Annotation_platform = ${gpl}`,
    '!platform_table_begin',
    'ID\tGene title\tGene symbol\tGene ID',
    ...rows.map(([id, geneId, symbol]) => [id, '', symbol, geneId].join('\t')),
    '!platform_table_end',
  );
  ncbi.file(annotationPath(gpl), gz(text));
}

/** The submitter's own table of a platform. The first column is `ID`. */
export function serveSubmitterTable(
  ncbi: NcbiRouter,
  gpl: string,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
): void {
  const text = lines(
    `^PLATFORM = ${gpl}`,
    '!platform_table_begin',
    ['ID', ...columns].join('\t'),
    ...rows.map((row) => row.join('\t')),
    '!platform_table_end',
  );
  ncbi.viewer({ acc: gpl, targ: 'self', view: 'data' }, crlf(text));
}

/** A platform that NCBI has not annotated, so that only the submitter's table is left. */
export function serveNoAnnotation(ncbi: NcbiRouter, ...platforms: string[]): void {
  for (const gpl of platforms) ncbi.missing(annotationPath(gpl));
}

export interface GeneSpec {
  description?: string;
  ensembl?: string[];
  id: string;
  /** The name of its locus in the genome: `YFL039C`, `AT4G18960`. */
  locusTag?: string;
  symbol?: string;
  synonyms?: string[];
  taxId?: number;
  taxname?: string;
}

export const TP53: GeneSpec = {
  id: '7157',
  symbol: 'TP53',
  synonyms: ['P53', 'LFS1'],
  ensembl: ['ENSG00000141510'],
  description: 'tumor protein p53',
};
export const ERBB2: GeneSpec = {
  id: '2064',
  symbol: 'ERBB2',
  synonyms: ['HER2', 'NEU'],
  ensembl: ['ENSG00000141736'],
  description: 'erb-b2 receptor tyrosine kinase 2',
};

/** A gene as NCBI's gene service reports it. `query` is there in answers to Gene IDs. */
export function geneReport(gene: GeneSpec, query?: string[]) {
  const { id, symbol, synonyms = [], ensembl = [], description } = gene;
  const { locusTag, taxId = 9606, taxname = 'Homo sapiens' } = gene;
  return {
    gene: {
      gene_id: id,
      ...(symbol && { symbol }),
      ...(description && { description }),
      tax_id: String(taxId),
      taxname,
      synonyms,
      ensembl_gene_ids: ensembl,
      ...(locusTag && { locus_tag: locusTag }),
    },
    ...(query && { query }),
  };
}

/** The address of a lookup of names in one organism, as the server writes it. */
export function genePath(names: readonly string[], organism = 'Homo sapiens'): string {
  const listed = names.map(encodeURIComponent).join(',');
  return `gene/symbol/${listed}/taxon/${encodeURIComponent(organism)}`;
}

/**
 * What the gene service answers to `names`, asked for in one call and in this order. It may return genes that no
 * name fits, as the real one does. Without any, NCBI knows none of the names.
 */
export function serveGeneNames(
  ncbi: NcbiRouter,
  names: readonly string[],
  genes: readonly GeneSpec[],
  organism?: string,
): void {
  const reports = genes.map((gene) => geneReport(gene, [gene.symbol ?? gene.id]));
  ncbi.datasets(genePath(names, organism), reports.length > 0 ? { reports } : {});
}

/** What the gene service answers to Gene IDs, asked for in one call and in this order. */
export function serveGeneIds(
  ncbi: NcbiRouter,
  ids: readonly string[],
  genes: readonly GeneSpec[],
): void {
  const reports = genes.map((gene) => geneReport(gene, [gene.id]));
  ncbi.datasets(`gene/id/${ids.join(',')}`, reports.length > 0 ? { reports } : {});
}
