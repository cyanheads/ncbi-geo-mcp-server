/**
 * @fileoverview Files on GEO's static host, from its directory pages, each study's `filelist.txt`, and the headers of NCBI's count files.
 * @module services/ncbi/static-listing
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { getServices, type StaticListing } from '@/services/services.js';
import { accessionStub, staticDirectory } from './accession.js';
import { isoDate, modifiedDate } from './dates.js';
import { ExpiringCache } from './expiring-cache.js';
import { STATIC_HOST, STATIC_URL } from './hosts.js';
import { contentLength } from './read-body.js';
import { retryRead } from './retry-read.js';
import type { RemoteFile } from './types.js';
import { incompleteAnswer, unrecognizedAnswer } from './upstream-errors.js';

const HOUR_MS = 60 * 60 * 1000;
const FILE_LIST = 'filelist.txt';

/** What follows the study in the names of NCBI's count files. A study has all three or none. */
const RAW_COUNTS = '_raw_counts_GRCh38.p13_NCBI.tsv.gz';
const NORMALIZED_COUNTS = [
  '_norm_counts_FPKM_GRCh38.p13_NCBI.tsv.gz',
  '_norm_counts_TPM_GRCh38.p13_NCBI.tsv.gz',
];

/** Upper-cased extension, without a compression suffix: `CSV` for `counts.csv.gz`. `OTHER` when the name has none. */
export function fileType(name: string): string {
  const extension = /\.([a-z0-9]*[a-z][a-z0-9]*)$/i;
  const plain = name.replace(/\.(?:gz|bz2)$/i, '');
  return (extension.exec(plain) ?? extension.exec(name))?.[1]?.toUpperCase() ?? 'OTHER';
}

/** Builds the listing service. Its cache holds what was found; a missing directory or file is asked for again. */
export function createStaticListing(): StaticListing {
  const listings = new ExpiringCache<RemoteFile[]>({ maxAgeMs: HOUR_MS, maxEntries: 500 });

  /** Asks for `path` once an hour. */
  async function listing(
    path: string,
    ctx: Context,
    { headOnly, read }: { headOnly?: true; read: (response: Response) => Promise<RemoteFile[]> },
  ): Promise<RemoteFile[] | undefined> {
    const known = listings.get(path);
    if (known) return [...known];
    const files = await retryRead(`list ${path}`, ctx, async () => {
      const options = { allow404: true, ...(headOnly && { headOnly }) };
      const response = await getServices().http.staticFile(path, options, ctx);
      return response && read(response);
    });
    // A caller may sort or cut what it gets, so the cache keeps an array of its own.
    if (files) listings.set(path, [...files]);
    return files;
  }

  const directory: StaticListing['directory'] = (path, ctx) => {
    const folder = path.endsWith('/') ? path : `${path}/`;
    const read = async (page: Response) => parseDirectory(await page.text(), folder);
    return listing(folder, ctx, { read });
  };

  /** One file by its name: itself, or nothing when it is not there. */
  const named = async (folder: string, name: string, ctx: Context): Promise<RemoteFile[]> => {
    const read = async (response: Response) => [describeFile(response, folder, name)];
    return (await listing(`${folder}${name}`, ctx, { headOnly: true, read })) ?? [];
  };

  return {
    directory,

    fileList(study, ctx) {
      const folder = staticDirectory({ kind: 'GSE', id: study }, 'suppl');
      const read = async (list: Response) => parseFileList(await list.text(), folder);
      return listing(`${folder}${FILE_LIST}`, ctx, { read });
    },

    async ncbiCounts(study, ctx) {
      // By name, since the page of this folder, which holds a thousand studies, can take NCBI over a minute.
      const folder = `rnaseq_counts/${accessionStub(study)}/`;
      const raw = await named(folder, `${study}${RAW_COUNTS}`, ctx);
      if (raw.length === 0) return [];
      const normalized = await Promise.all(
        NORMALIZED_COUNTS.map((suffix) => named(folder, `${study}${suffix}`, ctx)),
      );
      return [...normalized.flat(), ...raw];
    },
  };
}

const UNITS = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 } as const;

/** Apache prints whole bytes below 1 KB and rounds everything above: `230`, `7.9K`, `846K`, `2.2M`. */
function listedSize(text: string): Pick<RemoteFile, 'sizeBytes' | 'sizeIsRounded'> {
  const [, amount, unit] = /^([\d.]+)([KMGT])?$/.exec(text) ?? [];
  if (amount === undefined) return {};
  if (unit === undefined) return { sizeBytes: Number(amount) };
  const sizeBytes = Math.round(Number(amount) * UNITS[unit as keyof typeof UNITS]);
  return { sizeBytes, sizeIsRounded: true };
}

/** Characters Apache writes as entities in a link. */
function decodeEntities(html: string): string {
  return html
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
}

/** What a file's directory says about it. Only `suppl` folders hold what submitters sent. */
function placeIn(folder: string, name: string): Pick<RemoteFile, 'level' | 'origin' | 'gsm'> {
  const gsm = /^samples\/[^/]+\/(GSM\d+)\//.exec(folder)?.[1];
  const submitted = folder.endsWith('/suppl/') && name !== FILE_LIST;
  return {
    level: gsm ? 'sample' : 'study',
    origin: submitted ? 'submitter' : 'ncbi',
    ...(gsm && { gsm }),
  };
}

/** A file from the headers of its answer, which give its exact size. */
function describeFile(response: Response, folder: string, name: string): RemoteFile {
  const sizeBytes = contentLength(response);
  const date = modifiedDate(response);
  return {
    name,
    type: fileType(name),
    ...placeIn(folder, name),
    ...(sizeBytes !== undefined && { sizeBytes }),
    ...(date && { date }),
    url: `${STATIC_URL}${folder}${name}`,
  };
}

function parseDirectory(html: string, folder: string): RemoteFile[] {
  if (!/<title>\s*Index of \//i.test(html)) throw unrecognizedAnswer(STATIC_HOST);
  if (!/<\/pre>/i.test(html)) throw incompleteAnswer(STATIC_HOST);

  // Links that hold a slash lead to other directories, and those with a question mark sort the page.
  const row =
    /<a href="(?<href>[^"/?]+)">[^<]*<\/a>\s+(?<date>\d{4}-\d{2}-\d{2}) \d{2}:\d{2}\s+(?<size>[\d.]+[KMGT]?|-)/g;
  const rows = [...html.matchAll(row)];
  const links = html.match(/<a href="[^"/?]+">/g) ?? [];
  // A row in an unknown shape would otherwise read as a file that is not there.
  if (rows.length !== links.length) throw unrecognizedAnswer(STATIC_HOST);
  return rows.map(({ groups = {} }) => {
    const { href = '', date = '', size = '' } = groups;
    const link = decodeEntities(href);
    const name = decodeURIComponent(link);
    return {
      name,
      type: fileType(name),
      ...placeIn(folder, name),
      ...listedSize(size),
      date,
      url: `${STATIC_URL}${folder}${link}`,
    };
  });
}

/** Rows are `Archive|File`, name, time, exact size, type, for the study's raw archive and its members. */
function parseFileList(text: string, folder: string): RemoteFile[] {
  const [header, ...lines] = text.split(/\r?\n/);
  if (!header?.startsWith('#Archive/File\t')) throw unrecognizedAnswer(STATIC_HOST);

  let archive: string | undefined;
  return lines.filter(Boolean).map((line): RemoteFile => {
    const [kind, name, time = '', size = ''] = line.split('\t');
    if (!name) throw unrecognizedAnswer(STATIC_HOST);
    const date = isoDate(time);
    const facts = {
      name,
      type: fileType(name),
      origin: 'submitter' as const,
      ...(/^\d+$/.test(size) && { sizeBytes: Number(size) }),
      ...(date && { date }),
    };
    const encoded = encodeURIComponent(name);
    if (kind === 'Archive') {
      archive = name;
      return { ...facts, level: 'study', url: `${STATIC_URL}${folder}${encoded}` };
    }
    const gsm = /^GSM\d+(?=\D|$)/.exec(name)?.[0];
    if (!gsm) return { ...facts, level: 'study', ...(archive && { inArchive: archive }) };
    const sampleFolder = staticDirectory({ kind: 'GSM', id: gsm }, 'suppl');
    return { ...facts, level: 'sample', gsm, url: `${STATIC_URL}${sampleFolder}${encoded}` };
  });
}
