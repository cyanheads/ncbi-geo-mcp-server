/**
 * @fileoverview Every file of a study or a sample, from GEO's folders and the list of its raw archive, and which tool reads each.
 * @module mcp-server/tools/file-listing
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { notFound } from '@cyanheads/mcp-ts-core/errors';
import { tableProblem, type UnreadableKind, unreadableKind } from '@/services/files/file-format.js';
import { isExpressionMatrix } from '@/services/files/file-url.js';
import { staticDirectory } from '@/services/ncbi/accession.js';
import { optionalPart } from '@/services/ncbi/call-budget.js';
import { MATRIX_FILE_LIMITS } from '@/services/ncbi/limits.js';
import type { Accession, Gap, RemoteFile } from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';

/** A file, and what a caller can do with it. */
export interface ListedFile extends RemoteFile {
  notReadableBecause?: UnreadableKind | 'too_large';
  readable: boolean;
  readWith?: 'ncbigeo_read_file' | 'ncbigeo_get_expression';
}

export interface FileListing {
  files: RemoteFile[];
  gaps: Gap[];
}

/** The parts of a listing that hold what submitters sent. A gap in one leaves open whether there is any. */
const SUBMITTER_PARTS = { folder: 'supplementary files', archive: 'files in the raw archive' };

/** Whether the listing is known to hold every file the submitter sent. */
export function hasAllSubmitterFiles({ gaps }: FileListing): boolean {
  const parts: readonly string[] = Object.values(SUBMITTER_PARTS);
  return !gaps.some(({ part }) => parts.includes(part));
}

/** Which tool reads a file, or why none does, by its name and size. */
export function withReader(file: RemoteFile): ListedFile {
  const { name, url, sizeBytes = 0 } = file;
  const isMatrix = isExpressionMatrix(name);
  const matrixProblem = sizeBytes > MATRIX_FILE_LIMITS.storedBytes ? 'too_large' : undefined;
  const ownProblem = url ? tableProblem(file) : (unreadableKind(name) ?? 'archive');
  const notReadableBecause = isMatrix ? matrixProblem : ownProblem;
  if (notReadableBecause) return { ...file, readable: false, notReadableBecause };
  return {
    ...file,
    readable: true,
    readWith: isMatrix ? 'ncbigeo_get_expression' : 'ncbigeo_read_file',
  };
}

/** A part of a listing: what a gap calls it, and how it is read. `undefined` stands for a folder that does not exist. */
type Part = [name: string, read: (ctx: Context) => Promise<RemoteFile[] | undefined>];

/**
 * Reads the parts side by side, each into a list in the same place. One that fails is a gap, unless nothing was
 * found: then it is not known whether there are files, and the failure is thrown.
 */
async function readParts(
  parts: readonly Part[],
  gaps: Gap[],
  ctx: Context,
): Promise<RemoteFile[][]> {
  const failures: unknown[] = [];
  const read = await Promise.all(
    parts.map(async ([name, readPart]) => {
      const files = await optionalPart(name, gaps, ctx, async (partCtx) => {
        try {
          return await readPart(partCtx);
        } catch (error) {
          failures.push(error);
          throw error;
        }
      });
      return files ?? [];
    }),
  );
  if (failures.length > 0 && read.every((files) => files.length === 0)) throw failures[0];
  return read;
}

/**
 * The study's own files, those of its samples, its Series Matrix files, and NCBI's counts. Throws the `accession_*`
 * reasons when GEO has no such public study.
 */
export async function studyFiles(study: Accession, ctx: Context): Promise<FileListing> {
  const { listing, records } = getServices();
  const gaps: Gap[] = [];
  const [inFolder = [], inArchive = [], matrices = [], counts = []] = await readParts(
    [
      [SUBMITTER_PARTS.folder, (part) => listing.directory(staticDirectory(study, 'suppl'), part)],
      [SUBMITTER_PARTS.archive, (part) => listing.fileList(study.id, part)],
      ['Series Matrix files', (part) => listing.directory(staticDirectory(study, 'matrix'), part)],
      ["NCBI's count files", (part) => listing.ncbiCounts(study.id, part)],
    ],
    gaps,
    ctx,
  );

  // The archive's own entry has its exact size, which the folder rounds.
  const isArchive = ({ level, url }: RemoteFile) => level === 'study' && url !== undefined;
  const exact = new Map(inArchive.filter(isArchive).map((file) => [file.name, file]));
  // GEO's `filelist.txt` is the one file here that no submitter sent. The archive's entries are what it says.
  const own = inFolder
    .filter(({ origin }) => origin === 'submitter')
    .map((file) => exact.get(file.name) ?? file);
  const listed = new Set(own);
  const files = [...own, ...inArchive.filter((file) => !listed.has(file)), ...matrices, ...counts];
  // An accession without a folder can be a study without files, a private one, or none at all.
  if (files.length === 0) await records.study(study.id, ctx);
  return { files, gaps };
}

/** The files of one sample. Throws the `accession_*` reasons when GEO has no such public sample. */
export async function sampleFiles(sample: Accession, ctx: Context): Promise<FileListing> {
  const { listing, records } = getServices();
  const files = await listing.directory(staticDirectory(sample, 'suppl'), ctx);
  if (files) return { files, gaps: [] };
  const state = await records.state(sample, ctx);
  if (state.state === 'found') return { files: [], gaps: [] };
  const { state: name, message, ...dates } = state;
  throw notFound(message, { reason: `accession_${name}`, ...dates });
}
