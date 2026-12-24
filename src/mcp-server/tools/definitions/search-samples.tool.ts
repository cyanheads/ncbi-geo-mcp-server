/**
 * @fileoverview `ncbigeo_search_samples`: GEO samples across studies by their traits, counted by study or listed.
 * @module mcp-server/tools/definitions/search-samples
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import { clean, offsetInput } from '@/mcp-server/tools/inputs.js';
import { Notices, noticeEnrichment, noticeTrailer } from '@/mcp-server/tools/notices.js';
import { filterInputs, readFilters } from '@/mcp-server/tools/search-inputs.js';
import { addScopeNotices } from '@/mcp-server/tools/search-notices.js';
import { list, renderQuery } from '@/mcp-server/tools/search-output.js';
import {
  countByStudy,
  listSamples,
  type SampleRows,
  sampleSearchOutput,
  toStudyScope,
  withoutStudies,
} from '@/mcp-server/tools/search-sample-views.js';
import { blocks, link, renderPage, table } from '@/mcp-server/tools/shared-output.js';
import { DATA_NOTICE } from '@/mcp-server/tools/submitter-text.js';
import { buildSampleQuery, resolveStudyScope } from '@/services/entrez/query-builder.js';
import { resolveStudyTypes } from '@/services/entrez/study-types.js';
import { requireAccession } from '@/services/ncbi/accession.js';
import { getServices } from '@/services/services.js';

const rowLimit = countLimit({
  field: 'limit',
  default: 20,
  cap: 2_000,
  description: 'Rows to return: studies or samples, as view says.',
});

export const searchSamplesTool = tool('ncbigeo_search_samples', {
  description:
    'Find samples across GEO studies by attribute, tissue or cell source, text, or study. Pass at least one of attributes, source, query, studies, or platform. Every attributes entry must hold for the same sample. By default results are grouped by study. Submitters name attributes freely, so list alternatives, such as names ["Sex", "gender"].',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    {
      reason: 'no_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'None of attributes, source, query, studies, and platform is given',
      recovery: 'Pass at least one of attributes, source, query, studies, or platform.',
    },
    {
      reason: 'unknown_field_tag',
      code: JsonRpcErrorCode.ValidationError,
      when: 'query holds a field tag GEO does not have',
      recovery: 'Use a tag listed in the message, or remove the brackets to search all fields.',
      thrownBy: 'service',
    },
    {
      reason: 'unreadable_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'query has a term with two field tags, or parentheses nested more than 50 deep',
      recovery: 'Write each term with one field tag, and nest parentheses at most 50 deep.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_study_type',
      code: JsonRpcErrorCode.ValidationError,
      when: 'study_type is no GEO type and no known assay name',
      recovery:
        'Use a study type from the message. For single-cell studies use study_type RNA-seq with "single cell" in query.',
      thrownBy: 'service',
    },
    {
      reason: 'ambiguous_platform',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The name fits several platforms',
      recovery: 'Repeat the search with one of the GPL accessions in the message.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_platform',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No platform fits the name',
      recovery:
        'Shorten the platform name, pass a GPL accession, or drop platform and put the name in query.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_accession',
      code: JsonRpcErrorCode.ValidationError,
      when: 'studies holds a value that is not a study accession (GSE)',
      recovery: 'Pass study accessions in studies, such as GSE164073, from ncbigeo_search_studies.',
      thrownBy: 'service',
    },
    {
      reason: 'unsearchable_text',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A filter holds text that Entrez does not index',
      recovery: 'Use the English or scientific term, in Latin letters.',
      thrownBy: 'service',
    },
    {
      reason: 'empty_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The lower end of a date range is above the upper end',
      recovery: 'Put the lower value first.',
      thrownBy: 'service',
    },
    {
      reason: 'missing_attribute_name',
      code: JsonRpcErrorCode.ValidationError,
      when: 'An attributes entry has values and no names',
      recovery: 'Give each attributes entry at least one name, or put the value in query.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_date',
      code: JsonRpcErrorCode.ValidationError,
      when: 'released_from or released_to is not a date',
      recovery: 'Write the date as YYYY-MM-DD.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'NCBI failed, or sent an answer that could not be read',
      retryable: true,
      recovery:
        'NCBI did not answer, so nothing is known about this request. Repeat the same call in a minute.',
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Too many requests at once',
      retryable: true,
      recovery: 'Wait the number of seconds in retryAfter, then repeat the same call.',
      thrownBy: 'service',
    },
    {
      reason: 'call_timed_out',
      code: JsonRpcErrorCode.Timeout,
      when: 'The call reached its 50-second limit',
      retryable: true,
      recovery:
        'Repeat the same call. If it times out again, use the samples view with a lower limit.',
      thrownBy: 'service',
    },
  ],

  input: z.object({
    ...filterInputs,
    query: filterInputs.query.describe(
      "Words to find in the sample's own record, such as its title, source, and attributes. The title and summary of its study are not searched. Entrez syntax works, such as biopsy AND fibrosis[TITL].",
    ),
    source: z
      .string()
      .optional()
      .describe(
        'Words of the tissue or cell source, such as "liver biopsy". All of them must be there, in any order.',
      ),
    studies: z
      .array(z.string())
      .max(200)
      .optional()
      .describe('Search only these studies (GSE), from ncbigeo_search_studies.'),
    sample_type: z
      .union([
        z.literal(''),
        z.enum(['sequencing', 'rna_array', 'genomic_array']).describe('A kind of sample.'),
      ])
      .optional()
      .describe('How the sample was measured: sequencing, or an array of RNA or of genomic DNA.'),
    view: z
      .union([z.literal(''), z.enum(['studies', 'samples']).describe('A kind of row.')])
      .default('studies')
      .describe(
        'studies: matching samples counted by study. samples: one row per matching sample.',
      ),
    scan_from: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Matching samples to skip in the studies view, which reads 5,000 a call. Pass nextScanFrom from the previous call.',
      ),
    limit: rowLimit.schema,
    offset: offsetInput.describe(
      'Rows to skip. Pass nextOffset from the previous page, with the same scan_from.',
    ),
  }),

  output: sampleSearchOutput,
  enrichment: noticeEnrichment,
  enrichmentTrailer: noticeTrailer,

  async handler(input, ctx) {
    const { entrez } = getServices();
    const notices = new Notices();
    const studies = clean(input.studies)?.map((study) => requireAccession(study, 'GSE').id);
    const given = {
      ...readFilters(input),
      source: clean(input.source),
      studies: studies && [...new Set(studies)],
      sampleType: input.sample_type || undefined,
    };
    const { attributes, source, query: words, platform: platformName } = given;
    if (!(attributes || source || words || studies || platformName)) {
      throw ctx.fail(
        'no_filter',
        'None of attributes, source, query, studies, or platform was given. The other filters only narrow a search.',
      );
    }
    const studyType = clean(input.study_type);
    const studyTypes = studyType === undefined ? undefined : resolveStudyTypes(studyType);
    const limit = rowLimit.apply(input.limit, notices);
    const { offset, scan_from: scanFrom } = input;
    const view = input.view || 'studies';

    const platform = platformName && (await entrez.platform(platformName, given.organism, ctx));
    const filters = { ...given, platform };
    // Built before the studies of a type are looked up, since it refuses what cannot be searched.
    const unscoped = buildSampleQuery(filters);
    const scope = studyTypes && (await resolveStudyScope(filters, studyTypes, ctx));
    const answer = (found: SampleRows) => {
      notices.write(ctx);
      return {
        view,
        ...(scope && { studyScope: toStudyScope(scope) }),
        offset,
        dataNotice: DATA_NOTICE,
        ...found,
      };
    };
    if (scope) addScopeNotices(notices, scope, filters);
    if (scope?.studiesMatched === 0) {
      return answer(withoutStudies(scope, { filters, notices }, { view, scanFrom }));
    }

    const query = scope ? buildSampleQuery(filters, scope) : unscoped;
    const search = { filters, notices, query, scope, studyType };
    if (view === 'studies') {
      return answer(await countByStudy(search, { offset, limit, scanFrom }, ctx));
    }
    if (scanFrom > 0) notices.add('scan_from was not used: it applies to the studies view.');
    return answer(await listSamples(search, { offset, limit }, ctx));
  },

  format: (result) => {
    const { view, total, studyScope, studies, samples, dataNotice } = result;
    const { studiesFound = 0, scanned, scanFrom, nextScanFrom } = result;
    const more = nextScanFrom === undefined ? 'None remain' : `Next: scan_from ${nextScanFrom}`;
    const text = blocks(
      dataNotice,
      `**Matching samples: ${total}.** View: ${view}.`,
      renderQuery(result.queryAsRead),
      studyScope
        ? [
            `Limited to studies of type ${list(studyScope.studyTypes)}.`,
            `Studies that match: ${studyScope.studiesMatched}. Searched: ${studyScope.studiesSearched}. Complete: ${studyScope.complete}.`,
            ...(studyScope.oldestStudyReleased
              ? [`Oldest study searched was released ${studyScope.oldestStudyReleased}.`]
              : []),
          ].join(' ')
        : '',
      studies
        ? `Matching samples read: ${scanned}, from scan_from ${scanFrom}. ${more}. ${renderPage('studies', { ...result, total: studiesFound, shown: studies.length })}`
        : '',
      table(
        [
          'Study',
          'Title',
          'Study types',
          'Matching samples',
          'Complete',
          'Samples in study',
          'Shares samples with',
          'Platforms',
          'Released',
          'Example samples',
        ],
        (studies ?? []).map((study) => [
          link(study.accession, study.url),
          study.title,
          list(study.studyTypes),
          study.matchingSamples,
          study.complete,
          study.sampleCount,
          list(study.sharedWith),
          list(study.platforms),
          study.releaseDate,
          list(study.exampleSamples),
        ]),
      ),
      samples ? renderPage('samples', { ...result, shown: samples.length }) : '',
      table(
        [
          'Sample',
          'Title',
          'Source',
          'Organisms',
          'Platform',
          'Studies',
          'Released',
          'File types',
          'SRA experiment',
        ],
        (samples ?? []).map((sample) => [
          link(sample.gsm, sample.url),
          sample.title,
          sample.source,
          list(sample.organisms),
          sample.platform,
          list(sample.studies),
          sample.releaseDate,
          list(sample.fileTypes),
          sample.srx,
        ]),
      ),
    );
    return [{ type: 'text', text }];
  },
});
