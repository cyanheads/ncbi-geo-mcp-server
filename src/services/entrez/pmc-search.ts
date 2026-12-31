/**
 * @fileoverview PubMed Central articles that mention a GEO accession.
 * @module services/entrez/pmc-search
 */

import { z } from '@cyanheads/mcp-ts-core';
import { optionalPart } from '@/services/ncbi/call-budget.js';
import { isoDate } from '@/services/ncbi/dates.js';
import { EUTILS_HOST } from '@/services/ncbi/hosts.js';
import { ARTICLE_QUEUE_WAIT_MS, MENTION_QUEUE_WAIT_MS } from '@/services/ncbi/limits.js';
import { unrecognizedAnswer } from '@/services/ncbi/upstream-errors.js';
import { type EntrezService, getServices } from '@/services/services.js';
import { quoted } from './field-tags.js';

const PAGE_SIZE = 5;
const searchSchema = z.object({
  esearchresult: z.object({
    count: z.string().regex(/^\d+$/),
    idlist: z.array(z.string().regex(/^[1-9]\d*$/)),
  }),
});
const summariesSchema = z.object({ result: z.record(z.string(), z.unknown()) });
const articleSchema = z.object({
  uid: z.string(),
  error: z.undefined().optional(),
  title: z.string().trim().optional(),
  pubdate: z.string().trim().optional(),
  articleids: z.array(z.object({ idtype: z.string(), value: z.string() })).optional(),
});

/** PMC's sort date fills missing months and days with January and 1. Keep only what pubdate says. */
function publicationDate(raw: string): string {
  const [, year, month, day] = /^(\d{4}) ([A-Z][a-z]{2})(?: (\d{1,2}))?$/.exec(raw) ?? [];
  if (!month) return raw;
  const date = isoDate(`${month} ${day ?? '1'} ${year}`);
  return date ? (day ? date : date.slice(0, 7)) : raw;
}

/** Keep the search's own IDs and total even when metadata for one or all of them is missing. */
export const articlesNaming: EntrezService['articlesNaming'] = async (study, gaps, ctx) => {
  const { http } = getServices();
  const search = await optionalPart('PubMed Central mentions', gaps, ctx, async (part) => {
    const params = { db: 'pmc', term: quoted(study), retmax: String(PAGE_SIZE) };
    const { esearchresult } = await http.eutils(
      'esearch',
      params,
      searchSchema,
      part,
      MENTION_QUEUE_WAIT_MS,
    );
    const { count, idlist } = esearchresult;
    const total = Number(count);
    if (idlist.length !== Math.min(total, PAGE_SIZE) || new Set(idlist).size !== idlist.length) {
      throw unrecognizedAnswer(EUTILS_HOST);
    }
    return { total, ids: idlist };
  });
  if (!search) return;
  const { total, ids } = search;
  if (!total) return { total, articles: [] };

  const params = { db: 'pmc', id: ids.join(',') };
  const summaries = await optionalPart('PubMed Central article summaries', gaps, ctx, (part) =>
    http.eutils('esummary', params, summariesSchema, part, ARTICLE_QUEUE_WAIT_MS),
  );
  const articles = ids.map((id) => {
    const pmcid = `PMC${id}`;
    if (!summaries) return { pmcid };
    const { data } = articleSchema.safeParse(summaries.result[id]);
    const wrongId = data?.articleids?.some(
      (item) => item.idtype === 'pmcid' && item.value !== pmcid,
    );
    if (data?.uid !== id || wrongId) {
      gaps.push({
        part: `Summary of ${pmcid}`,
        reason: 'PMC did not return a matching article summary.',
      });
      return { pmcid };
    }
    const pmid = data.articleids?.find(({ idtype }) => idtype === 'pmid')?.value;
    return {
      pmcid,
      ...(pmid && /^[1-9]\d*$/.test(pmid) && { pmid }),
      ...(data.title && { title: data.title }),
      ...(data.pubdate && { date: publicationDate(data.pubdate) }),
    };
  });
  return { total, articles };
};
