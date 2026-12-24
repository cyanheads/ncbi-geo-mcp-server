/**
 * @fileoverview The only files a caller can name: those in the `suppl` folder of a GEO study or sample, by file name or by URL.
 * @module services/files/file-url
 */

import { type McpError, validationError } from '@cyanheads/mcp-ts-core/errors';
import { accessionStub, parseAccession, staticDirectory } from '@/services/ncbi/accession.js';
import { STATIC_HOST, STATIC_URL, VIEWER_HOST } from '@/services/ncbi/hosts.js';
import { fileType } from '@/services/ncbi/static-listing.js';
import type { Accession, RemoteFile } from '@/services/ncbi/types.js';

/** GEO numbers the files of a matrix it has split: `GSE9-GPL2_series_matrix-1.txt.gz`. */
const SERIES_MATRIX = /_series_matrix(?:-\d+)?\.txt(?:\.gz)?$/i;
const NCBI_COUNTS = /_(?:raw|norm)_counts_.*_NCBI\.tsv(?:\.gz)?$/i;

/** Whether the file is a Series Matrix or one of NCBI's count files, which `ncbigeo_get_expression` reads. */
export function isExpressionMatrix(name: string): boolean {
  return SERIES_MATRIX.test(name) || NCBI_COUNTS.test(name);
}

function invalidFile(input: string): McpError {
  return validationError(
    `"${input}" is not the name or URL of a supplementary file of a study or sample.`,
    { reason: 'invalid_file' },
  );
}

/** Where GEO keeps a file of `accession`. */
function folderOf(accession: Accession, name: string): string {
  if (accession.kind === 'GSE' && SERIES_MATRIX.test(name)) {
    return staticDirectory(accession, 'matrix');
  }
  if (accession.kind === 'GSE' && NCBI_COUNTS.test(name)) {
    return `rnaseq_counts/${accessionStub(accession.id)}/`;
  }
  return staticDirectory(accession, 'suppl');
}

/** A name that is one path segment: no separator, no control character, and not a step to another folder. */
function isFileName(name: string): boolean {
  return !/[/\\\p{Cc}]/u.test(name) && name !== '.' && name !== '..';
}

function describe(
  accession: Accession,
  name: string,
  folder = folderOf(accession, name),
): RemoteFile {
  const isSample = accession.kind === 'GSM';
  return {
    name,
    type: fileType(name),
    level: isSample ? 'sample' : 'study',
    origin: isExpressionMatrix(name) ? 'ncbi' : 'submitter',
    ...(isSample && { gsm: accession.id }),
    url: `${STATIC_URL}${folder}${encodeURIComponent(name)}`,
  };
}

/** The study or sample a file name starts with. */
function accessionOfName(name: string): Accession | undefined {
  const id = /^GS[EM]\d+(?=\D)/i.exec(name)?.[0].toUpperCase();
  return id === undefined ? undefined : { id, kind: id.startsWith('GSE') ? 'GSE' : 'GSM' };
}

/** A path into the two accepted folders, or the two whose files another tool reads. */
const LOCATION =
  /^\/geo\/(?:(?:series|samples)\/[^/]+\/(?<id>GS[EM]\d+)\/(?:suppl|matrix)|rnaseq_counts\/[^/]+)\/(?<file>[^/]+)$/;

/** The file that the download link of a GEO page names in its `acc` and `file`. */
function fileOfDownload({ username, password, port, searchParams }: URL): RemoteFile | undefined {
  if (username || password || port) return;
  const [[acc, ...otherAccs], [name, ...otherNames]] = [
    searchParams.getAll('acc'),
    searchParams.getAll('file'),
  ];
  if (!acc || !name || otherAccs.length + otherNames.length > 0 || !isFileName(name)) return;
  const accession = parseAccession(acc);
  return accession?.kind === 'GSE' || accession?.kind === 'GSM'
    ? describe(accession, name)
    : undefined;
}

/** The file a URL names; `undefined` when the URL is not exactly one of GEO's. */
function fileAt(text: string): RemoteFile | undefined {
  const url = URL.parse(text);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'ftp:')) return;
  if (url.hostname === VIEWER_HOST.hostname && /^\/geo\/download\/?$/.test(url.pathname)) {
    return fileOfDownload(url);
  }
  if (url.hostname !== STATIC_HOST.hostname) return;
  if (url.username || url.password || url.port || url.search || url.hash) return;
  // Parsing drops what a caller wrote around the path: `..` steps, a default port, an empty query.
  const written = /^[a-z]+:\/\/(?<host>[^/]*)(?<path>.*)$/is.exec(text)?.groups;
  if (written?.host?.toLowerCase() !== STATIC_HOST.hostname) return;
  if (/[\\?#\p{Cc}]|\/(?:\.|%2e){1,2}(?:\/|$)/iu.test(written.path ?? '')) return;

  const { id, file = '' } = LOCATION.exec(url.pathname)?.groups ?? {};
  let name: string;
  try {
    name = decodeURIComponent(file);
  } catch {
    // A percent sign that encodes nothing.
    return;
  }
  if (name === '' || !isFileName(name)) return;
  const accession = id === undefined ? accessionOfName(name) : parseAccession(id);
  if (!accession) return;
  // The kind of accession, its folder, and the name have to belong together.
  const folder = url.pathname.slice('/geo/'.length, -file.length);
  const isInPlace =
    folder === folderOf(accession, name) || folder === staticDirectory(accession, 'suppl');
  return isInPlace ? describe(accession, name, folder) : undefined;
}

/**
 * The file a caller means by a name that starts with its GSE or GSM, or by its URL. `ftp` URLs become `https`. The
 * returned URL is always built from the accession and the name, never passed through. A Series Matrix or an NCBI
 * count file is recognized too, for the reader to refuse with a reason. Throws `invalid_file` for anything else.
 */
export function submitterFile(input: string): RemoteFile {
  const text = input.trim();
  if (/^[a-z][a-z\d+.-]*:/i.test(text)) {
    const file = fileAt(text);
    if (!file) throw invalidFile(input);
    return file;
  }
  const accession = accessionOfName(text);
  if (!accession || !isFileName(text)) throw invalidFile(input);
  // GEO writes the accession in capitals, and its file names are case-sensitive.
  return describe(accession, `${accession.id}${text.slice(accession.id.length)}`);
}
