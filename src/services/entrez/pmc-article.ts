/**
 * @fileoverview Read the article's own identifiers, visible text and GEO links from one PMC JATS record.
 * @module services/entrez/pmc-article
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { parser } from 'sax';
import { checkBudget } from '@/services/ncbi/call-budget.js';
import { EUTILS_HOST } from '@/services/ncbi/hosts.js';
import { unrecognizedAnswer } from '@/services/ncbi/upstream-errors.js';

/** Inline markup can divide an accession, while two paragraphs or cells cannot form one. */
const INLINE = new Set([
  'bold',
  'italic',
  'underline',
  'monospace',
  'overline',
  'sc',
  'strike',
  'roman',
  'sans-serif',
  'styled-content',
  'named-content',
  'ext-link',
  'uri',
  'inline-formula',
]);

/** GEO links can carry the accession behind a label such as “data”. Never search arbitrary URLs for IDs. */
function linkedStudy(href: string, type: string | undefined): string | undefined {
  if (type === 'pmc:entrez-geo' && /^GSE[1-9]\d*$/i.test(href)) return href;
  const compact = /^ncbi-geo:(GSE[1-9]\d*)$/i.exec(href);
  if (compact) return compact[1];
  const target = /^(?:www\.)?ncbi\.nlm\.nih\.gov\//i.test(href) ? `https://${href}` : href;
  const url = URL.parse(target, 'https://www.ncbi.nlm.nih.gov/');
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return;
  if (url.hostname === 'identifiers.org') return /^\/geo:(GSE[1-9]\d*)$/i.exec(url.pathname)?.[1];
  if (url.hostname !== 'www.ncbi.nlm.nih.gov' && url.hostname !== 'ncbi.nlm.nih.gov') return;
  const key = /^\/(?:projects\/)?geo\/query\/acc\.cgi$/.test(url.pathname)
    ? 'acc'
    : /^\/gds\/?$/.test(url.pathname)
      ? 'term'
      : undefined;
  if (!key) return;
  const id = url.searchParams.get(key);
  return id && /^GSE[1-9]\d*$/i.test(id) ? id : undefined;
}

/** An unavailable article has no list. Malformed, incomplete and mismatched responses are failures. */
export function readPmcArticle(
  xml: string,
  pmcid: string,
  pmid: string,
  ctx: Context,
): string[] | undefined {
  const reader = parser(true, { strictEntities: true, maxTagDepth: 256 });
  const text: string[] = [];
  const path: string[] = [];
  const ids = new Map<string, string>();
  let articleCount = 0;
  let idType: string | undefined;
  let idText = '';
  let bodyText = false;
  let unavailable = false;
  const fail = () => {
    throw unrecognizedAnswer(EUTILS_HOST);
  };
  reader.onerror = fail;
  reader.onopentag = ({ name, attributes }) => {
    path.push(name);
    if (path.length === 1 && name !== 'pmc-articleset') fail();
    if (path.length === 2) {
      if (name === 'article') articleCount++;
      else if (name === 'error' && attributes.id === pmcid.slice(3)) unavailable = true;
      else fail();
    }
    if (name === 'ext-link' && attributes['xlink:href']) {
      const study = linkedStudy(attributes['xlink:href'], attributes['ext-link-type']);
      if (study) {
        if (path[2] === 'body') bodyText = true;
        text.push(` ${study} `);
      }
    }
    if (
      path.length === 5 &&
      path[2] === 'front' &&
      path[3] === 'article-meta' &&
      name === 'article-id'
    ) {
      const type = attributes['pub-id-type'];
      idType = type === 'pmcid' || type === 'pmid' ? type : undefined;
      idText = '';
    }
    if (!INLINE.has(name)) text.push(' ');
  };
  reader.ontext = reader.oncdata = (value) => {
    if (idType) idText += value;
    if (path[2] === 'body' && value.trim()) bodyText = true;
    text.push(value);
  };
  reader.onclosetag = (name) => {
    if (idType && name === 'article-id' && path.length === 5) {
      if (ids.has(idType) && ids.get(idType) !== idText.trim()) fail();
      ids.set(idType, idText.trim());
      idType = undefined;
    }
    if (!INLINE.has(name)) text.push(' ');
    path.pop();
  };
  for (let at = 0; at < xml.length; at += 65536) {
    checkBudget(ctx);
    reader.write(xml.slice(at, at + 65536));
  }
  reader.close();
  if (
    unavailable &&
    articleCount === 0 &&
    text.join('').trim() === `The following PMCID is not available: ${pmcid.slice(3)}`
  )
    return;
  if (articleCount !== 1 || unavailable || ids.get('pmcid') !== pmcid || ids.get('pmid') !== pmid)
    fail();
  if (!bodyText) return;
  const mentions = text.join('').matchAll(/(?<![\p{L}\p{N}])GSE[1-9]\d*(?![\p{L}\p{N}])/giu);
  return [...new Set(Array.from(mentions, ([id]) => id.toUpperCase()))];
}
