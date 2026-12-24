/**
 * @fileoverview GEO accessions: reading them from input, the paths and URLs they give, and the record viewer's page for one it cannot show.
 * @module services/ncbi/accession
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { isoDate } from './dates.js';
import { plainText } from './plain-text.js';
import type { Accession, AccessionKind, AccessionState } from './types.js';

/** An accession in plain characters and capitals, as people type and paste it: `GSE 164073`, `"GSE164073".`, `GSE0001297`. */
const ACCESSION = /^["'([]*(GSE|GSM|GPL|GDS)[ :#_-]*0*([1-9]\d*)["')\].,;:]*$/;

/** The accession an input text is or, when the text is the URL of a GEO viewer page, the one in its `acc`. */
export function parseAccession(text: string): Accession | undefined {
  const viewer = /ncbi\.nlm\.nih\.gov\/\S*[?&]acc=([a-z]+\d+)(?:[&#]|$)/i.exec(text.trim());
  const [, kind, digits] = ACCESSION.exec(plainText(viewer?.[1] ?? text).toUpperCase()) ?? [];
  return kind && digits ? { kind: kind as AccessionKind, id: `${kind}${digits}` } : undefined;
}

/** The accession in `text`, or an `invalid_accession` failure when it is not one of `kinds`. */
export function requireAccession(text: string, ...kinds: AccessionKind[]): Accession {
  const accession = parseAccession(text);
  if (accession && kinds.includes(accession.kind)) return accession;
  throw validationError(`"${text}" is not a ${kinds.join(' or ')} accession.`, {
    reason: 'invalid_accession',
  });
}

/** Where Entrez starts numbering each kind of record. A DataSet has its bare number. */
export const UID_OFFSETS = {
  GDS: 0,
  GPL: 100_000_000,
  GSE: 200_000_000,
  GSM: 300_000_000,
} as const satisfies Record<AccessionKind, number>;

/** The number Entrez gives an accession: `200164073` is GSE164073, and `810` is GDS810. */
export function entrezUid(id: string): string {
  return String(UID_OFFSETS[id.slice(0, 3) as AccessionKind] + Number(id.slice(3)));
}

/** The directory GEO files an accession under: `GSE164nnn` for `GSE164073`, `GSEnnn` for `GSE1`. */
export function accessionStub(id: string): string {
  return `${id.slice(0, 3)}${id.slice(3, -3)}nnn`;
}

const STATIC_DIRECTORIES = {
  GSE: 'series',
  GSM: 'samples',
  GPL: 'platforms',
  GDS: 'datasets',
} as const satisfies Record<AccessionKind, string>;

/** An accession's directory under GEO's static root, ending in a slash: `series/GSE164nnn/GSE164073/suppl/`. */
export function staticDirectory(
  { kind, id }: Accession,
  folder: 'suppl' | 'matrix' | 'annot' | 'soft',
): string {
  return `${STATIC_DIRECTORIES[kind]}/${accessionStub(id)}/${id}/${folder}/`;
}

/** The accession's page on GEO, for a result's `url`. */
export function accessionUrl(id: string): string {
  return `https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=${id}`;
}

/**
 * What the record viewer's HTML page says about an accession it cannot show. `undefined` for any page but the
 * three known ones, which a caller reports as `upstream_unavailable` and never as a miss.
 */
export function readUnavailablePage(
  html: string,
): Exclude<AccessionState, { state: 'found' }> | undefined {
  const sentence = /<font color="red">([^<]*)/i.exec(html)?.[1]?.trim().replaceAll('&quot;', '"');
  if (!sentence) return;
  if (/^Could not find a public or private accession\b/i.test(sentence)) {
    return { state: 'not_found', message: sentence };
  }
  // The date holds no period, so the first one ends the sentence.
  const message = /^[^.]*\.?/.exec(sentence)?.[0] ?? sentence;
  const date = isoDate(message);
  if (/\bis currently private\b/i.test(message)) {
    return { state: 'private', message, ...(date && { releaseDate: date }) };
  }
  if (/\bwas deleted by the GEO staff\b/i.test(message)) {
    return { state: 'deleted', message, ...(date && { deletedOn: date }) };
  }
  return;
}
