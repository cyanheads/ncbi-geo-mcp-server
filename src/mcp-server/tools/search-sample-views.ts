/**
 * @fileoverview The two answers of `ncbigeo_search_samples`: matching samples counted by study, and matching samples listed.
 * @module mcp-server/tools/search-sample-views
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import {
  type EntrezQuery,
  type Misses,
  queryAsRead,
  readMisses,
  type SampleFilters,
  type StudyScope,
} from '@/services/entrez/query-builder.js';
import { accessionUrl } from '@/services/ncbi/accession.js';
import type { EntrezSummary } from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';
import { listNoSamples, studiesWithoutSamples } from './no-samples.js';
import type { Notices } from './notices.js';
import { addMixedStudies, addSearchNotices, addUnsummarized } from './search-notices.js';
import { readStudySummaries, studyFields, toStudyFields } from './search-output.js';
import { scanSamples } from './search-sample-scan.js';
import { nextOffset, pageFields } from './shared-output.js';
import { dataNoticeField } from './submitter-text.js';

const studyRow = z
  .object({
    ...z.object(studyFields).partial({ title: true, studyTypes: true, platforms: true }).shape,
    matchingSamples: z
      .number()
      .int()
      .describe(
        'Matching samples among those read. A sample in several studies counts in each of their rows.',
      ),
    complete: z
      .boolean()
      .describe(
        'Whether matchingSamples covers every match in this study. When false it is a minimum.',
      ),
    sharedWith: z
      .array(z.string())
      .describe('Other studies that hold some of the same samples. Do not add up their counts.'),
    exampleSamples: z.array(z.string()).describe('Up to 5 of the matching samples (GSM).'),
  })
  .describe(
    'One study. Its title, types, platforms, sample count, and dates are absent when NCBI has no summary of it.',
  );

const sampleRow = z
  .object({
    gsm: z.string().describe('Sample accession (GSM), for samples in ncbigeo_get_samples.'),
    title: z.string().describe('Sample title.'),
    source: z.string().optional().describe('Tissue or cell source.'),
    organisms: z.array(z.string()).describe('Scientific names of its organisms.'),
    platform: z.string().optional().describe('Platform accession (GPL).'),
    studies: z.array(z.string()).describe('Studies (GSE) that hold the sample.'),
    releaseDate: z.string().optional().describe('Release date, YYYY-MM-DD.'),
    fileTypes: z.array(z.string()).describe('Extensions of the files deposited with the sample.'),
    srx: z
      .string()
      .optional()
      .describe(
        'SRA experiment (SRX). ncbigeo_get_samples with include: identifiers lists its runs (SRR), which hold the raw reads, and a second experiment where there is one.',
      ),
    url: z.string().describe("The sample's page on GEO."),
  })
  .describe('One sample.');

const studyScopeField = z
  .object({
    studyTypes: z
      .array(z.string())
      .describe('The GEO types study_type was read as; any one matches.'),
    studiesMatched: z
      .number()
      .int()
      .describe(
        'Studies of these types that meet the filters GEO applies to studies: all but query, file_types, and sample_type.',
      ),
    studiesSearched: z.number().int().describe('Studies whose samples were searched.'),
    complete: z.boolean().describe('Whether every one of those studies was searched.'),
    oldestStudyReleased: z
      .string()
      .optional()
      .describe('Release date of the oldest study searched, when some were left out.'),
  })
  .describe('The studies that study_type limited the search to.');

export const sampleSearchOutput = z.object({
  view: z.enum(['studies', 'samples']).describe('Which rows were returned.'),
  total: z
    .number()
    .int()
    .describe('Samples that match, each counted once. With studyScope, only those in its studies.'),
  queryAsRead: z
    .string()
    .describe(
      'The search as Entrez read it, with the synonyms it added. When no study is of the study_type, the search for studies.',
    ),
  studyScope: studyScopeField.optional(),
  studies: z
    .array(studyRow)
    .optional()
    .describe('In the studies view: studies with matching samples, the most matches first.'),
  studiesFound: z
    .number()
    .int()
    .optional()
    .describe('In the studies view: studies among the samples read, which offset pages through.'),
  scanned: z
    .number()
    .int()
    .optional()
    .describe('In the studies view: matching samples read and counted by study.'),
  scanFrom: z
    .number()
    .int()
    .optional()
    .describe('In the studies view: matching samples skipped before those read.'),
  nextScanFrom: z
    .number()
    .int()
    .optional()
    .describe('Pass as scan_from to read the next matching samples. Absent when none remain.'),
  samples: z
    .array(sampleRow)
    .optional()
    .describe('In the samples view: matching samples, newest release first.'),
  ...pageFields,
  dataNotice: dataNoticeField,
});

type Output = z.infer<typeof sampleSearchOutput>;
type SampleRow = z.infer<typeof sampleRow>;
type StudyRow = z.infer<typeof studyRow>;

/** The part of an answer that depends on the view and on what was found. */
export type SampleRows = Omit<Output, 'view' | 'studyScope' | 'offset' | 'dataNotice'>;

/** A sample search ready to run. */
export interface SampleSearch {
  filters: SampleFilters;
  notices: Notices;
  query: EntrezQuery;
  /** The studies a `study_type` limited it to. */
  scope: StudyScope | undefined;
  /** `study_type` as typed. */
  studyType: string | undefined;
}

interface Page {
  limit: number;
  offset: number;
}

export function toStudyScope(scope: StudyScope): z.infer<typeof studyScopeField> {
  const { studyTypes, studiesMatched, accessions, complete, oldestStudyReleased } = scope;
  return {
    studyTypes: [...studyTypes],
    studiesMatched,
    studiesSearched: accessions.length,
    complete,
    ...(oldestStudyReleased && { oldestStudyReleased }),
  };
}

/** The answer when no study is of the type: no sample was searched, and the search for studies says why. */
export function withoutStudies(
  { search }: StudyScope,
  { filters, notices }: Pick<SampleSearch, 'filters' | 'notices'>,
  { view, scanFrom }: { view: Output['view']; scanFrom: number },
): SampleRows {
  const { query, answer } = search;
  addSearchNotices(notices, {
    kind: 'study',
    filters,
    query,
    misses: readMisses(query, answer),
    total: 0,
  });
  return {
    total: 0,
    queryAsRead: queryAsRead(query, answer),
    ...(view === 'samples'
      ? { samples: [] }
      : { studies: [], studiesFound: 0, scanned: 0, scanFrom }),
  };
}

function addSampleNotices(
  { filters, notices, query, scope, studyType }: SampleSearch,
  misses: Misses,
  total: number,
): void {
  const { studies = [] } = filters;
  // With a study type, the search for studies is the one that counts what each accession holds.
  const { counts } = scope ? readMisses(scope.search.query, scope.search.answer) : misses;
  const empty = studiesWithoutSamples(studies, counts);
  if (empty.length > 0) {
    notices.add(`${listNoSamples(empty)} ncbigeo_get_study shows what is there instead.`);
    // Whatever the other filters are, nothing can match.
    if (empty.length === studies.length) return;
  }
  addSearchNotices(notices, {
    kind: 'sample',
    filters,
    query,
    misses,
    scopeType: studyType,
    total,
  });
}

/** One page of matching samples. */
export async function listSamples(
  search: SampleSearch,
  { offset, limit }: Page,
  ctx: Context,
): Promise<SampleRows> {
  const { notices, query, scope } = search;
  const { entrez } = getServices();
  const answer = await entrez.search(query.term, { offset, limit }, ctx);
  const { total, uids } = answer;
  const samples = [...(await entrez.summaries(uids, ctx)).values()];

  addSampleNotices(search, readMisses(query, answer), total);
  if (total > 0 && offset >= total) {
    notices.add(`offset ${offset} is past the end: total is ${total}.`);
  }
  addUnsummarized(notices, uids.length, samples.length);
  if (samples.length > 0) {
    notices.add(
      'Search does not return attributes. Pass the gsm values as samples to ncbigeo_get_samples to read them.',
    );
  }
  if (scope) {
    const holders = new Set(samples.flatMap(({ studies }) => studies));
    addMixedStudies(notices, (await readStudySummaries([...holders], ctx)).values(), scope);
  }
  return {
    total,
    queryAsRead: queryAsRead(query, answer),
    samples: samples.map(toSampleRow),
    ...nextOffset(offset, uids.length, total),
  };
}

function toSampleRow(sample: EntrezSummary): SampleRow {
  const { accession, title, summary, organisms, platforms, studies, date, fileTypes, srx } = sample;
  const [platform] = platforms;
  return {
    gsm: accession,
    title,
    ...(summary && { source: summary }),
    organisms,
    ...(platform && { platform }),
    studies,
    ...(date && { releaseDate: date }),
    fileTypes,
    ...(srx && { srx }),
    url: accessionUrl(accession),
  };
}

/** One page of the studies that hold the matching samples read from `scanFrom` on. */
export async function countByStudy(
  search: SampleSearch,
  { offset, limit, scanFrom }: Page & { scanFrom: number },
  ctx: Context,
): Promise<SampleRows> {
  const { filters, notices, query, scope } = search;
  const searched = scope?.accessions ?? filters.studies;
  const within = searched && new Set(searched);
  const scan = await scanSamples(query, { scanFrom, within }, ctx);
  const { total, misses, listed, scanned, nextScanFrom } = scan;
  const studiesFound = scan.studies.length;
  const page = scan.studies.slice(offset, offset + limit);
  const accessions = page.map(({ accession }) => accession);
  const summaries = await readStudySummaries(accessions, ctx);
  const studies = page.map(({ accession, ...matches }): StudyRow => {
    const summary = summaries.get(accession);
    return {
      ...(summary ? toStudyFields(summary) : { accession, url: accessionUrl(accession) }),
      ...matches,
      complete: scan.readAll || matches.matchingSamples === summary?.sampleCount,
    };
  });

  addSampleNotices(search, misses, total);
  if (total > 0 && scanFrom >= total) {
    notices.add(`scan_from ${scanFrom} is past the end: total is ${total}.`);
  } else if (total > 0 && offset >= studiesFound) {
    notices.add(`offset ${offset} is past the end: studiesFound is ${studiesFound}.`);
  }
  addUnsummarized(notices, listed, scanned);
  if (studies.some(({ complete }) => !complete)) {
    const only = filters.studies?.length === 1 ? filters.studies[0] : undefined;
    notices.add(
      only
        ? `Counts cover the ${scanned} samples read. total is the exact count for ${only}.`
        : `Counts cover the ${scanned} samples read. For one study's exact count, pass its accession in studies.`,
    );
  }
  if (scope) addMixedStudies(notices, summaries.values(), scope);
  return {
    total,
    queryAsRead: scan.queryAsRead,
    studies,
    studiesFound,
    scanned,
    scanFrom,
    ...(nextScanFrom !== undefined && { nextScanFrom }),
    ...nextOffset(offset, page.length, studiesFound),
  };
}
