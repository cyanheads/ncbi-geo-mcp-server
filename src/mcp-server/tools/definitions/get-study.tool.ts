/**
 * @fileoverview `ncbigeo_get_study`: one study's record, what its samples vary by, and what data can be read.
 * @module mcp-server/tools/definitions/get-study
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import { Notices, noticeEnrichment, noticeTrailer } from '@/mcp-server/tools/notices.js';
import { renderStudy } from '@/mcp-server/tools/study-format.js';
import { findStudy } from '@/mcp-server/tools/study-lookup.js';
import { distinctGaps } from '@/mcp-server/tools/study-matrices.js';
import { studyOutput } from '@/mcp-server/tools/study-output.js';
import { describeStudy } from '@/mcp-server/tools/study-overview.js';
import { DATA_NOTICE } from '@/mcp-server/tools/submitter-text.js';

const valueLimit = countLimit({
  field: 'value_limit',
  default: 20,
  cap: 1_000,
  description: 'Distinct values to list for each attribute, the most common first.',
});

export const getStudyTool = tool('ncbigeo_get_study', {
  description:
    'Get one GEO study: its record, what its samples vary by, and which data can be read. Takes a GSE accession; a GSM or GDS resolves to its study. When GEO lists no PMID, namedInArticles shows PubMed Central mentions. Reports when a record is private (with its release date), deleted (with the date), or does not exist.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    {
      reason: 'invalid_accession',
      code: JsonRpcErrorCode.ValidationError,
      when: 'study is not a GSE, GSM, or GDS accession',
      recovery:
        'Pass an accession such as GSE164073 or GSM4996084. Use ncbigeo_search_studies to find one by topic or paper.',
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
        'Repeat the same call. If it times out again, list the files with ncbigeo_list_files.',
      thrownBy: 'service',
    },
  ],

  input: z.object({
    study: z
      .string()
      .describe(
        'Study accession (GSE), from ncbigeo_search_studies or a paper. A sample (GSM) or a DataSet (GDS) stands for the study it belongs to.',
      ),
    value_limit: valueLimit.schema,
  }),

  output: studyOutput,
  enrichment: noticeEnrichment,
  enrichmentTrailer: noticeTrailer,

  async handler(input, ctx) {
    const notices = new Notices();
    const limit = valueLimit.apply(input.value_limit, notices);
    const found = await findStudy(input.study, notices, ctx);
    if (found.outcome !== 'found') {
      notices.write(ctx);
      return { ...found, truncated: false, dataNotice: DATA_NOTICE };
    }

    const gaps = [...found.gaps];
    const parts = await describeStudy(found.record, limit, gaps, notices, ctx);
    notices.write(ctx);
    return {
      outcome: found.outcome,
      ...parts,
      gaps: distinctGaps(gaps),
      dataNotice: DATA_NOTICE,
    };
  },

  format: (output) => [{ type: 'text', text: renderStudy(output) }],
});
