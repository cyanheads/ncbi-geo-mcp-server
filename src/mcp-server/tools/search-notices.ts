/**
 * @fileoverview What a search tool says about its search: how a filter was read, what Entrez did not find, and what to change when nothing matched.
 * @module mcp-server/tools/search-notices
 */

import {
  type EntrezQuery,
  type Misses,
  type SampleFilters,
  type StudyScope,
  taxon,
} from '@/services/entrez/query-builder.js';
import { plainText } from '@/services/ncbi/plain-text.js';
import type { EntrezSummary } from '@/services/ncbi/types.js';
import type { Notices } from './notices.js';

/** Members of one filter that a notice spells out. */
const NAMED_ALTERNATIVES = 5;

/** An attribute value meant for more than itself: `>60`, `>= 60`, `6*`. */
const RANGE_OR_WILDCARD = /[<>≤≥]=? ?\d|^\*|\*$/;

/** A search and its outcome, as far as the notices need them. */
export interface SearchOutcome {
  filters: Pick<
    SampleFilters,
    'attributes' | 'organism' | 'query' | 'releasedFrom' | 'releasedTo' | 'studies'
  > & {
    author?: string | undefined;
    institute?: string | undefined;
    maxSamples?: number | undefined;
    minSamples?: number | undefined;
  };
  /** What was searched for. */
  kind: 'study' | 'sample';
  misses: Misses;
  /** The studies of the paper that `publication` named. */
  paperStudies?: readonly string[] | undefined;
  query: EntrezQuery;
  /** The `study_type` of a sample search that stayed within the studies of a type. */
  scopeType?: string | undefined;
  total: number;
}

/** Adds everything there is to say about how a search was read and what it did not find. */
export function addSearchNotices(notices: Notices, outcome: SearchOutcome): void {
  const { filters, misses, query, total } = outcome;
  if (query.signsIgnored.length > 0) {
    notices.add(
      `Entrez ignores +, -, <, >, and * in attribute values, so ${query.signsIgnored.join(', ')} also matches records that differ only in those signs. Check the attributes with ncbigeo_get_samples.`,
    );
  }
  const values = filters.attributes?.flatMap((entry) => entry.values) ?? [];
  if (values.some((value) => RANGE_OR_WILDCARD.test(plainText(value)))) {
    notices.add(
      'Attribute values have no ranges or wildcards: list each value, such as 61, 62, and 63.',
    );
  }
  // A study is indexed with the attributes of all its samples together.
  if (outcome.kind === 'study' && total > 0 && (filters.attributes?.length ?? 0) > 1) {
    notices.add(
      'Each attributes entry can hold for a different sample of a study. ncbigeo_search_samples finds samples that have them all.',
    );
  }
  if (query.authorReadings.length > 0) {
    notices.add(
      `"${filters.author}" was searched as ${query.authorReadings.join(', ')}, so some studies can be another person's. Pass the family name and initials, such as Smith JA, to search for one.`,
    );
  }
  for (const labels of misses.attributes) notices.add(missingAttribute(labels, filters));
  if (misses.phrases.length > 0) addMissingPhrases(notices, outcome);

  if (total > 0) return;
  const isExplained = misses.attributes.length + misses.phrases.length > 0;
  if (outcome.paperStudies) {
    const list = outcome.paperStudies.join(', ');
    notices.add(
      `GEO links this paper to ${list}, which the other filters rule out. Leave them out, or open the accession with ncbigeo_get_study.`,
    );
  } else if (!isExplained) {
    notices.add(noCommonRecord(outcome));
  }
  if (outcome.kind === 'study' || misses.phrases.length > 0) return;
  if (filters.attributes?.some(({ values }) => values.length > 0)) {
    notices.add('Try the value in source or query, since submitters often write it there.');
  }
  if (filters.query !== undefined) {
    notices.add(
      "query reads the sample's own record, not its study's. For the topic of a study, find it with ncbigeo_search_studies and pass its accession in studies.",
    );
  }
}

/** An `attributes` entry that no record has: with values, or a name alone. */
function missingAttribute(labels: string[], { attributes = [] }: SearchOutcome['filters']): string {
  const wanted = labels.join(' or ');
  const isNameAlone = attributes.some(
    ({ names, values }) => values.length === 0 && labels.every((label) => names.includes(label)),
  );
  return isNameAlone
    ? `No GEO record has an attribute named ${wanted}. Attribute wording varies by submitter: list other names, or put the word in query.`
    : `No GEO record has ${wanted}. Attribute wording varies by submitter: move the value into query.`;
}

function addMissingPhrases(
  notices: Notices,
  { filters, misses: { phrases }, query, total }: SearchOutcome,
): void {
  notices.add(`Entrez found nothing for ${phrases.join(' or ')}.`);
  const studies = phrases.filter((phrase) => filters.studies?.includes(phrase));
  if (studies.length > 0) {
    notices.add(
      'ncbigeo_get_study says whether a study is private, deleted, or not in GEO at all.',
    );
  }
  if (total > 0) return;

  const { institute, author } = filters;
  const organism = filters.organism && taxon(filters.organism);
  const isMissing = (typed: string | undefined) => typed !== undefined && phrases.includes(typed);
  if (isMissing(organism)) {
    notices.add('Pass organism as a scientific name, such as Mus musculus.');
  }
  if (isMissing(institute)) {
    notices.add('institute matches a whole name as submitters write it: put part of it in query.');
  }
  const explained = [
    ...studies,
    ...(isMissing(organism) ? [organism] : []),
    ...(isMissing(institute) ? [institute] : []),
    ...(isMissing(author) && query.authorReadings.length > 0 ? [author] : []),
  ];
  if (phrases.length > explained.length) notices.add('Check the spelling, or try another word.');
}

/** Every filter has records of its own, as far as Entrez counts them, and nothing meets all of them. */
function noCommonRecord({ filters, kind, misses, scopeType }: SearchOutcome): string {
  const uncounted = Object.entries({
    released_from: filters.releasedFrom,
    released_to: filters.releasedTo,
    min_samples: filters.minSamples,
    max_samples: filters.maxSamples,
    study_type: scopeType,
  }).filter(([, value]) => value !== undefined);
  const limits = uncounted.map((pair) => pair.join(' ')).join(' and ');
  const counted = misses.counts.map(countedFilter);

  const [only] = counted;
  if (!only) return `No GEO ${kind} matches ${limits || 'the range in query'}. Widen the range.`;
  if (counted.length === 1 && uncounted.length === 0) {
    const other =
      kind === 'study'
        ? 'Search samples with ncbigeo_search_samples.'
        : 'Search studies with ncbigeo_search_studies.';
    return `GEO has records for this search (${only}), but none of them is a ${kind}. ${other}`;
  }
  const each = `Each filter matches records on its own (${counted.join(', ')}) but none matches all of them`;
  if (!limits) return `${each}. Drop the narrowest.`;
  const inputs = uncounted.map(([input]) => input).join(' or ');
  return `${each} together with ${limits}. Drop the narrowest, or leave out ${inputs}.`;
}

/** The counts of one filter. Its alternatives stay together, since leaving one out would narrow the search. */
function countedFilter(alternatives: Misses['counts'][number]): string {
  const named = alternatives
    .slice(0, NAMED_ALTERNATIVES)
    .map(({ term, count }) => `${term}: ${count}`);
  const more = alternatives.length - named.length;
  return [...named, ...(more > 0 ? [`${more} more`] : [])].join(' or ');
}

/** Says why a search by study type looked at no study, or at the newest ones alone. */
export function addScopeNotices(
  notices: Notices,
  scope: StudyScope,
  { organism, source, attributes }: SampleFilters,
): void {
  const { accessions, complete, oldestStudyReleased, studiesMatched, studyTypes } = scope;
  if (studiesMatched === 0) {
    notices.add(
      `No study of type ${studyTypes.join(' or ')} meets the filters, so no samples were searched.`,
    );
  }
  if (complete) return;
  const limit = accessions.length.toLocaleString('en-US');
  const covered = oldestStudyReleased
    ? `studies released from ${oldestStudyReleased} on`
    : `the ${limit} released last`;
  const older = oldestStudyReleased
    ? `, or set released_to to ${oldestStudyReleased} for the older ones`
    : '';
  const unused = Object.entries({
    'an organism': organism,
    'a source': source,
    'an attribute': attributes,
  }).flatMap(([name, value]) => (value === undefined ? [name] : []));
  notices.add(
    `${studiesMatched} studies of this type meet the filters and one search covers ${limit}, so these results cover ${covered}. Add ${unused.join(' or ') || 'another attribute'}${older}.`,
  );
}

/** Names the studies of a type search that have other types too. GEO does not say which samples are of which. */
export function addMixedStudies(
  notices: Notices,
  studies: Iterable<EntrezSummary>,
  scope: StudyScope,
): void {
  const searched = new Set(scope.accessions);
  const mixed = [...studies].filter(
    ({ accession, studyTypes }) => studyTypes.length > 1 && searched.has(accession),
  );
  if (mixed.length === 0) return;
  const names = mixed.map(({ accession }) => accession).join(', ');
  notices.add(
    `GEO records types for studies, not samples, and these studies have more than one, so some of their samples can be from another assay: ${names}. Compare titles and attributes with ncbigeo_get_samples.`,
  );
}

/** Says that records a search found are missing from the result, since NCBI has no summary of them. */
export function addUnsummarized(notices: Notices, found: number, summarized: number): void {
  const missing = found - summarized;
  if (missing > 0) {
    notices.add(
      `NCBI has no summary of ${missing} of the ${found} records read, so they are left out.`,
    );
  }
}
