/**
 * @fileoverview `ncbigeo_search_studies`: GEO studies by topic, organism, assay, attributes, platform, paper, people, dates, size, or data.
 * @module mcp-server/tools/definitions/search-studies
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import { clean, offsetInput } from '@/mcp-server/tools/inputs.js';
import { Notices, noticeEnrichment, noticeTrailer } from '@/mcp-server/tools/notices.js';
import { filterInputs, readFilters } from '@/mcp-server/tools/search-inputs.js';
import { addSearchNotices, addUnsummarized } from '@/mcp-server/tools/search-notices.js';
import { list, renderQuery, studyFields, toStudyFields } from '@/mcp-server/tools/search-output.js';
import {
  blocks,
  gapsField,
  link,
  nextOffset,
  pageFields,
  renderGaps,
  renderPage,
  table,
} from '@/mcp-server/tools/shared-output.js';
import { cell, DATA_NOTICE, dataNoticeField, quoted } from '@/mcp-server/tools/submitter-text.js';
import { buildStudyQuery, queryAsRead, readMisses } from '@/services/entrez/query-builder.js';
import { resolveStudyTypes } from '@/services/entrez/study-types.js';
import type { EntrezSummary, Gap } from '@/services/ncbi/types.js';
import { type EntrezService, getServices } from '@/services/services.js';

const ORDER = 'newest release first' as const;

const studyLimit = countLimit({
  field: 'limit',
  default: 20,
  cap: 500,
  description: 'Studies to return.',
});

const foundStudy = z
  .object({
    ...studyFields,
    summary: z
      .string()
      .optional()
      .describe("The submitter's summary, with include_summary. Absent when the study has none."),
    organisms: z.array(z.string()).describe('Scientific names of the organisms studied.'),
    pmids: z.array(z.string()).describe('PubMed IDs of its papers. Empty when none is linked.'),
    bioproject: z.string().optional().describe('BioProject accession.'),
    fileTypes: z.array(z.string()).describe('Extensions of the files deposited with the study.'),
    hasGeo2r: z
      .boolean()
      .describe(
        'Whether GEO offers GEO2R for it. true: ncbigeo_get_expression can read values for at least part of the study. false settles nothing: ncbigeo_get_study says which values can be read.',
      ),
    curatedDataSets: z
      .array(z.string())
      .describe('DataSets (GDS) in which GEO staff grouped its samples.'),
  })
  .describe('One study.');

type FoundStudy = z.infer<typeof foundStudy>;

const publicationField = z
  .object({
    pmid: z
      .string()
      .optional()
      .describe('PubMed ID. Absent when PubMed has no record of the PMCID or DOI given.'),
    pmcid: z
      .string()
      .optional()
      .describe(
        'The PMCID given or found for a paper without linked studies, without a version: PMC1929138.',
      ),
    namedStudies: z
      .array(z.string())
      .optional()
      .describe(
        'Distinct GSE accessions mentioned in the PMC full text, before filters. Empty when none appear, absent when the text was not read.',
      ),
    doi: z.string().optional().describe('The DOI, when that was given.'),
    studyCount: z
      .number()
      .int()
      .optional()
      .describe(
        'Studies GEO links to the paper, before the other filters. Absent without a pmid, since the links cannot be read.',
      ),
  })
  .describe('The paper that publication named.');

function toPublication({
  accessions,
  ...ids
}: Awaited<ReturnType<EntrezService['studiesForPaper']>>): z.infer<typeof publicationField> {
  return { ...ids, ...(ids.pmid && { studyCount: accessions.length }) };
}

/**
 * Whether a study is a SuperSeries that has samples. GEO puts this sentence before the submitter's summary of a
 * SuperSeries, and NCBI's search record has no other mark of one. A few list no samples, and neither do their parts:
 * their record has no sample count.
 */
const repeatsSamples = ({ summary = '', sampleCount }: EntrezSummary) =>
  sampleCount !== undefined && summary.startsWith('This SuperSeries is composed of the ');

export const searchStudiesTool = tool('ncbigeo_search_studies', {
  description:
    "Find GEO studies by topic, organism, assay, sample attributes, platform, paper, author, institute, dates, size, or available data. Pass at least one filter. Results come newest release first. Attribute filters match the submitter's exact wording, so a miss often means a different spelling: put the word in query instead. GEO has no index of which studies measured or changed a gene. Search by condition, then read the gene with ncbigeo_get_expression.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    {
      reason: 'no_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No search filter was given',
      recovery:
        'Pass at least one filter, such as query, organism, study_type, attributes, or publication.',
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
      reason: 'invalid_publication',
      code: JsonRpcErrorCode.ValidationError,
      when: 'publication is not the PMID, PMCID, or DOI of one paper, alone or in a URL',
      recovery:
        "Pass a PMID such as 34022129, a PMCID such as PMC8126605, or a DOI, or put the paper's title words in query.",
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
      when: 'The lower end of a date or size range is above the upper end',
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
      recovery: 'Repeat the same call, with a lower limit if it times out again.',
      thrownBy: 'service',
    },
  ],

  input: z.object({
    ...filterInputs,
    attributes: filterInputs.attributes.describe(
      'Sample attributes the study must have; every entry must hold, each for any of its samples. For samples that have them all, use ncbigeo_search_samples. Example: [{"names": ["Sex", "gender"], "values": ["female", "F"]}]',
    ),
    publication: z
      .string()
      .optional()
      .describe(
        'Keep only the studies GEO links to one paper: its PMID, PMCID, or DOI, alone or in a PubMed, PubMed Central, Europe PMC, or doi.org URL. Other filters still apply. If GEO links none, publication.namedStudies lists mentions in available PMC full text.',
      ),
    author: z
      .string()
      .optional()
      .describe('A contributor of the study, best as family name and initials: Smith JA.'),
    institute: z
      .string()
      .optional()
      .describe(
        'The submitter\'s institute, as its whole name is written on GEO: "Icahn School of Medicine at Mount Sinai". For part of a name, use query.',
      ),
    min_samples: z.number().int().min(0).optional().describe('Fewest samples in the study.'),
    max_samples: z.number().int().min(0).optional().describe('Most samples in the study.'),
    data: z
      .union([
        z.literal(''),
        z.enum(['any', 'standard_matrix', 'ncbi_counts']).describe('A kind of data.'),
      ])
      .default('any')
      .describe(
        'Data the study must have. standard_matrix: ncbigeo_get_expression can read values for at least part of it, by the marks GEO sets. A few studies with values lack them, mostly SNP arrays and SAGE. ncbi_counts: human RNA-seq with counts that NCBI computed.',
      ),
    include_summary: z
      .boolean()
      .default(false)
      .describe("Return each study's summary, about 2 KB a study."),
    limit: studyLimit.schema,
    offset: offsetInput,
  }),

  output: z.object({
    studies: z.array(foundStudy).describe('Matching studies, newest release first.'),
    total: z
      .number()
      .int()
      .describe('Studies that match. 0 when no search ran; the notice says why.'),
    ...pageFields,
    order: z.literal(ORDER).describe('How studies are sorted.'),
    queryAsRead: z
      .string()
      .optional()
      .describe(
        'The search as Entrez read it, with the synonyms it added. Absent when no search ran, because GEO links no study to the paper.',
      ),
    studyTypesApplied: z
      .array(z.string())
      .describe('The GEO types study_type was read as; any one matches. Empty without study_type.'),
    publication: publicationField.optional(),
    gaps: gapsField
      .optional()
      .describe('Parts of the PMC lookup that failed. Absent when none failed.'),
    dataNotice: dataNoticeField,
  }),

  enrichment: noticeEnrichment,
  enrichmentTrailer: noticeTrailer,

  async handler(input, ctx) {
    const { entrez } = getServices();
    const notices = new Notices();
    const studyType = clean(input.study_type);
    const studyTypes = studyType === undefined ? undefined : resolveStudyTypes(studyType);
    const data = input.data === 'any' || input.data === '' ? undefined : input.data;
    const filters = {
      ...readFilters(input),
      author: clean(input.author),
      institute: clean(input.institute),
      minSamples: input.min_samples,
      maxSamples: input.max_samples,
      studyTypes,
      data,
    };
    const publication = clean(input.publication);
    if (!publication && Object.values(filters).every((value) => value === undefined)) {
      throw ctx.fail('no_filter', 'No filter was given, so there is nothing to search for.');
    }
    const limit = studyLimit.apply(input.limit, notices);
    const { offset } = input;

    const [platform, paper] = await Promise.all([
      filters.platform ? entrez.platform(filters.platform, filters.organism, ctx) : undefined,
      publication ? entrez.studiesForPaper(publication, ctx) : undefined,
    ]);
    const answer = {
      offset,
      order: ORDER,
      studyTypesApplied: [...(studyTypes ?? [])],
      ...(paper && { publication: toPublication(paper) }),
      dataNotice: DATA_NOTICE,
    };
    if (paper?.accessions.length === 0) {
      const gaps: Gap[] = [];
      const mentions = paper.pmid
        ? await entrez.namedStudies({ ...paper, pmid: paper.pmid }, gaps, ctx)
        : {};
      if (!paper.pmid) {
        notices.add(
          `PubMed has no record of this ${paper.pmcid ? 'PMCID' : 'DOI'}, so GEO's links to the paper cannot be read. Search the title words or an author.`,
        );
      } else if (mentions.namedStudies?.length) {
        notices.add(
          'No GEO study lists this paper. Open accessions from publication.namedStudies with ncbigeo_get_study. These mentions may refer to reused data. Compare authors, titles and dates before attributing the deposit.',
        );
      } else {
        notices.add('No GEO study lists this paper.');
        notices.add(
          mentions.namedStudies
            ? 'The PMC full text names no GSE accession.'
            : 'PubMed Central full text could not be read, so mentions are unknown.',
        );
        notices.add('Search the title words or an author.');
      }
      notices.write(ctx);
      return {
        ...answer,
        publication: { ...answer.publication, ...mentions },
        ...(gaps.length > 0 && { gaps }),
        studies: [],
        total: 0,
      };
    }

    const searched = { ...filters, platform, studies: paper?.accessions };
    const query = buildStudyQuery(searched);
    const found = await entrez.search(query.term, { offset, limit }, ctx);
    const { total, uids } = found;
    const summaries = await entrez.summaries(uids, ctx);

    addSearchNotices(notices, {
      kind: 'study',
      filters: searched,
      query,
      misses: readMisses(query, found),
      paperStudies: paper?.accessions,
      total,
    });
    const superSeries = [...summaries.values()].filter(repeatsSamples);
    if (superSeries.length > 0) {
      const names = superSeries.map(({ accession }) => accession).join(', ');
      const what =
        superSeries.length === 1
          ? 'is a SuperSeries, which repeats'
          : 'are SuperSeries, each of which repeats';
      notices.add(
        `${names} ${what} the samples of its parts. The parts can be results too, so do not count both.`,
      );
    } else if (paper && total > 1) {
      notices.add(
        'These studies share a paper. One may be a SuperSeries that repeats the others: check with ncbigeo_get_study before counting samples across them.',
      );
    }
    if (total > 0 && offset >= total) {
      notices.add(`offset ${offset} is past the end: total is ${total}.`);
    }
    addUnsummarized(notices, uids.length, summaries.size);
    notices.write(ctx);

    return {
      ...answer,
      studies: Array.from(summaries.values(), (study): FoundStudy => {
        const { summary, organisms, pmids, bioproject, fileTypes, geo2r, curatedDataSets } = study;
        return {
          ...toStudyFields(study),
          ...(input.include_summary && summary && { summary }),
          organisms,
          pmids,
          ...(bioproject && { bioproject }),
          fileTypes,
          hasGeo2r: geo2r,
          curatedDataSets,
        };
      }),
      total,
      ...nextOffset(offset, uids.length, total),
      queryAsRead: queryAsRead(query, found),
    };
  },

  format: (output) => {
    const { studies, publication, studyTypesApplied, dataNotice } = output;
    const { pmid, pmcid, doi, studyCount } = publication ?? {};
    const paper = [
      pmid === undefined
        ? `no PMID, since PubMed lacks the ${pmcid ? 'PMCID' : 'DOI'}`
        : `PMID ${pmid}`,
      ...(pmcid === undefined ? [] : [`PMCID ${pmcid}`]),
      ...(doi === undefined ? [] : [`DOI ${cell(doi)}`]),
      studyCount === undefined
        ? 'linked studies unknown'
        : `studies GEO links to it: ${studyCount}`,
    ];
    const text = blocks(
      dataNotice,
      `${renderPage('studies', { ...output, shown: studies.length })} Order: ${output.order}.`,
      output.queryAsRead === undefined ? '' : renderQuery(output.queryAsRead),
      `Study types applied: ${list(studyTypesApplied)}`,
      publication ? `Paper: ${paper.join(', ')}` : '',
      publication?.namedStudies ? `PMC mentions: ${list(publication.namedStudies)}` : '',
      renderGaps(output.gaps ?? []),
      table(
        [
          'Study',
          'Title',
          'Study types',
          'Organisms',
          'Samples',
          'Released',
          'Platforms',
          'PMIDs',
          'BioProject',
          'File types',
          'GEO2R',
          'Curated DataSets',
        ],
        studies.map((study) => [
          link(study.accession, study.url),
          study.title,
          list(study.studyTypes),
          list(study.organisms),
          study.sampleCount,
          study.releaseDate,
          list(study.platforms),
          list(study.pmids),
          study.bioproject,
          list(study.fileTypes),
          study.hasGeo2r,
          list(study.curatedDataSets),
        ]),
      ),
      ...studies.flatMap(({ accession, summary }) =>
        summary === undefined ? [] : [`**Summary of ${accession}**`, quoted(summary)],
      ),
    );
    return [{ type: 'text', text }];
  },
});
