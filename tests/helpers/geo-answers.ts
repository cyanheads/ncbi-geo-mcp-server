/**
 * @fileoverview NCBI's answers about records a test makes up: every address of a study, `esummary`, and `esearch`, in the shape of the real ones under `tests/fixtures/`.
 *
 * ```ts
 * const samples = [{ gsm: 'GSM901', characteristics: ['treatment: drug'] }, { gsm: 'GSM902' }];
 * serveStudy(ncbi, { gse: 'GSE900', samples });                 // the viewer, the matrix files, and empty folders
 * ncbi.directory(supplFolder('GSE900'), [{ name: 'GSE900_counts.csv.gz' }]);   // then replace a part
 * ncbi.eutils('esummary', {}, summaries([summary('GSE900', { title: 'A study' })]));
 * ncbi.eutils('esearch', {}, found(['200000900'], { total: 41 }));
 * ```
 * @module tests/helpers/geo-answers
 */

import { gz } from './fixtures.js';
import {
  matrixFolder,
  type SampleSpec,
  seriesMatrix,
  softSamples,
  softStudy,
} from './geo-records.js';
import type { NcbiRouter } from './ncbi-router.js';

/** Where Entrez starts numbering each kind of record. */
const UID_START = { GDS: 0, GPL: 100_000_000, GSE: 200_000_000, GSM: 300_000_000 } as const;

/** The UID of an accession: `200164073` for GSE164073. */
export function uidOf(accession: string): string {
  const start = UID_START[accession.slice(0, 3) as keyof typeof UID_START];
  return String(start + Number(accession.slice(3)));
}

/** The folder of what a study's submitter deposited, under the static host's root. */
export function supplFolder(gse: string): string {
  return matrixFolder(gse).replace(/matrix\/$/, 'suppl/');
}

const COUNT_FILES = {
  norm_counts_TPM: 'norm_counts_TPM_GRCh38.p13_NCBI.tsv.gz',
  norm_counts_FPKM: 'norm_counts_FPKM_GRCh38.p13_NCBI.tsv.gz',
  raw_counts: 'raw_counts_GRCh38.p13_NCBI.tsv.gz',
} as const;

export type CountKind = keyof typeof COUNT_FILES;
export const COUNT_KINDS = Object.keys(COUNT_FILES) as CountKind[];

/** Where a count file NCBI makes of a study is, under the static host's root. The server asks for the raw counts first. */
export function countPath(gse: string, kind: CountKind = 'raw_counts'): string {
  return `rnaseq_counts/${gse.slice(0, -3)}nnn/${gse}_${COUNT_FILES[kind]}`;
}

export interface StudySpec {
  gse: string;
  /** Every sample the study lists, when `samples` are only some of them. */
  listed?: string[];
  /** Lines of each matrix file beside those of its samples: `!Sample_library_strategy\t"RNA-Seq"`. */
  matrixLines?: string[];
  /** Lines of its record beside title, samples, and contacts: `!Series_type = …`. */
  recordLines?: string[];
  samples: SampleSpec[];
  /** Whether its matrix files have values. They do when absent. */
  withValues?: boolean;
}

/**
 * Everything the server asks about a public study except E-utilities: the record, the samples' records, a Series
 * Matrix for each platform, and no counts and no deposited files. Register another route after it to replace a part.
 */
export function serveStudy(ncbi: NcbiRouter, study: StudySpec): void {
  const { gse, samples, listed = samples.map(({ gsm }) => gsm), withValues = true } = study;
  ncbi.viewer({ acc: gse, targ: 'self' }, softStudy(gse, listed, study.recordLines));
  ncbi.viewer({ acc: gse, targ: 'gsm' }, softSamples(gse, samples));
  const platforms = Map.groupBy(samples, ({ platform = 'GPL1' }) => platform);
  const files = Array.from(platforms, ([platform, members]) => {
    const suffix = platforms.size > 1 ? `-${platform}` : '';
    const text = seriesMatrix(gse, members, { listed, lines: study.matrixLines ?? [] });
    return {
      name: `${gse}${suffix}_series_matrix.txt.gz`,
      text: withValues
        ? text
        : text.replace(/^!Sample_data_row_count.*$/m, (line) => line.replaceAll('3', '0')),
    };
  });
  ncbi.directory(matrixFolder(gse), files);
  for (const { name, text } of files) ncbi.file(`${matrixFolder(gse)}${name}`, gz(text));
  ncbi.missing(countPath(gse));
  ncbi.missing(supplFolder(gse));
  ncbi.missing(`${supplFolder(gse)}filelist.txt`);
}

/** The fields of an `esummary` record that the server reads, by NCBI's names. */
export interface SummaryFields {
  bioproject?: string;
  extrelations?: { relationtype: string; targetobject: string }[];
  /** Numbers without their prefix, `810;811`, as in `gpl` and `gse`. */
  gds?: string;
  gdstype?: string;
  geo2r?: 'yes' | '';
  gpl?: string;
  gse?: string;
  n_samples?: number | '';
  pdat?: string;
  ptechtype?: string;
  pubmedids?: string[];
  summary?: string;
  suppfile?: string;
  taxon?: string;
  title?: string;
}

/** One `esummary` record. What the test does not name is empty, as NCBI leaves it. */
export function summary(accession: string, fields: SummaryFields = {}) {
  const isKind = (kind: string) => accession.startsWith(kind);
  return {
    uid: uidOf(accession),
    accession,
    title: `Title of ${accession}`,
    summary: '',
    gds: '',
    gpl: isKind('GPL') ? accession.slice(3) : '',
    gse: isKind('GSE') ? accession.slice(3) : '',
    taxon: 'Homo sapiens',
    gdstype: '',
    ptechtype: '',
    pdat: '2024/07/16',
    suppfile: '',
    extrelations: [],
    n_samples: isKind('GSM') ? '' : 2,
    pubmedids: [],
    geo2r: '',
    bioproject: '',
    ...fields,
  };
}

/** What `esummary` answers when NCBI has these records and no others, for `ncbi.eutils('esummary', {}, …)`. */
export function summaries(records: readonly { uid: string }[]) {
  const known = new Map(records.map((record) => [record.uid, record]));
  return ({ id = '' }: Record<string, string>) => {
    const uids = id.split(',');
    const absent = (uid: string) => ({ uid, error: 'cannot get document summary' });
    const entries = uids.map((uid) => [uid, known.get(uid) ?? absent(uid)]);
    return { header: { type: 'esummary' }, result: { uids, ...Object.fromEntries(entries) } };
  };
}

export interface FoundOptions {
  /** Each term's own count, by the term as Entrez writes it. The terms of one record in a list are joined by `OR`. */
  counts?: Record<string, number> | Record<string, number>[];
  /** Quoted phrases that Entrez has no record of. */
  notFound?: string[];
  /** The query as Entrez read it. When absent, what was sent. */
  read?: string;
  /** Matches in all, when `uids` are only the first of them. */
  total?: number;
}

/** Entrez's stack of terms: each operator comes after the two parts it joins. */
function stackOf(counts: NonNullable<FoundOptions['counts']>) {
  const filters = Array.isArray(counts)
    ? counts.map((alternatives) => Object.entries(alternatives))
    : Object.entries(counts).map((entry) => [entry]);
  return filters.flatMap((alternatives, index) => [
    ...alternatives.flatMap(([term, count], place) => [
      { term, count: String(count) },
      ...(place > 0 ? ['OR'] : []),
    ]),
    ...(alternatives.length > 1 ? ['GROUP'] : []),
    ...(index > 0 ? ['AND'] : []),
  ]);
}

/** What `esearch` answers when `uids` match: the page the request asks for. For `ncbi.eutils('esearch', {}, …)`. */
export function found(uids: readonly string[], options: FoundOptions = {}) {
  const { counts = {}, notFound = [], read, total = uids.length } = options;
  return ({ term = '', retstart = '0', retmax = '20' }: Record<string, string>) => ({
    header: { type: 'esearch' },
    esearchresult: {
      count: String(total),
      idlist: uids.slice(Number(retstart), Number(retstart) + Number(retmax)),
      translationstack: stackOf(counts),
      querytranslation: read ?? term,
      ...(notFound.length > 0 && {
        warninglist: {
          quotedphrasesnotfound: notFound,
          outputmessages: total === 0 ? ['No items found.'] : [],
        },
      }),
    },
  });
}
