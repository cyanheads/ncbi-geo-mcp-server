/**
 * @fileoverview The header of a Series Matrix file: its study, and a column of fields for each sample. The download ends where the value table begins.
 * @module services/geo/matrix-header
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { staticDirectory } from '@/services/ncbi/accession.js';
import { modifiedDate } from '@/services/ncbi/dates.js';
import { STATIC_HOST, STATIC_URL } from '@/services/ncbi/hosts.js';
import { type ByteLimits, MATRIX_FILE_LIMITS } from '@/services/ncbi/limits.js';
import { contentLength, decodedChunks, textLines } from '@/services/ncbi/read-body.js';
import { retryRead } from '@/services/ncbi/retry-read.js';
import type { MatrixHeader } from '@/services/ncbi/types.js';
import {
  incompleteAnswer,
  unrecognizedAnswer,
  upstreamUnavailable,
} from '@/services/ncbi/upstream-errors.js';
import { getServices } from '@/services/services.js';
import {
  addValue,
  deepFreeze,
  type Fields,
  keptKey,
  type SampleRecord,
  sampleRecord,
  studyRecord,
} from './soft-parser.js';

/** What a matrix file says before its table. */
export interface MatrixFile {
  header: MatrixHeader;
  samples: SampleRecord[];
  /** The study's own fields, the same as in its record. */
  series: Fields;
  /** Every sample of the study, those of its other matrix files included. */
  studySampleIds: string[];
}

/** A file of any stored size has a header worth reading, so only what is unpacked counts. */
const HEADER_LIMITS: ByteLimits = {
  storedBytes: Number.POSITIVE_INFINITY,
  decodedBytes: MATRIX_FILE_LIMITS.decodedBytes,
};

const matrixDirectory = (study: string) => staticDirectory({ kind: 'GSE', id: study }, 'matrix');

/** Names of a study's matrix files, usually one per platform. `undefined` when it has no directory for them. */
export async function listMatrixFiles(study: string, ctx: Context): Promise<string[] | undefined> {
  const files = await getServices().listing.directory(matrixDirectory(study), ctx);
  return files
    ?.map(({ name }) => name)
    .filter((name) => /_series_matrix(?:-\d+)?\.txt\.gz$/.test(name));
}

/** Reads one of {@link listMatrixFiles} up to its table. */
export function readMatrixFile(study: string, name: string, ctx: Context): Promise<MatrixFile> {
  const path = `${matrixDirectory(study)}${name}`;
  return retryRead(`read the header of ${name}`, ctx, async () => {
    const response = await getServices().http.staticFile(path, { allow404: true }, ctx);
    if (!response) throw upstreamUnavailable(STATIC_HOST, 'no longer has a file it listed');
    const { series, samples } = await readFields(
      textLines(decodedChunks(response, HEADER_LIMITS, ctx)),
    );
    const compressedBytes = contentLength(response);
    const fileDate = modifiedDate(response);
    return toMatrixFile(series, samples, {
      study,
      url: `${STATIC_URL}${path}`,
      ...(compressedBytes !== undefined && { compressedBytes }),
      ...(fileDate && { fileDate }),
    });
  });
}

async function readFields(
  lines: AsyncIterable<string>,
): Promise<{ series: Fields; samples: Fields[] }> {
  const series = new Map<string, string[]>();
  let samples: Map<string, string[]>[] | undefined;
  // Most values repeat across samples, and a slice of a line keeps the whole line in memory: one copy of each is held.
  const copies = new Map<string, string>();
  const copyOf = (text: string) => {
    const known = copies.get(text);
    if (known !== undefined) return known;
    const copy = Buffer.from(text).toString();
    copies.set(copy, copy);
    return copy;
  };
  for await (const line of lines) {
    if (line === '!series_matrix_table_begin') {
      if (!samples) throw unrecognizedAnswer(STATIC_HOST);
      return { series, samples };
    }
    if (line === '') continue;
    const [, kind, name = ''] = /^!(Series|Sample)_(\S+)/.exec(line) ?? [];
    if (kind !== 'Series' && kind !== 'Sample') throw unrecognizedAnswer(STATIC_HOST);
    const key = keptKey(kind, name);
    if (!key) continue;

    const cells = cellsOf(line);
    if (kind === 'Series') {
      for (const cell of cells) addValue(series, key, cell);
      continue;
    }
    samples ??= cells.map(() => new Map());
    // A line of another length would put values on the wrong samples.
    if (cells.length !== samples.length) throw unrecognizedAnswer(STATIC_HOST);
    for (const [index, sample] of samples.entries()) {
      addValue(sample, key, copyOf(cells[index] ?? ''));
    }
  }
  throw incompleteAnswer(STATIC_HOST);
}

/** The cells after a line's key. A quoted cell doubles the quotes inside it, and can hold a tab. */
function cellsOf(line: string): string[] {
  const cells: string[] = [];
  let tab = line.indexOf('\t');
  while (tab !== -1) {
    const start = tab + 1;
    if (line[start] === '"') {
      const end = closingQuote(line, start + 1);
      cells.push(line.slice(start + 1, end).replaceAll('""', '"'));
      tab = end + 1 < line.length ? end + 1 : -1;
    } else {
      tab = line.indexOf('\t', start);
      cells.push(line.slice(start, tab === -1 ? undefined : tab));
    }
  }
  return cells;
}

/** The index of the quote that ends a cell: the first single one with a tab or nothing after it. */
function closingQuote(line: string, from: number): number {
  for (let at = line.indexOf('"', from); at !== -1; at = line.indexOf('"', at + 1)) {
    if (line[at + 1] === '"') at++;
    else if (at + 1 === line.length || line[at + 1] === '\t') return at;
  }
  throw unrecognizedAnswer(STATIC_HOST);
}

function toMatrixFile(
  series: Fields,
  fields: readonly Fields[],
  file: Pick<MatrixHeader, 'study' | 'url' | 'compressedBytes' | 'fileDate'>,
): MatrixFile {
  const samples = fields.map((sample) => sampleRecord(sample, STATIC_HOST, file.study));
  const platform = samples[0]?.platform;
  // Samples of one file can differ in this count. The table has a row for each ID that any of them has.
  const rowCounts = samples.flatMap(({ dataRowCount }) => dataRowCount ?? []);
  if (platform === undefined || rowCounts.length === 0) throw unrecognizedAnswer(STATIC_HOST);
  const { sampleIds, superSeriesOf } = studyRecord(file.study, series, STATIC_HOST);
  const header: MatrixHeader = {
    ...file,
    platform,
    rowCount: rowCounts.reduce((most, count) => Math.max(most, count)),
    sampleIds: samples.map(({ gsm }) => gsm),
    superSeriesOf,
    studyTaxIds: (series.get('platform_taxid') ?? []).map(Number),
  };
  return { header: deepFreeze(header), samples, series, studySampleIds: sampleIds };
}
