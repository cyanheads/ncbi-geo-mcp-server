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

/** One matrix file that NCBI makes or keeps in a standard form. */
export interface StandardMatrix {
  hasValues: boolean;
  platform?: string;
  /** Whether it has values and is under the read limit. */
  readable: boolean;
  sampleCount: number;
  /** Absent when it is not known which samples the file should have. */
  samplesMissing?: string[];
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
 */
export function standardMatrices(
  { sampleIds: studySamples }: StudyRecord,
  countFiles: readonly MatrixRef[],
  headers: readonly MatrixHeader[],
  sheet: SampleSheet | undefined,
): StandardMatrix[] {
  const size = ({ compressedBytes }: MatrixRef | MatrixHeader) =>
    compressedBytes === undefined ? {} : { sizeBytes: compressedBytes };
  const fits = ({ compressedBytes = 0 }: MatrixRef | MatrixHeader) =>
    compressedBytes <= MATRIX_FILE_LIMITS.storedBytes;
  const samplesOn = new Map<string, Set<string>>();
  for (const { platform, sampleIds } of headers) {
    samplesOn.set(platform, new Set([...(samplesOn.get(platform) ?? []), ...sampleIds]));
  }
  return [
    ...countFiles.map((file): StandardMatrix => {
      const { source, valueType, sampleIds, url } = file;
      return {
        source,
        valueTypes: [valueType],
        hasValues: true,
        readable: fits(file),
        sampleCount: sampleIds.length,
        samplesMissing: without(studySamples, new Set(sampleIds)),
        ...size(file),
        url,
      };
    }),
    ...headers.map((header): StandardMatrix => {
      const { platform, rowCount, sampleIds, url } = header;
      const expected = sheet?.samples.filter((sample) => sample.platform === platform);
      const held = samplesOn.get(platform) ?? new Set();
      return {
        source: 'series_matrix',
        platform,
        valueTypes: rowCount > 0 ? ['submitter'] : [],
        hasValues: rowCount > 0,
        readable: rowCount > 0 && fits(header),
        sampleCount: sampleIds.length,
        ...(expected && {
          samplesMissing: without(
            expected.map(({ gsm }) => gsm),
            held,
          ),
        }),
        ...size(header),
        url,
      };
    }),
  ];
}

/** Whether a submitter's file can be read as a table, by its name and size. */
export function isReadableTable(file: RemoteFile): boolean {
  return file.origin === 'submitter' && tableProblem(file) === undefined;
}

/** Formats made for cell-by-gene matrices. RDS and HDF5 are left out, since they hold anything. */
const CELL_FORMATS: ReadonlySet<string> = new Set(
  'H5 H5AD H5MU H5SEURAT LOOM MTX MEX CLOUPE'.split(' '),
);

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
