/**
 * @fileoverview The paper an input text names: a PMID, a PMCID, or a DOI, bare or in a URL.
 * @module services/entrez/publication
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { plainText } from '@/services/ncbi/plain-text.js';

/** One paper by one of its identifiers. A PMCID is in capitals, without the version PubMed Central adds: `PMC1929138`. */
export type Publication = { pmid: string } | { pmcid: string } | { doi: string };

/**
 * Bare digits are a PMID. Both URL forms end at the ID, or go on with a path, a query, or a fragment. Brackets,
 * quotes, and punctuation can stand around all but a DOI, which can hold them itself, and a short number: `[12]` is a
 * place in a list of references, and `(2021)` a year.
 */
const PMID_FORMS = [
  /^["']*0*([1-9]\d{0,8})["'.,;:]*$/,
  /^["'(<[]*(?:pmid:? ?0*(?=[1-9])|0*(?=[1-9]\d{4}))(\d{1,9})["')>\].,;:]*$/i,
  /^["'(<[]*(?:https?:\/\/)?(?:www\.)?(?:pubmed\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov\/pubmed|(?:pmc\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov\/pmc)\/articles\/pmid|europepmc\.org\/(?:article|abstract)\/med)\/0*([1-9]\d{0,8})(?:[/?#]|["')>\].,;:]*$)/i,
];

const PMCID_FORMS = [
  /^["'(<[]*(?:pmc(?:[ -]?id)?[ :#_-]*)+0*([1-9]\d{0,8})(?:\.\d+)?["')>\].,;:]*$/i,
  /^["'(<[]*(?:https?:\/\/)?(?:www\.)?(?:pmc\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov|europepmc\.org)\/(?:[\w.-]+\/)*?pmc\/?0*([1-9]\d{0,8})(?:\.\d+)?(?:[/?#]|["')>\].,;:]*$)/i,
];

/** The first of `forms` that `text` has, as the digits it holds. */
function digitsIn(text: string, forms: readonly RegExp[]): string | undefined {
  return forms.map((form) => form.exec(text)?.[1]).find((digits) => digits !== undefined);
}

/** Fails with `invalid_publication`. */
export function readPublication(publication: string): Publication {
  const typed = plainText(publication);
  const pmid = digitsIn(typed, PMID_FORMS);
  if (pmid) return { pmid };
  const pmcDigits = digitsIn(typed, PMCID_FORMS);
  if (pmcDigits) return { pmcid: `PMC${pmcDigits}` };

  const [, url, rest] =
    /^(?:doi:? ?)?((?:https?:\/\/)?(?:dx\.)?doi\.org\/)?(10\.\d{4,9}(?:\/|%2F)\S+)$/i.exec(typed) ??
    [];
  // Matched only where a run of these starts, so that the text is scanned once.
  const doi = (url ? decodedPath(rest) : rest)?.replace(/(?<![.,;])[.,;]+$/, '');
  if (doi?.includes('/')) return { doi };
  throw validationError(
    `"${publication}" is not the PMID, PMCID, or DOI of one paper, alone or in a PubMed, PubMed Central, Europe PMC, or doi.org URL.`,
    { reason: 'invalid_publication' },
  );
}

/** The end of a URL without its query and fragment, percent-decoded. `undefined` when the encoding is broken. */
function decodedPath(path = ''): string | undefined {
  try {
    return decodeURIComponent(path.replace(/[?#].*$/, ''));
  } catch {
    return;
  }
}
