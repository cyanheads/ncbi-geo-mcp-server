/**
 * @fileoverview Files that hold no table or are too large to read as one, told by their name and size.
 * @module services/files/file-format
 */

import { TEXT_FILE_LIMITS, WORKBOOK_LIMITS } from '@/services/ncbi/limits.js';
import { fileType } from '@/services/ncbi/static-listing.js';
import type { RemoteFile } from '@/services/ncbi/types.js';

/** What a file is when it is not a table this server reads. */
export type UnreadableKind = 'container' | 'track' | 'raw_array' | 'archive' | 'document' | 'other';

const EXTENSIONS: Record<UnreadableKind, string> = {
  container:
    'H5 H5AD H5MU H5SEURAT HDF5 LOOM RDS RDA RDATA ROBJ MTX MEX NPY NPZ ZARR PKL PICKLE PARQUET FEATHER MAT COOL MCOOL HIC CLOUPE',
  track: 'BW BIGWIG BB BIGBED WIG BEDGRAPH BDG BG TDF BAM BAI CRAM SAM BCF TBI',
  raw_array: 'CEL CHP CYCHP IDAT GPR PAIR XYS CDF BPMAP BGX',
  archive: 'TAR TGZ ZIP RAR 7Z',
  document: 'PDF DOC DOCX PPT PPTX RTF HTML HTM',
  other: 'TIF TIFF PNG JPG JPEG GIF BMP SVG SVS CZI FASTA FA FASTQ FQ FNA FAA 2BIT JSON XML',
};

const KINDS: ReadonlyMap<string, UnreadableKind> = new Map(
  Object.entries(EXTENSIONS).flatMap(([kind, extensions]) =>
    extensions.split(' ').map((extension) => [extension, kind as UnreadableKind] as const),
  ),
);

/** What kind of file a name says it is; `undefined` when it can be a table, a name without an extension included. */
export function unreadableKind(name: string): UnreadableKind | undefined {
  return KINDS.get(fileType(name));
}

/** Why a submitter's file cannot be read as a table, by its name and size; `undefined` when it can be one. */
export function tableProblem({
  name,
  type,
  sizeBytes = 0,
}: Pick<RemoteFile, 'name' | 'type' | 'sizeBytes'>): UnreadableKind | 'too_large' | undefined {
  // A file named `.xls` is often text, so only the names that are sure to be workbooks get their lower limit.
  const { storedBytes } = /^XLS[XM]$/.test(type) ? WORKBOOK_LIMITS : TEXT_FILE_LIMITS;
  return unreadableKind(name) ?? (sizeBytes > storedBytes ? 'too_large' : undefined);
}

/** A kind in a sentence that starts `This is`. */
export const KIND_NAMES = {
  container: 'a data container, such as an H5 or RDS file',
  track: 'a signal track or alignment file',
  raw_array: 'a raw array file',
  archive: 'an archive of other files',
  document: 'a document',
  other: 'an image, a sequence file, or another file without a table',
} as const satisfies Record<UnreadableKind, string>;
