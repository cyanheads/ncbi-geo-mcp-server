/**
 * @fileoverview What a study has to read: its standard matrices with the samples they leave out, the submitter's tables, its other files, and what its record says about single cells. Pure functions.
 * @module mcp-server/tools/study-data
 */

import { tableProblem } from '@/services/files/file-format.js';
import { MATRIX_FILE_LIMITS } from '@/services/ncbi/limits.js';
import type {
  MatrixHeader,
  MatrixRef,
  RemoteFile,
  SampleSheet,
  StudyRecord,
} from '@/services/ncbi/types.js';
import { mtxLabels } from './mtx-labels.js';

/** One matrix file that NCBI makes or keeps in a standard form. */
export interface StandardMatrix {
  hasValues: boolean;
  platform?: string;
  /** Whether it has values and is under the read limit. */
  readable: boolean;
  sampleCount: number;
  /** For a Series Matrix. {@link countedSamples} names those of the count files, when they are the same in each. */
  samplesMissing?: string[];
  /** Absent when it is not known which samples the file should have. */
  samplesMissingTotal?: number;
  sizeBytes?: number;
  source: MatrixRef['source'];
  url: string;
  valueTypes: MatrixRef['valueType'][];
}

const without = (gsms: readonly string[], held: ReadonlySet<string>) =>
  gsms.filter((gsm) => !held.has(gsm));

/**
 * NCBI's count files, then every Series Matrix, those with an empty table included. A count file is held against
 * all samples of the study, and a Series Matrix against those of its platform, whose samples can fill several files.
 * `hasUnreadHeader` says that the study has more matrix files than `headers`.
 */
export function standardMatrices(
  { sampleIds: studySamples }: StudyRecord,
  countFiles: readonly MatrixRef[],
  headers: readonly MatrixHeader[],
  sheet: SampleSheet | undefined,
  { hasUnreadHeader = false }: { hasUnreadHeader?: boolean } = {},
): StandardMatrix[] {
  const size = ({ compressedBytes }: MatrixRef | MatrixHeader) =>
    compressedBytes === undefined ? {} : { sizeBytes: compressedBytes };
  const fits = ({ compressedBytes = 0 }: MatrixRef | MatrixHeader) =>
    compressedBytes <= MATRIX_FILE_LIMITS.storedBytes;
  const samplesRead = new Set(sheet?.samples.map(({ gsm }) => gsm));
  const isSheetWhole = without(studySamples, samplesRead).length === 0;
  const missingOn = (gpl: string): string[] | undefined => {
    // A sample that was not read can be on any platform.
    if (!sheet || !isSheetWhole) return;
    const held = headers.flatMap(({ platform, sampleIds }) => (platform === gpl ? sampleIds : []));
    const expected = sheet.samples.flatMap(({ platform, gsm }) => (platform === gpl ? gsm : []));
    const missing = without(expected, new Set(held));
    // The file that was not read can hold them.
    return missing.length > 0 && hasUnreadHeader ? undefined : missing;
  };
  return [
    ...countFiles.map((file): StandardMatrix => {
      const { source, valueType, sampleIds, url } = file;
      return {
        source,
        valueTypes: [valueType],
        hasValues: true,
        readable: fits(file),
        sampleCount: sampleIds.length,
        samplesMissingTotal: without(studySamples, new Set(sampleIds)).length,
        ...size(file),
        url,
      };
    }),
    ...headers.map((header): StandardMatrix => {
      const { platform, rowCount, sampleIds, url } = header;
      const missing = missingOn(platform);
      return {
        source: 'series_matrix',
        platform,
        valueTypes: rowCount > 0 ? ['submitter'] : [],
        hasValues: rowCount > 0,
        readable: rowCount > 0 && fits(header),
        sampleCount: sampleIds.length,
        ...(missing && { samplesMissing: missing, samplesMissingTotal: missing.length }),
        ...size(header),
        url,
      };
    }),
  ];
}

/**
 * Which of the study's samples NCBI's count files hold: the shorter side of the split, or the samples left out when
 * both are as long. Neither when no sample is left out, nor when the files hold different ones, since no one list is
 * then true of them all.
 */
export function countedSamples(
  { sampleIds }: StudyRecord,
  countFiles: readonly MatrixRef[],
): { samplesWithCounts?: string[]; samplesWithoutCounts?: string[] } {
  const [leftOut = [], ...others] = countFiles.map((file) =>
    without(sampleIds, new Set(file.sampleIds)),
  );
  const isShared = others.every((other) => other.join() === leftOut.join());
  if (leftOut.length === 0 || !isShared) return {};
  const held = without(sampleIds, new Set(leftOut));
  return held.length < leftOut.length
    ? { samplesWithCounts: held }
    : { samplesWithoutCounts: leftOut };
}

/** Whether a submitter's file can be read as a table, by its name and size. */
export function isReadableTable(file: RemoteFile): boolean {
  return file.origin === 'submitter' && tableProblem(file) === undefined;
}

/** Readmes can be opened directly but are not suggestions for a table of measurements. */
export function isReadme({ name }: RemoteFile): boolean {
  return /(?:^|[^\p{L}\p{N}])read[\s._-]?me(?:$|[^\p{L}\p{N}])/iu.test(name);
}

/** Exclude documentation and MTX labels, including lists shared across a study's samples. */
export function valueTables(
  files: readonly RemoteFile[],
  study: readonly RemoteFile[],
): RemoteFile[] {
  const isLabel = mtxLabels(study);
  return files.filter((file) => isReadableTable(file) && !isReadme(file) && !isLabel(file));
}

/** Formats made for cell-by-gene matrices. RDS and HDF5 are left out, since they hold anything. */
const CELL_FORMATS: ReadonlySet<string> = new Set(
  'H5 H5AD H5MU H5SEURAT LOOM MTX MEX CLOUPE'.split(' '),
);

/** How to get the cell-by-gene matrices among a study's files; `undefined` when it has none. */
export function cellMatrixAdvice(files: readonly RemoteFile[]): string | undefined {
  const matrices = files.filter(({ type }) => CELL_FORMATS.has(type));
  const [level, ...otherLevels] = new Set(matrices.map((file) => file.level));
  if (level === undefined) return;
  const types = [...new Set(matrices.map(({ type }) => type))].join(', ');
  return `It has cell-by-gene matrices (${types}), which this server does not read: download them from the URLs that ncbigeo_list_files gives with level: ${otherLevels.length > 0 ? 'all' : level}.`;
}

/**
 * Assays and software of single cells. `single cell` alone would also match the suspensions and clones of bulk
 * studies, and `snRNA` alone is small nuclear RNA.
 */
const CELL_WORDS =
  /\bsingle[- ](?:cell|nucle(?:us|i|ar))[- ](?:RNA|ATAC|transcript|sequenc|multi-?om|gene expression|genom)[\w-]*(?:[- ]seq\w*)?|\bs[cn]-?(?:RNA|ATAC)[- ]?seq\w*|\b10x genomics\b|\bcell ?ranger\b/gi;

/** The phrases of `texts` that {@link CELL_WORDS} matches, as first written, each once whatever its case. */
function cellPhrases(texts: readonly string[]): string[] {
  const phrases = new Map<string, string>();
  for (const phrase of texts.flatMap((text) => text.match(CELL_WORDS) ?? [])) {
    const form = phrase.toLowerCase();
    if (!phrases.has(form)) phrases.set(form, phrase);
  }
  return [...phrases.values()];
}

/** A count of samples in words: `1 sample`, `3 samples`. */
export const samplesIn = (count: number) => `${count} ${count === 1 ? 'sample' : 'samples'}`;

/**
 * What the record, the samples, and the file names say that points to single cells, each as `place: words`. It
 * quotes and does not judge: a bulk study can cite a single-cell one.
 */
export function singleCellEvidence(
  { title, summary = '', overallDesign = '' }: StudyRecord,
  sheet: SampleSheet | undefined,
  files: readonly RemoteFile[],
): string[] {
  const samples = sheet?.samples ?? [];
  const evidence: string[] = [];
  const prose = { title, summary, 'overall design': overallDesign };
  for (const [place, text] of Object.entries(prose)) {
    const phrases = cellPhrases([text]);
    if (phrases.length > 0) evidence.push(`${place}: ${phrases.join(', ')}`);
  }

  const sources = Map.groupBy(samples, ({ library }) => library?.source);
  for (const [source, { length }] of sources) {
    if (source && /single[- ](?:cell|nucle)/i.test(source)) {
      evidence.push(`library source: ${source} (${samplesIn(length)})`);
    }
  }
  const processed = samples.filter(({ processing }) => cellPhrases(processing).length > 0);
  if (processed.length > 0) {
    const phrases = cellPhrases(processed.flatMap(({ processing }) => processing));
    evidence.push(`data processing: ${phrases.join(', ')} (${samplesIn(processed.length)})`);
  }

  const formats = new Set(files.map(({ type }) => type).filter((type) => CELL_FORMATS.has(type)));
  if (formats.size > 0) evidence.push(`files: ${[...formats].join(', ')}`);
  return evidence;
}

export interface LibraryGroup {
  samples: number;
  source?: string;
  strategy?: string;
}

/** Samples counted by library strategy and source, the most common first. Samples without a library are not counted. */
export function libraryGroups({ samples }: SampleSheet): LibraryGroup[] {
  const groups = new Map<string, LibraryGroup>();
  for (const { library } of samples) {
    const { strategy, source } = library ?? {};
    if (!strategy && !source) continue;
    const id = JSON.stringify([strategy, source]);
    const group = groups.get(id) ?? {
      ...(strategy && { strategy }),
      ...(source && { source }),
      samples: 0,
    };
    group.samples++;
    groups.set(id, group);
  }
  return [...groups.values()].toSorted((a, b) => b.samples - a.samples);
}
