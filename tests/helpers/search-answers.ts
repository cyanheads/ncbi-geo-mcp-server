/**
 * @fileoverview What the tests of the two search tools share: the searches the server sent, and answers of `esearch` that differ by what was searched for.
 *
 * ```ts
 * ncbi.eutils('esearch', {}, answerBy({ gse: found(['200000900']), gsm: found(['300000901']) }));
 * ncbi.eutils('esummary', {}, summaries([...realRecords(), summary('GSE900')]));
 * expect(searchesSent(ncbi)).toEqual([expect.objectContaining({ term: 'gse[ETYP] AND (lupus)' })]);
 * ```
 * @module tests/helpers/search-answers
 */

import type { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, vi } from 'vitest';
import { START } from './fake-clock.js';
import { fixtureJson } from './fixtures.js';
import { type FoundOptions, found } from './geo-answers.js';
import type { NcbiRouter, Reply } from './ncbi-router.js';
import { expectFailure, type ToolFailure } from './tool-calls.js';

type Answer = ReturnType<typeof found>;

/**
 * Starts every test a day after the one before it. What a sample search keeps, its scans and its lists of studies,
 * belongs to the process and not to a service, so a test could be answered from another's. Call it after
 * `useFakeClock()`.
 */
export function useFreshSearches(): void {
  let day = 0;
  beforeEach(() => {
    vi.setSystemTime(START.getTime() + day++ * 24 * 60 * 60 * 1000);
  });
}

/** The real records of both `esummary` fixtures: six studies, two of one paper and two that share two samples, and more. */
export function realRecords(): { uid: string }[] {
  return ['eutils/esummary-gds.json', 'eutils/esummary-gds-search.json'].flatMap((path) => {
    const { result } = fixtureJson(path) as { result: Record<string, unknown> };
    const { uids, ...records } = result;
    return Object.values(records) as { uid: string }[];
  });
}

/** A search as it was sent: its query and its page. */
export interface SentSearch {
  limit: number;
  offset: number;
  term: string;
}

/** Every search of GEO so far, in order. Those of PubMed, for a DOI, are left out. */
export function searchesSent(ncbi: NcbiRouter): SentSearch[] {
  return ncbi
    .requests('eutils')
    .filter(({ path, params }) => path === 'esearch.fcgi' && params.db === 'gds')
    .map(({ params: { term = '', retstart, retmax } }) => ({
      term,
      offset: Number(retstart),
      limit: Number(retmax),
    }));
}

/** Answers a search by the kind of record it is for. One without an answer here fails. */
export function answerBy(answers: { gse?: Answer; gsm?: Answer; gpl?: Answer; pubmed?: Answer }) {
  return (params: Record<string, string>) => {
    const kind = params.db === 'pubmed' ? 'pubmed' : params.term?.slice(0, 3);
    const answer = answers[kind as keyof typeof answers];
    if (!answer) throw new Error(`The test has no answer for a ${kind} search.`);
    return answer(params);
  };
}

/** `found()` when Entrez has no record of some unquoted words, which it lists apart from quoted phrases. */
export function foundWithout(
  words: string[],
  uids: readonly string[] = [],
  options?: FoundOptions,
) {
  return (params: Record<string, string>) => {
    const { esearchresult, ...rest } = found(uids, options)(params);
    const errorlist = { phrasesnotfound: words, fieldsnotfound: [] };
    return { ...rest, esearchresult: { ...esearchresult, errorlist } };
  };
}

/** `found()` for a page whose records are far into a long result: `uids` are what this page holds. */
export function foundPage(uids: readonly string[], total: number) {
  return (params: Record<string, string>) => found(uids, { total })({ ...params, retstart: '0' });
}

/** The paper links of the fixture for the PMIDs asked about, or none, as NCBI answers for a paper without a study. */
export function paperLinks({ id = '' }: Record<string, string>) {
  const { header, linksets } = fixtureJson('eutils/elink-pubmed-gds.json') as {
    header: object;
    linksets: { ids: string[] }[];
  };
  const links = id.split(',').map((pmid) => {
    const known = linksets.find(({ ids }) => ids.includes(pmid));
    return known ?? { dbfrom: 'pubmed', ids: [pmid] };
  });
  return { header, linksets: links };
}

/**
 * What `esummary` answers for `db=pubmed` when PubMed has these papers, given as PMID and PMCID, and no others. A
 * paper outside PubMed Central has no PMCID.
 */
export function paperRecords(papers: Record<string, string | undefined>) {
  return ({ id = '' }: Record<string, string>) => {
    const uids = id.split(',');
    const entries = uids.map((uid) => {
      if (!(uid in papers)) return [uid, { uid, error: 'cannot get document summary' }];
      const pmcid = papers[uid];
      const articleids = [
        { idtype: 'pubmed', idtypen: 1, value: uid },
        ...(pmcid
          ? [
              { idtype: 'pmc', idtypen: 8, value: pmcid },
              { idtype: 'pmcid', idtypen: 5, value: `pmc-id: ${pmcid};` },
            ]
          : []),
      ];
      return [uid, { uid, title: `Paper ${uid}`, articleids }];
    });
    return { header: { type: 'esummary' }, result: { uids, ...Object.fromEntries(entries) } };
  };
}

/** A JSON answer that starts and never ends. Like the real `fetch`, it fails once its request is aborted. */
export const halfAnAnswer: Reply = ({ signal }) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(Buffer.from('{"header":')));
        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
      },
    }),
  );

/**
 * `expectFailure()` for a message with brackets or stars in it, such as a field tag. The text of an error is Markdown,
 * so those have a backslash before them there.
 */
export function expectRefusal(
  { failure, text }: { failure?: ToolFailure; text: string },
  code: JsonRpcErrorCode,
  reason: string,
  hint: string,
): void {
  const plain = text.replace(/\\([!-/:-@[-`{-~])/g, '$1');
  expectFailure({ ...(failure && { failure }), text: plain }, code, reason, hint);
}
