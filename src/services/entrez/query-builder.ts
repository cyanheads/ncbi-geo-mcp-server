/**
 * @fileoverview Entrez queries from search filters, and what Entrez's answer says about each filter. Every filter but `query` is a value: nothing in it is read as syntax.
 * @module services/entrez/query-builder
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { UID_OFFSETS } from '@/services/ncbi/accession.js';
import { isoDate } from '@/services/ncbi/dates.js';
import { ExpiringCache } from '@/services/ncbi/expiring-cache.js';
import { plainText, spellGreek } from '@/services/ncbi/plain-text.js';
import { type EntrezService, getServices, type TermCount } from '@/services/services.js';
import {
  type FieldTag,
  isSearchable,
  operatorOf,
  quoted,
  readQuery,
  requireSearchable,
} from './field-tags.js';
import { commonTechnology, type StudyType } from './study-types.js';

/** What {@link EntrezService.search} answers. */
type EntrezAnswer = Awaited<ReturnType<EntrezService['search']>>;

/** Filters both searches take. An absent or `undefined` one is not applied. */
interface SharedFilters {
  /** Entries are ANDed; the members of a list are ORed. No `values` matches any value. */
  attributes?: readonly { names: readonly string[]; values: readonly string[] }[] | undefined;
  /** File extensions, ORed. */
  fileTypes?: readonly string[] | undefined;
  /** A scientific name, a common name, or a taxonomy ID. */
  organism?: string | undefined;
  /** A GPL accession, from {@link EntrezService.platform}. */
  platform?: string | undefined;
  /** Words or Entrez syntax, as the caller typed them. */
  query?: string | undefined;
  /** `YYYY-MM-DD`. */
  releasedFrom?: string | undefined;
  /** `YYYY-MM-DD`. */
  releasedTo?: string | undefined;
  /** Words of the tissue or cell source. All of them must be there, in any order. */
  source?: string | undefined;
  /** GSE accessions, ORed. */
  studies?: readonly string[] | undefined;
}

export interface StudyFilters extends SharedFilters {
  author?: string | undefined;
  data?: 'any' | 'standard_matrix' | 'ncbi_counts' | undefined;
  /** The institute's name as submitters give it. Entrez matches whole names, and few parts of one. */
  institute?: string | undefined;
  maxSamples?: number | undefined;
  minSamples?: number | undefined;
  /** From {@link resolveStudyTypes}, ORed. */
  studyTypes?: readonly StudyType[] | undefined;
}

export interface SampleFilters extends SharedFilters {
  sampleType?: 'sequencing' | 'rna_array' | 'genomic_array' | undefined;
}

/** One condition of a query: any of its terms satisfies it. */
interface Condition {
  /** Each term as sent, `"Sex: female"[ATTR]`, by what the caller asked for, `Sex: female`. */
  alternatives: { label: string; term: string }[];
  /** `spellings` and `readings` are guesses at one thing, where one hit is enough. `values` each stand for themselves. */
  kind: 'spellings' | 'readings' | 'values';
}

export interface EntrezQuery {
  /**
   * The names searched for an `author` that can be read in several ways: `Zhang Wei` as Wei Z and as Zhang W. Some
   * results can be another person's, so a result has to name them. Empty when there was one reading.
   */
  authorReadings: string[];
  /** The filters whose terms can each be missing from GEO. The caller's `query` and ranges are not among them. */
  conditions: Condition[];
  /** The clause that limits samples to the studies of a {@link StudyScope}: as sent, and as {@link queryAsRead} shows it. */
  scope?: { clause: string; label: string };
  /**
   * Attribute values with a `+`, `-`, `<`, `>`, or `*` that Entrez ignores. `Trp53-/-` also matches `Trp53+/+`,
   * `CD4+ T cells` also matches `CD4- T cells`, and `6*` is read as `6`, so a result for one of these has to say so.
   */
  signsIgnored: string[];
  term: string;
}

const MAX_SCOPE_STUDIES = 10_000;

/** The end of a sample-count range without a maximum. */
const OPEN_END = '999999999';

const SEQUENCING = '"high throughput sequencing"[PTYP]';

const SAMPLE_TYPES = { sequencing: 'SRA', rna_array: 'rna', genomic_array: 'genomic' } as const;

const DATA_FILTERS = {
  any: undefined,
  // Each marks studies the other lacks. A study with neither can still have values.
  standard_matrix: '("geo2r"[FILT] OR "rnaseq counts"[FILT])',
  ncbi_counts: '"rnaseq counts"[FILT]',
} as const;

/** Words GEO's word indexes leave out. A search for one finds nothing. */
const FUNCTION_WORDS: ReadonlySet<string> = new Set(
  'a an and as at by for from in into is of on that the to was were with'.split(' '),
);

/** A capital `A` is a name, as in `influenza A`. */
function isFunctionWord(word: string): boolean {
  return FUNCTION_WORDS.has(word.length > 1 ? word.toLowerCase() : word);
}

/** The query for GEO studies that meet every filter. */
export function buildStudyQuery(filters: StudyFilters): EntrezQuery {
  const { author, data = 'any', institute, minSamples, maxSamples, studyTypes = [] } = filters;
  const query = startQuery('gse[ETYP]', filters);
  if (studyTypes.length > 0) {
    addCondition(
      query,
      'readings',
      studyTypes.map((type) => ({ label: type, term: quoted(type, 'GTYP') })),
    );
  }
  if (author !== undefined) addAuthor(query, author);
  if (institute !== undefined) addValue(query, 'institute', institute, 'INST');
  if (DATA_FILTERS[data]) query.term += ` AND ${DATA_FILTERS[data]}`;
  if (minSamples !== undefined || maxSamples !== undefined) {
    if (minSamples !== undefined && maxSamples !== undefined && minSamples > maxSamples) {
      throw emptyRange(`min_samples ${minSamples} is more than max_samples ${maxSamples}.`);
    }
    query.term += ` AND ${range(String(minSamples ?? 0), String(maxSamples ?? OPEN_END), 'NSAM')}`;
  }
  return query;
}

/**
 * The query for GEO samples that meet every filter. GEO tags studies with a type and not samples, so a search by
 * type goes through {@link resolveStudyScope}. A scope without studies has no samples to search for.
 */
export function buildSampleQuery(filters: SampleFilters, scope?: StudyScope): EntrezQuery {
  const query = startQuery('gsm[ETYP]', filters);
  const { sampleType } = filters;
  if (sampleType) query.term += ` AND ${quoted(SAMPLE_TYPES[sampleType], 'STYP')}`;
  if (scope) {
    const { accessions, studyTypes } = scope;
    const clause = anyOf(accessions.map((accession) => `${accession}[ACCN]`));
    query.scope = {
      clause,
      label: `(${accessions.length} ${accessions.length === 1 ? 'study' : 'studies'} of type ${studyTypes.join(' or ')})`,
    };
    query.term += ` AND ${clause}`;
    const technology = commonTechnology(studyTypes);
    if (technology) query.term += ` ${technology === 'array' ? 'NOT' : 'AND'} ${SEQUENCING}`;
  }
  return query;
}

function startQuery(entryType: string, filters: SharedFilters): EntrezQuery {
  const { attributes = [], fileTypes, organism, platform, releasedFrom, releasedTo } = filters;
  const { source, studies } = filters;
  const query: EntrezQuery = {
    term: entryType,
    conditions: [],
    authorReadings: [],
    signsIgnored: [],
  };

  if (filters.query !== undefined) query.term += ` AND (${readQuery(filters.query)})`;
  if (organism !== undefined) addValue(query, 'organism', taxon(organism), 'ORGN');
  for (const { names, values } of attributes) addAttribute(query, names, values);
  if (source !== undefined) {
    requireSearchable(plainText(source), 'source');
    for (const word of indexedWords(source)) addValue(query, 'source', word, 'SRC');
  }
  if (platform !== undefined) addValue(query, 'platform', platform, 'ACCN');
  if (studies) {
    addCondition(
      query,
      'values',
      studies.map((accession) => ({ label: accession, term: quoted(accession, 'ACCN') })),
    );
  }
  if (fileTypes) {
    addCondition(
      query,
      'values',
      fileTypes.map((typed) => {
        const type = plainText(typed).replace(/\.(?:gz|bz2)$/i, '');
        requireSearchable(type, 'file_types');
        return { label: typed, term: quoted(type, 'SFIL') };
      }),
    );
  }
  if (releasedFrom !== undefined || releasedTo !== undefined) {
    const from = releasedFrom === undefined ? '0001/01/01' : entrezDate(releasedFrom);
    const to = releasedTo === undefined ? '3000/12/31' : entrezDate(releasedTo);
    if (from > to) {
      throw emptyRange(
        `released_from ${releasedFrom ?? from} is after released_to ${releasedTo ?? to}.`,
      );
    }
    query.term += ` AND ${range(from, to, 'PDAT')}`;
  }
  return query;
}

function addCondition(
  query: EntrezQuery,
  kind: Condition['kind'],
  alternatives: Condition['alternatives'],
): void {
  query.term += ` AND ${anyOf(alternatives.map(({ term }) => term))}`;
  query.conditions.push({ kind, alternatives });
}

function addValue(query: EntrezQuery, input: string, typed: string, tag: FieldTag): void {
  const value = plainText(typed);
  requireSearchable(value, input);
  addCondition(query, 'values', [{ label: typed, term: quoted(value, tag) }]);
}

/** A sign that Entrez drops from a value: any but a hyphen inside a word. */
const IGNORED_SIGN = /[+<>*]|-(?=$|[\s/,;)])|(?<![^\s(/,;=])-(?=[\d.])/;

/** GEO indexes whole `name: value` pairs, and the names alone. */
function addAttribute(
  query: EntrezQuery,
  names: readonly string[],
  values: readonly string[],
): void {
  if (names.length === 0) {
    throw validationError(
      `An attributes entry has the values ${values.join(', ')} and no names. List the names submitters may use, such as "tissue", or put the value in source or query.`,
      { reason: 'missing_attribute_name' },
    );
  }
  const alternatives = names.flatMap((typedName) => {
    const name = plainText(typedName);
    requireSearchable(name, 'attributes');
    if (values.length === 0) return [{ label: typedName, term: quoted(name, 'ATNM') }];
    return values.map((typedValue) => {
      const label = `${typedName}: ${typedValue}`;
      const pair = `${name}: ${plainText(typedValue)}`;
      requireSearchable(pair, 'attributes');
      return { label, term: quoted(pair, 'ATTR') };
    });
  });
  addCondition(query, 'spellings', alternatives);

  const signed = values.filter((value) => IGNORED_SIGN.test(plainText(value)));
  query.signsIgnored.push(...signed.filter((value) => !query.signsIgnored.includes(value)));
}

/** Terms joined by `OR`, in parentheses. A list without members throws, since leaving it out would widen the search. */
function anyOf(terms: readonly string[]): string {
  if (terms.length === 0) throw new Error('A search condition needs at least one term.');
  return `(${terms.join(' OR ')})`;
}

function range(from: string, to: string, tag: FieldTag): string {
  return `(${quoted(from, tag)} : ${quoted(to, tag)})`;
}

function emptyRange(problem: string): Error {
  return validationError(`${problem} No record can match. Swap the two values.`, {
    reason: 'empty_range',
  });
}

/** The time after a date. */
const TIME = /[T ]\d{2}:[\d:.]+Z?$/;

/** One date and nothing else, with the year or the month's name to tell its parts by. */
const ONE_DATE =
  /^(?:\d{4}[-/]\d{2}[-/]\d{2}|[A-Z][a-z]+ \d{1,2},? \d{4}|\d{1,2} [A-Z][a-z]+ \d{4})$/;

function entrezDate(typed: string): string {
  const text = plainText(typed).replace(TIME, '');
  // The reader takes the first date in any text.
  const date = ONE_DATE.test(text) ? isoDate(text) : undefined;
  if (!date) {
    throw validationError(`"${typed}" is not a date. Write it as YYYY-MM-DD.`, {
      reason: 'invalid_date',
    });
  }
  return date.replaceAll('-', '/');
}

/** An organism as it is searched, and as {@link readMisses} names it. Entrez knows a taxonomy ID by its `txid` form alone. */
export function taxon(organism: string): string {
  return plainText(organism).replace(/^\d+$/, 'txid$&');
}

/**
 * The words of `text` to look up one by one, since Entrez holds only some phrases and says nothing of the rest.
 * Bare numbers, `A`, `I`, `no`, and `without` are indexed only as part of a phrase, so each stays with a neighbor:
 * `HCT 116`, `influenza A`, `no treatment`.
 */
function indexedWords(text: string): string[] {
  const parts = plainText(text).split(/[,;] /).filter(isSearchable);
  return [...new Set(parts.flatMap((part) => joinLeaning(contentWords(part.split(' ')))))];
}

function joinLeaning(words: string[]): string[] {
  const leansOnNext = (word: string) => /^(?:no|without)$/i.test(word);
  const leansOnLast = (word: string) => !/\p{L}/u.test(word) || word === 'A' || word === 'I';
  const terms: string[] = [];
  /** Words waiting for the one after them. */
  let waiting: string[] = [];
  for (const word of words) {
    const last = terms.at(-1);
    if (waiting.length === 0 && last !== undefined && leansOnLast(word)) {
      terms[terms.length - 1] = `${last} ${word}`;
      continue;
    }
    waiting.push(word);
    if (leansOnNext(word) || leansOnLast(word)) continue;
    terms.push(waiting.join(' '));
    waiting = [];
  }
  if (waiting.length > 0) terms.push(waiting.join(' '));
  return terms;
}

/** The words worth looking up, without the signs around them: all but function words, or those too when there is nothing else. */
function contentWords(words: string[]): string[] {
  const searchable = words
    .filter(isSearchable)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, ''));
  const content = searchable.filter((word) => !isFunctionWord(word));
  return content.length > 0 ? content : searchable;
}

/**
 * The query for GEO platforms with every word of `name` in their title. Titles are indexed by each word, numbers
 * included, and hold few phrases. `minSamples` keeps the platforms with at least that many samples.
 */
export function buildPlatformQuery(
  name: string,
  organism: string | undefined,
  minSamples?: number,
): EntrezQuery {
  const query = startQuery('gpl[ETYP]', { organism });
  const text = plainText(name);
  requireSearchable(text, 'platform');
  for (const word of new Set(contentWords(text.split(/[\s();]+/)))) {
    addValue(query, 'platform', word, 'TITL');
  }
  if (minSamples !== undefined) {
    query.term += ` AND ${range(String(minSamples), OPEN_END, 'NSAM')}`;
  }
  return query;
}

/**
 * The forms GEO may hold an author under. Its index is a family name with initials, `Smith JA`. A name without a
 * comma or initials does not say which part is the family name, so each reading is searched.
 */
function readAuthor(typed: string): string[] {
  const author = plainText(typed);
  requireSearchable(author, 'author');
  const toWords = (text: string) =>
    text
      .replace(/\./g, '')
      .split(/[^\p{L}\p{M}\p{N}'-]+/u)
      .filter(isSearchable);
  const isInitials = (word: string) => /^(?:\p{Lu}-?){1,2}$|^\p{L}$/u.test(word);
  const named = (family: string[], [first = '', ...others]: string[]) => {
    // `Jane A` is JA. A second full name is left out, since GEO has some people with its initial and some without.
    const own = isInitials(first) ? first : first.slice(0, 1);
    const initials = [own, ...(others.every(isInitials) ? others : [])].join('');
    return [...family, initials.replaceAll('-', '')].filter((part) => part !== '').join(' ');
  };

  const [family = '', ...afterComma] = author.split(',');
  const words = toWords(author);
  const fullWords = words.filter((word) => !isInitials(word));
  const firstFull = words.findIndex((word) => !isInitials(word));
  const afterLastFull = words.findLastIndex((word) => !isInitials(word)) + 1;
  let readings: string[];
  if (afterComma.length > 0 && isSearchable(family)) {
    readings = [named(toWords(family), toWords(afterComma.join(' ')))];
  } else if (words.length === 1 || fullWords.length === 0) {
    readings = [words.join(' ')];
  } else if (afterLastFull < words.length) {
    readings = [named(words.slice(0, afterLastFull), words.slice(afterLastFull))];
  } else if (firstFull > 0) {
    readings = [named(words.slice(firstFull), words.slice(0, firstFull))];
    // Two capitals can also be a family name: `LI Wei` is Li W as often as Wei LI.
    if (/^\p{Lu}{2} /u.test(author)) readings.push(named(words.slice(0, 1), words.slice(1)));
  } else if (/^\p{L}$/u.test(words[1] ?? '')) {
    // `Jane A Smith`: a single letter between two names is the end of the given ones.
    const family = words.findIndex((word, place) => place > 0 && !isInitials(word));
    readings = [named(words.slice(family), words.slice(0, family))];
  } else {
    // `Jane Smith` can be Smith J, Jane S, or a family name of two words.
    const [first = '', ...others] = fullWords;
    readings = [
      fullWords.join(' '),
      ...others.map((_, index) => named(others.slice(index), [first])),
      named([first], others),
    ];
  }
  return [...new Set(readings)];
}

function addAuthor(query: EntrezQuery, typed: string): void {
  const readings = readAuthor(typed);
  const alternatives = readings.map((reading) => {
    // A bare name also matches the ones that go on, `Smith J` as `Smith JA`. A quoted one does not.
    const holdsOperator = reading.split(' ').some((word) => operatorOf(word));
    return {
      label: typed,
      term: holdsOperator ? quoted(reading, 'AUTH') : `${reading}[AUTH]`,
    };
  });
  addCondition(query, 'readings', alternatives);
  if (readings.length > 1) query.authorReadings = readings;
}

/** The studies of a type, for a sample search to stay within. Shared by a cache: read it, never change it. */
export interface StudyScope {
  /** The studies one sample search covers, newest release first. */
  accessions: readonly string[];
  /** Whether `accessions` holds every matching study. */
  complete: boolean;
  /** Release date of the oldest study in `accessions`. Present when not `complete`. */
  oldestStudyReleased?: string;
  /** The search that found them. When it found none, {@link readMisses} on these says why. */
  search: { query: EntrezQuery; answer: EntrezAnswer };
  studiesMatched: number;
  studyTypes: readonly StudyType[];
}

const scopes = new ExpiringCache<StudyScope>({ maxAgeMs: 15 * 60 * 1000, maxEntries: 20 });

/**
 * The studies of `studyTypes` that can hold samples meeting `filters`. Applies the filters GEO also indexes on
 * studies, which leaves out `query`, `fileTypes`, and `sampleType`. When more than 10,000 match, the newest 10,000
 * are used and `complete` is `false`.
 */
export async function resolveStudyScope(
  filters: SampleFilters,
  studyTypes: readonly StudyType[],
  ctx: Context,
): Promise<StudyScope> {
  const { attributes, organism, platform, releasedFrom, releasedTo, source, studies } = filters;
  const query = buildStudyQuery({
    attributes,
    organism,
    platform,
    releasedFrom,
    releasedTo,
    source,
    studies,
    studyTypes,
  });
  const known = scopes.get(query.term);
  if (known) return known;

  const { entrez } = getServices();
  const page = { offset: 0, limit: MAX_SCOPE_STUDIES };
  const { uids, ...answer } = await entrez.search(query.term, page, ctx);
  const oldest = answer.total > uids.length ? uids.at(-1) : undefined;
  const released = oldest && (await entrez.summaries([oldest], ctx)).get(oldest)?.date;
  const scope: StudyScope = {
    accessions: uids.map(studyOfUid),
    complete: oldest === undefined,
    ...(released && { oldestStudyReleased: released }),
    search: { query, answer: { ...answer, uids: [] } },
    studiesMatched: answer.total,
    studyTypes,
  };
  if (scope.studiesMatched > 0) scopes.set(query.term, scope);
  return scope;
}

export function isStudyUid(uid: string): boolean {
  return Number(uid) >= UID_OFFSETS.GSE && Number(uid) < UID_OFFSETS.GSM;
}

/** `GSE164073` for `200164073`. */
export function studyOfUid(uid: string): string {
  return `GSE${Number(uid) - UID_OFFSETS.GSE}`;
}

/** The query as Entrez read it, with a scope's list of studies, which can run to 190 KB, named and not spelled out. */
export function queryAsRead({ scope }: EntrezQuery, { read }: EntrezAnswer): string {
  return scope && scope.clause.length > scope.label.length
    ? read.replace(scope.clause, () => scope.label)
    : read;
}

/** What Entrez's answer says about the filters of a query, for explaining an empty result. */
export interface Misses {
  /** Attribute entries that match no record, each as its `name: value` alternatives. */
  attributes: string[][];
  /**
   * What each filter matches by itself, over records of every type, with its alternatives together. Empty when a
   * phrase was not found, since Entrez then counts nothing. A date or size range has no count.
   */
  counts: TermCount[][];
  /** Everything else Entrez found nothing for, in the caller's words or as Entrez shows it. */
  phrases: string[];
}

/**
 * Sorts out what Entrez did not find. A spelling or a reading that is missing beside one that matched is not
 * reported, since the condition it belongs to holds.
 */
export function readMisses(query: EntrezQuery, answer: EntrezAnswer): Misses {
  const { conditions, scope } = query;
  const missing = new Set([
    ...answer.notFound.map(termKey),
    ...answer.termCounts.flatMap((filter) =>
      filter.flatMap(({ term, count }) => (count === 0 ? [termKey(term)] : [])),
    ),
  ]);
  const misses: Misses = { attributes: [], counts: [], phrases: [] };
  const accountedFor = new Set<string>();
  for (const { kind, alternatives } of conditions) {
    const absent = alternatives.filter(({ term }) => missing.has(termKey(term)));
    const labels = [...new Set(absent.map(({ label }) => label))];
    for (const { term } of alternatives) accountedFor.add(termKey(term));
    if (kind === 'values') misses.phrases.push(...labels);
    else if (absent.length < alternatives.length) continue;
    else if (kind === 'spellings') misses.attributes.push(labels);
    else misses.phrases.push(...labels);
  }
  misses.phrases.push(...answer.notFound.filter((phrase) => !accountedFor.has(termKey(phrase))));

  const isOwnTerm = (term: string) =>
    /^g(?:se|sm|pl)\[ETYP\]$/.test(term) ||
    (scope !== undefined && (term === SEQUENCING || /^GSE\d+\[ACCN\]$/.test(term)));
  const counted = new Set<string>();
  for (const filter of answer.termCounts) {
    const alternatives = filter.filter(({ term }) => {
      const isNew = !isOwnTerm(term) && !counted.has(term);
      counted.add(term);
      return isNew;
    });
    if (alternatives.length > 0) misses.counts.push(alternatives);
  }
  return misses;
}

/** Letters without an accent to drop, as Entrez rewrites them. It leaves out any other. */
const LATIN_LETTERS = new Map(
  Object.entries({
    æ: 'ae',
    đ: 'd',
    ð: 'eth',
    ħ: 'h',
    ı: 'i',
    ɨ: 'i',
    ł: 'l',
    ŋ: 'eng',
    ø: 'o',
    œ: 'oe',
    ß: 'ss',
    ŧ: 't',
    þ: 'thorn',
    ƶ: 'z',
  }),
);

/**
 * A term as sent and as Entrez repeats it, made equal: Entrez writes Greek and special Latin letters in plain ones,
 * drops accents, and moves spaces.
 */
function termKey(term: string): string {
  const spelled = term
    .normalize('NFD')
    .toLowerCase()
    .replaceAll(String.fromCodePoint(0xb5), 'micro');
  return spellGreek(spelled)
    .replace(/(?![a-z])\p{Script=Latin}/gu, (letter) => LATIN_LETTERS.get(letter) ?? '')
    .replace(/[^\p{L}\p{N}[]+/gu, '');
}
