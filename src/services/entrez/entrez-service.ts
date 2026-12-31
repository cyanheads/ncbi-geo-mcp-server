/**
 * @fileoverview GEO's search index through E-utilities: searches, record summaries, the studies of a paper, platforms by name, and the SRA runs of samples.
 * @module services/entrez/entrez-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { parseAccession } from '@/services/ncbi/accession.js';
import { optionalPart } from '@/services/ncbi/call-budget.js';
import { isoDate } from '@/services/ncbi/dates.js';
import { removeEmails } from '@/services/ncbi/email-addresses.js';
import { ExpiringCache } from '@/services/ncbi/expiring-cache.js';
import { EUTILS_HOST } from '@/services/ncbi/hosts.js';
import { MENTION_QUEUE_WAIT_MS } from '@/services/ncbi/limits.js';
import { looseText, plainText } from '@/services/ncbi/plain-text.js';
import type { EntrezSummary } from '@/services/ncbi/types.js';
import { unrecognizedAnswer } from '@/services/ncbi/upstream-errors.js';
import { type EntrezService, getServices, type TermCount } from '@/services/services.js';
import { quoted } from './field-tags.js';
import { readPmcArticle } from './pmc-article.js';
import { articlesNaming } from './pmc-search.js';
import { type Publication, readPublication } from './publication.js';
import { buildPlatformQuery, isStudyUid, readMisses, studyOfUid, taxon } from './query-builder.js';
import { createRunReader } from './sra-runs.js';

/** Records in one `esummary` request. */
const SUMMARY_BATCH = 500;

/** Platforms whose titles are compared with a name. When more match, those with the most samples are. */
const MAX_PLATFORMS_READ = 500;

/** Platforms an `ambiguous_platform` message lists. */
const MAX_CANDIDATES = 20;

const SearchSchema = z.object({
  esearchresult: z.object({
    count: z.string().regex(/^\d+$/),
    idlist: z.array(z.string()),
    querytranslation: z.string().default(''),
    translationstack: z
      .array(z.union([z.string(), z.object({ term: z.string(), count: z.string() })]))
      .default([]),
    errorlist: z.object({ phrasesnotfound: z.array(z.string()).default([]) }).optional(),
    warninglist: z
      .object({
        quotedphrasesnotfound: z.array(z.string()).default([]),
        outputmessages: z.array(z.string()).default([]),
      })
      .optional(),
  }),
});

const SummariesSchema = z.object({ result: z.record(z.string(), z.unknown()) });

/** A record E-utilities has no summary of, inside a `200`: unassigned, private, or deleted. */
const NoSummarySchema = z.object({ error: z.literal('cannot get document summary') });

const text = z.string().optional();
const SummarySchema = z.object({
  error: z.undefined().optional(),
  accession: z.string(),
  title: z.string(),
  summary: text,
  taxon: text,
  gdstype: text,
  ptechtype: text,
  gpl: text,
  gse: text,
  gds: text,
  pdat: text,
  suppfile: text,
  /** An empty string on a sample. */
  n_samples: z.union([z.number(), z.string()]).optional(),
  pubmedids: z.array(z.string()).optional(),
  bioproject: text,
  geo2r: text,
  extrelations: z
    .array(z.object({ relationtype: z.string(), targetobject: z.string() }))
    .optional(),
});

/** A paper's summary in PubMed. A PMID without one has an `error` in its place. */
const PaperSchema = z.object({
  uid: z.string(),
  error: z.undefined().optional(),
  articleids: z.array(z.object({ idtype: z.string(), value: z.string() })),
});

const LinksSchema = z.object({
  linksets: z
    .array(
      z.object({
        ERROR: z.undefined().optional(),
        linksetdbs: z.array(z.object({ links: z.array(z.string()) })).optional(),
      }),
    )
    .min(1),
});

/** Builds the search service. It keeps the summaries it has read: the tools for one study ask for the same few. */
export function createEntrezService(): EntrezService {
  const kept = new ExpiringCache<EntrezSummary>({ maxAgeMs: 15 * 60 * 1000, maxEntries: 10_000 });

  const service: EntrezService = {
    articlesNaming,

    async namedStudies({ pmid, pmcid }, gaps, ctx) {
      const id =
        pmcid ??
        (await optionalPart('PubMed Central ID', gaps, ctx, async (part) => {
          const params = { db: 'pubmed', id: pmid };
          const { result } = await getServices().http.eutils(
            'esummary',
            params,
            SummariesSchema,
            part,
            MENTION_QUEUE_WAIT_MS,
          );
          const { data } = PaperSchema.safeParse(result[pmid]);
          if (
            data?.uid !== pmid ||
            !data.articleids.some(({ idtype, value }) => idtype === 'pubmed' && value === pmid)
          ) {
            throw unrecognizedAnswer(EUTILS_HOST);
          }
          const pmc = data.articleids.find(({ idtype }) => idtype === 'pmc');
          if (pmc && !/^PMC[1-9]\d*$/.test(pmc.value)) throw unrecognizedAnswer(EUTILS_HOST);
          return pmc?.value;
        }));
      if (!id) return {};
      const namedStudies = await optionalPart('PubMed Central full text', gaps, ctx, async (part) =>
        readPmcArticle(await getServices().http.pmcArticle(id, part), id, pmid, part),
      );
      return { pmcid: id, ...(namedStudies && { namedStudies }) };
    },
    /** At most 10,000 UIDs a call, newest release first. */
    async search(term, { offset, limit }, ctx) {
      const params = { db: 'gds', term, retstart: String(offset), retmax: String(limit) };
      const { esearchresult } = await getServices().http.eutils(
        'esearch',
        params,
        SearchSchema,
        ctx,
      );
      const { count, idlist, querytranslation, translationstack } = esearchresult;
      const { errorlist, warninglist } = esearchresult;
      if (warninglist?.outputmessages.includes('Invalid range operand')) {
        throw validationError(
          'Entrez could not read a range in query, so nothing was searched. Write the lower value first: 2020/01/01:2020/12/31[PDAT].',
          { reason: 'empty_range' },
        );
      }
      const total = Number(count);
      if (idlist.length === 0 && Math.min(limit, total - offset) > 0) {
        throw unrecognizedAnswer(EUTILS_HOST);
      }
      return {
        total,
        uids: idlist,
        read: querytranslation,
        termCounts: readTermCounts(translationstack),
        notFound: [
          ...(errorlist?.phrasesnotfound ?? []),
          ...(warninglist?.quotedphrasesnotfound ?? []),
        ],
      };
    },

    async summaries(uids, ctx) {
      const found = heldSummaries(uids, kept);
      const unread = [...new Set(uids)].filter((uid) => !found.has(uid));
      const batches = Array.from({ length: Math.ceil(unread.length / SUMMARY_BATCH) }, (_, index) =>
        unread.slice(index * SUMMARY_BATCH, (index + 1) * SUMMARY_BATCH),
      );
      const read = await Promise.all(batches.map((batch) => readSummaries(batch, ctx)));
      for (const summary of read.flat()) {
        kept.set(summary.uid, summary);
        found.set(summary.uid, summary);
      }
      // In the order asked for, which is the order of the search.
      return heldSummaries(uids, found);
    },

    runs: createRunReader(),

    async studiesForPaper(publication, ctx) {
      const paper = readPublication(publication);
      const pmids = await pmidsOf(paper, ctx);
      const [pmid] = pmids;
      return {
        ...paper,
        ...(pmid && { pmid }),
        accessions: pmid ? await studiesOfPmids(pmids, ctx) : [],
      };
    },

    /** Fails with `unknown_platform` or `ambiguous_platform`. An accession is not looked up. */
    async platform(nameOrAccession, organism, ctx) {
      const accession = parseAccession(nameOrAccession);
      if (accession?.kind === 'GPL') return accession.id;

      const query = buildPlatformQuery(nameOrAccession, organism);
      const all = { offset: 0, limit: MAX_PLATFORMS_READ };
      const answer = await service.search(query.term, all, ctx);
      if (answer.total === 0) {
        const { phrases } = readMisses(query, answer);
        const cause =
          organism && phrases.includes(taxon(organism))
            ? `Entrez knows no organism "${organism}", so platform "${nameOrAccession}" was not found.`
            : `No GEO platform${organism ? ` for ${organism}` : ''} has every word of "${nameOrAccession}" in its title.`;
        throw validationError(cause, { reason: 'unknown_platform' });
      }

      let { uids } = answer;
      const readAll = uids.length === answer.total;
      for (const minSamples of readAll ? [] : [10_000, 1_000, 100, 10, 0]) {
        const { term } = buildPlatformQuery(nameOrAccession, organism, minSamples);
        const larger = await service.search(term, all, ctx);
        ({ uids } = larger);
        if (larger.total >= MAX_CANDIDATES) break;
      }
      const platforms = [...(await service.summaries(uids, ctx)).values()].sort(
        (a, b) => (b.sampleCount ?? 0) - (a.sampleCount ?? 0),
      );
      const [only] = platforms;
      if (only && answer.total === 1) return only.accession;

      const named = platforms.filter((platform) => isNamed(platform, nameOrAccession));
      const match = choosePlatform(named, nameOrAccession, readAll);
      if (match) return match.accession;
      const isAllNamed = readAll && named.length > 0;
      throw ambiguousPlatform(
        nameOrAccession,
        isAllNamed ? named : platforms,
        isAllNamed ? named.length : answer.total,
      );
    },
  };
  return service;
}

/**
 * The counts of each filter from Entrez's stack, where an operator follows the two parts it joins. The terms of an
 * `OR` are alternatives of one filter, `cornea` and the MeSH term Entrez adds to it. What `NOT` takes away is no
 * filter to meet, and Entrez counts both ends of a range as 0.
 */
function readTermCounts(stack: (string | { term: string; count: string })[]): TermCount[][] {
  const parts: TermCount[][][] = [];
  const operators = new Map<string, (left: TermCount[][], right: TermCount[][]) => TermCount[][]>([
    ['AND', (left, right) => [...left, ...right]],
    ['OR', (left, right) => [[...left, ...right].flat()]],
    ['NOT', (left) => left],
    ['RANGE', () => []],
  ]);
  for (const entry of stack) {
    if (typeof entry !== 'string') {
      parts.push([[{ term: entry.term, count: Number(entry.count) }]]);
      continue;
    }
    const join = operators.get(entry);
    if (!join) continue;
    const right = parts.pop() ?? [];
    parts.push(join(parts.pop() ?? [], right));
  }
  return parts.flat().filter((filter) => filter.length > 0);
}

/** The summaries `held` has of `uids`, in their order. */
function heldSummaries(
  uids: readonly string[],
  held: { get(uid: string): EntrezSummary | undefined },
): Map<string, EntrezSummary> {
  return new Map(
    uids.flatMap((uid) => {
      const summary = held.get(uid);
      return summary ? [[uid, summary] as const] : [];
    }),
  );
}

async function readSummaries(uids: string[], ctx: Context): Promise<EntrezSummary[]> {
  const params = { db: 'gds', id: uids.join(',') };
  const { result } = await getServices().http.eutils('esummary', params, SummariesSchema, ctx);
  return uids.flatMap((uid) => {
    const record = result[uid];
    if (NoSummarySchema.safeParse(record).success) return [];
    const parsed = SummarySchema.safeParse(record);
    if (!parsed.success) throw unrecognizedAnswer(EUTILS_HOST, parsed.error);
    return [toSummary(uid, parsed.data)];
  });
}

function toSummary(uid: string, record: z.infer<typeof SummarySchema>): EntrezSummary {
  const list = (value: string | undefined, separator = ';') =>
    (value ?? '')
      .split(separator)
      .map((member) => member.trim())
      .filter(Boolean);
  const accessions = (prefix: string, numbers: string | undefined) =>
    list(numbers).map((number) => `${prefix}${number}`);

  const { bioproject, n_samples: samples, ptechtype, summary } = record;
  const date = isoDate(record.pdat ?? '');
  // The same relation names an SRP on a study.
  const srx = record.extrelations?.find(({ targetobject }) => /^[SED]RX\d+$/.test(targetobject));
  const hasCount = samples !== undefined && /^\d+$/.test(String(samples));
  return {
    uid,
    accession: record.accession,
    title: record.title,
    ...(summary && { summary: removeEmails(summary) }),
    organisms: list(record.taxon),
    studyTypes: list(record.gdstype),
    platforms: accessions('GPL', record.gpl),
    studies: accessions('GSE', record.gse),
    curatedDataSets: accessions('GDS', record.gds),
    ...(date && { date }),
    fileTypes: list(record.suppfile, ','),
    ...(hasCount && { sampleCount: Number(samples) }),
    pmids: record.pubmedids ?? [],
    ...(bioproject && { bioproject }),
    geo2r: record.geo2r === 'yes',
    ...(srx && { srx: srx.targetobject }),
    ...(ptechtype && { technology: ptechtype }),
  };
}

/** The PMIDs of a paper. None when PubMed has no record of its DOI or PMCID. */
async function pmidsOf(paper: Publication, ctx: Context): Promise<string[]> {
  if ('pmid' in paper) return [paper.pmid];
  if ('pmcid' in paper) return pmidsOfPmcid(paper.pmcid, ctx);
  return (await searchPubMed(`${quoted(paper.doi)}[doi]`, ctx)).pmids;
}

async function searchPubMed(
  term: string,
  ctx: Context,
): Promise<{ pmids: string[]; isWhole: boolean }> {
  const params = { db: 'pubmed', term, retmax: String(SUMMARY_BATCH) };
  const { esearchresult } = await getServices().http.eutils('esearch', params, SearchSchema, ctx);
  const { count, idlist } = esearchresult;
  if (idlist.length === 0 && Number(count) > 0) throw unrecognizedAnswer(EUTILS_HOST);
  return { pmids: idlist, isWhole: idlist.length === Number(count) };
}

/**
 * The papers whose own record has the PMCID. Fails when none of those read has it and some went unread, since then
 * nothing says that PubMed lacks the paper.
 */
async function pmidsOfPmcid(pmcid: string, ctx: Context): Promise<string[]> {
  // The article identifiers alone. Entrez reads `[pmcid]` as every field, and 99 records hold PMC1 in one.
  const { pmids, isWhole } = await searchPubMed(`${quoted(pmcid)}[aid]`, ctx);
  if (pmids.length === 0) return [];
  const params = { db: 'pubmed', id: pmids.join(',') };
  const { result } = await getServices().http.eutils('esummary', params, SummariesSchema, ctx);
  let isAllRead = isWhole;
  const holders = pmids.filter((pmid) => {
    const { data } = PaperSchema.safeParse(result[pmid]);
    if (data?.uid !== pmid) {
      isAllRead = false;
      return false;
    }
    return data.articleids.some(({ idtype, value }) => idtype === 'pmc' && value === pmcid);
  });
  if (holders.length === 0 && !isAllRead) throw unrecognizedAnswer(EUTILS_HOST);
  return holders;
}

async function studiesOfPmids(pmids: string[], ctx: Context): Promise<string[]> {
  const params = { dbfrom: 'pubmed', db: 'gds', id: pmids.join(',') };
  const { linksets } = await getServices().http.eutils('elink', params, LinksSchema, ctx);
  const uids = linksets.flatMap(({ linksetdbs = [] }) => linksetdbs.flatMap(({ links }) => links));
  return [...new Set(uids.filter(isStudyUid).map(studyOfUid))];
}

/**
 * Whether a platform's title is `name`, with or without what comes around a maker's own name: a code in brackets
 * before it, and the platform's organisms in parentheses after it. Other parentheses tell versions apart.
 */
function isNamed({ title, organisms }: EntrezSummary, name: string): boolean {
  const wanted = looseText(name);
  const plain = plainText(title);
  const inParentheses = /\((.*)\)$/.exec(plain)?.[1] ?? '';
  const isOrganism = organisms.some((organism) => inParentheses.includes(plainText(organism)));
  const forms = [plain, ...(isOrganism ? [plain.replace(/ *\(.*\)$/, '')] : [])];
  return forms.some((form) =>
    [form, form.replace(/^\[[^\]]*\] */, '')].some((variant) => looseText(variant) === wanted),
  );
}

/**
 * The one platform a name means among those titled so. GEO has a platform for each mix of organisms a sequencer was
 * used on, and some again in another letter case or under the same title without samples. So a whole title comes
 * first, then a platform with one organism, then the same letter case, then one that has samples. When titles went
 * unread, only a whole title decides.
 */
function choosePlatform(
  named: EntrezSummary[],
  name: string,
  readAll: boolean,
): EntrezSummary | undefined {
  const wanted = plainText(name);
  const whole = named.filter(({ title }) => title.trim() === wanted);
  if (whole.length === 1) return whole[0];
  if (!readAll) return;

  let candidates = named;
  const preferences: ((platform: EntrezSummary) => boolean)[] = [
    ({ title }) => plainText(title).toLowerCase() === wanted.toLowerCase(),
    ({ organisms }) => organisms.length === 1,
    ({ title }) => title.includes(wanted),
    ({ sampleCount = 0 }) => sampleCount > 0,
  ];
  for (const isPreferred of preferences) {
    const preferred = candidates.filter(isPreferred);
    if (preferred.length > 0) candidates = preferred;
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

function ambiguousPlatform(name: string, platforms: EntrezSummary[], total: number): Error {
  const candidates = platforms
    .slice(0, MAX_CANDIDATES)
    .map(({ accession, title, sampleCount }) => ({
      accession,
      title,
      ...(sampleCount !== undefined && { sampleCount }),
    }));
  const lines = candidates.map(({ accession, title, sampleCount }) => {
    const samples = sampleCount === undefined ? '' : `, ${sampleCount} samples`;
    return `${accession} ${title}${samples}`;
  });
  const shown = total > candidates.length ? `The ${candidates.length} with the most samples: ` : '';
  return validationError(`"${name}" matches ${total} GEO platforms. ${shown}${lines.join('; ')}.`, {
    reason: 'ambiguous_platform',
    total,
    candidates,
  });
}
