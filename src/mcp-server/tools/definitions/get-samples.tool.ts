/**
 * @fileoverview `ncbigeo_get_samples`: the sample sheet of a study or of a list of samples, and how each attribute varies.
 * @module mcp-server/tools/definitions/get-samples
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import {
  canvasIdInput,
  clean,
  cleanWhere,
  offsetInput,
  whereInput,
} from '@/mcp-server/tools/inputs.js';
import { noMatchNotice } from '@/mcp-server/tools/no-match.js';
import { explainNoSamples } from '@/mcp-server/tools/no-samples.js';
import { Notices, noticeEnrichment, noticeTrailer } from '@/mcp-server/tools/notices.js';
import { renderSamples } from '@/mcp-server/tools/sample-format.js';
import { SAMPLE_PARTS, samplesOutput, toRow } from '@/mcp-server/tools/sample-rows.js';
import { withRuns } from '@/mcp-server/tools/sample-runs.js';
import { nextOffset } from '@/mcp-server/tools/shared-output.js';
import { readSheet } from '@/mcp-server/tools/sheet-lookup.js';
import { distinctGaps } from '@/mcp-server/tools/study-matrices.js';
import { DATA_NOTICE } from '@/mcp-server/tools/submitter-text.js';
import { chooseAttributes } from '@/services/geo/attributes.js';
import { requireAccession } from '@/services/ncbi/accession.js';
import type { SampleSheet, Staged, UnavailableSample, Where } from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';

const rowLimit = countLimit({
  field: 'limit',
  default: 50,
  cap: 1_000,
  description: 'Samples to return.',
});

const valueLimit = countLimit({
  field: 'value_limit',
  default: 20,
  cap: 1_000,
  description: 'Distinct values to list for each attribute, the most common first.',
});

/** What the caller narrowed the sheet with. */
interface Narrowing {
  asked: readonly string[];
  contains: string | undefined;
  study: string | undefined;
  where: readonly Where[];
}

/** Which part of the call left no sample over, of a study that lists some or of a list of samples. */
function whyNoneMatched(
  sheet: SampleSheet,
  unavailable: readonly UnavailableSample[],
  { study, asked, where, contains }: Narrowing,
): string {
  const { sheets } = getServices();
  if (sheet.samples.length === 0) return 'No sample could be read. unavailable says why.';
  const isRead = sheets.select(sheet, { samples: [...asked] }).length > 0;
  if (asked.length > 0 && !isRead) {
    if (unavailable.some(({ state }) => state === 'unknown')) {
      return 'None of these samples could be read. unavailable and gaps say why.';
    }
    return `${study} lists none of these samples. unavailable says what GEO has on them.`;
  }
  const isUnheard = contains !== undefined && sheets.select(sheet, { contains }).length === 0;
  if (!isUnheard) return noMatchNotice(sheet, where);
  return `No title, source, or description contains "${contains}".`;
}

export const getSamplesTool = tool('ncbigeo_get_samples', {
  description:
    'Get the sample sheet of a study, or of a list of GSM accessions: one row per sample with every attribute the submitter gave, or those named in attributes, plus how each one varies. Pass study, samples, or both. In a two-channel array study, attribute keys start with ch1: or ch2:, and which channel is the reference differs by study. Group labels are sometimes only in titles.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    {
      reason: 'no_target',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Neither study nor samples is given',
      recovery: 'Pass study with a GSE accession, or samples with GSM accessions.',
    },
    {
      reason: 'unknown_attribute',
      code: JsonRpcErrorCode.ValidationError,
      when: 'where or attributes names a key the sheet lacks',
      recovery: 'Use an attribute key from the message.',
      thrownBy: 'service',
    },
    {
      reason: 'ambiguous_attribute',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A name fits several keys: both channels of a two-channel study have it, or the keys differ only in accents or typographic signs',
      recovery:
        'Use one of the keys in the message as it stands there, starting with ch1: or ch2: in a two-channel study.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_accession',
      code: JsonRpcErrorCode.ValidationError,
      when: 'study is not a GSE accession, or samples holds something else than GSM accessions',
      recovery: 'Pass a GSE in study, such as GSE164073, and GSMs in samples, such as GSM4996084.',
      thrownBy: 'service',
    },
    {
      reason: 'accession_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'GEO has no such study',
      recovery: 'Check the digits, or find the study with ncbigeo_search_studies.',
      thrownBy: 'service',
    },
    {
      reason: 'accession_private',
      code: JsonRpcErrorCode.NotFound,
      when: 'Not released yet',
      recovery:
        'GEO releases this record on the date in the message. Use ncbigeo_search_studies to find related public studies.',
      thrownBy: 'service',
    },
    {
      reason: 'accession_deleted',
      code: JsonRpcErrorCode.NotFound,
      when: 'Deleted by GEO staff',
      recovery:
        "GEO deleted this record on the date in the message. Search for a replacement with ncbigeo_search_studies, using the paper's PMID if you have it.",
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
      recovery: 'Repeat the same call. If it times out again, pass fewer accessions in samples.',
      thrownBy: 'service',
    },
    {
      reason: 'canvas_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'This deployment has no SQL tables',
      recovery:
        'This deployment has no SQL tables. Call again without stage and page the results instead.',
      thrownBy: 'service',
    },
    {
      reason: 'canvas_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'Unknown or expired canvas ID',
      recovery: 'Repeat the call that staged the data without canvas_id to get a new canvas.',
      thrownBy: 'service',
    },
    {
      reason: 'canvas_capacity_exhausted',
      code: JsonRpcErrorCode.RateLimited,
      when: 'No room for a new canvas, and every one was used in the last 10 minutes',
      retryable: true,
      recovery: 'Pass a canvas_id you already hold, or call again without stage.',
      thrownBy: 'service',
    },
  ],

  input: z.object({
    study: z
      .string()
      .optional()
      .describe('Study accession (GSE), from ncbigeo_search_studies. Required without samples.'),
    samples: z
      .array(z.string())
      .max(1000)
      .optional()
      .describe(
        'Sample accessions (GSM), from any studies, or some of study. Without study the first 500 are read, from up to 100 studies.',
      ),
    where: whereInput,
    contains: z
      .string()
      .optional()
      .describe(
        'Keep samples with this text in the title, source, or description, ignoring case and accents.',
      ),
    attributes: z
      .array(z.string())
      .optional()
      .describe(
        'Attribute keys to return for each sample and in attributes[], in this order, from attributes[] in ncbigeo_get_study. Default: every attribute. where and stage still cover every one.',
      ),
    include: z
      .array(
        z
          .union([z.literal(''), z.enum(SAMPLE_PARTS).describe('One part.')])
          .describe('A part to add.'),
      )
      .optional()
      .describe(
        "Parts to add to each sample. protocols: how it was grown, treated, and prepared. processing: how its data was processed, and the distinct notes of all samples. files: URLs of the sample's own files. identifiers: its BioSample, its SRA experiment (SRX), and the runs (SRR) that hold the raw reads.",
      ),
    value_limit: valueLimit.schema,
    limit: rowLimit.schema,
    offset: offsetInput,
    stage: z
      .boolean()
      .default(false)
      .describe(
        'Load every matched sample into a SQL table, one column per attribute. limit and offset do not narrow it.',
      ),
    canvas_id: canvasIdInput,
  }),

  output: samplesOutput,
  enrichment: noticeEnrichment,
  enrichmentTrailer: noticeTrailer,

  async handler(input, ctx) {
    const notices = new Notices();
    const { sheets, staging } = getServices();
    const studyInput = clean(input.study);
    const study = studyInput && requireAccession(studyInput, 'GSE').id;
    const asked = [
      ...new Set((clean(input.samples) ?? []).map((gsm) => requireAccession(gsm, 'GSM').id)),
    ];
    if (!study && asked.length === 0) {
      throw ctx.fail('no_target', 'Neither study nor samples was given.');
    }
    const where = cleanWhere(input.where);
    const contains = clean(input.contains);
    const include = new Set(input.include?.filter((part) => part !== ''));
    const limit = rowLimit.apply(input.limit, notices);
    const valuesListed = valueLimit.apply(input.value_limit, notices);
    const canvasId = clean(input.canvas_id);
    if (canvasId && !input.stage) notices.add('canvas_id was not used, since stage is not true.');
    const target = input.stage ? await staging.open(canvasId, ctx) : undefined;

    const { sheet, unavailable, deferred, gaps } = await readSheet(study, asked, ctx);
    // A sheet without samples has no attributes, so any filter would fail on its key.
    const matched =
      sheet.samples.length > 0
        ? sheets.select(sheet, {
            where,
            ...(contains !== undefined && { contains }),
            ...(asked.length > 0 && { samples: asked }),
          })
        : [];
    const summaries = sheets.summarize(sheet, matched, valuesListed);
    const attributes = chooseAttributes(
      summaries,
      sheet.samples.length > 0 ? clean(input.attributes) : undefined,
    );
    const page = matched.slice(input.offset, input.offset + limit);

    if (deferred.length > 0) {
      const samples = deferred.length === 1 ? '1 sample was' : `${deferred.length} samples were`;
      notices.add(`${samples} not read in this call. Pass deferred as samples in the next one.`);
    }
    if (matched.length === 0) {
      if (study && sheet.samples.length === 0) {
        notices.add(await explainNoSamples(study, gaps, ctx));
        if (unavailable.some(({ state }) => state === 'not_in_study')) {
          notices.add('Leave study out to read samples of other studies.');
        }
      } else {
        notices.add(whyNoneMatched(sheet, unavailable, { study, asked, where, contains }));
      }
      if (target) notices.add('Nothing was staged.');
    } else if (page.length === 0) {
      notices.add(`offset ${input.offset} is past the last of ${matched.length} matched samples.`);
    }
    // Samples picked by an attribute's value are alike because the caller asked for that.
    const isPicked = where.length > 0;
    if (!isPicked && matched.length > 1 && !summaries.some(({ varies }) => varies)) {
      notices.add('No attribute separates these samples. Compare their titles and descriptions.');
    }

    let staged: Staged | undefined;
    if (target && matched.length > 0) {
      // Only a study's whole sheet may have the study's own table name, so anything less is passed as a list.
      const isWhole = asked.length + where.length === 0 && !contains && sheet.gaps.length === 0;
      await staging.samples(sheet, isWhole ? undefined : matched, target, ctx);
      staged = await staging.finish(target, ctx);
    }
    const rows = page.map((sample) => toRow(sample, attributes, include));
    const { samples, gaps: runGaps } = await withRuns(rows, notices, ctx);
    notices.write(ctx);

    return {
      studies: sheet.studies,
      sampleCount: sheet.samples.length,
      matched: matched.length,
      twoChannel: sheet.twoChannel,
      samples,
      attributes,
      ...(include.has('processing') && { dataProcessing: sheets.processing(matched) }),
      sources: sheet.sources,
      unavailable,
      deferred,
      offset: input.offset,
      ...nextOffset(input.offset, page.length, matched.length),
      ...(staged && { staged }),
      gaps: distinctGaps([...gaps, ...runGaps]),
      dataNotice: DATA_NOTICE,
    };
  },

  format: (output) => [{ type: 'text', text: renderSamples(output) }],
});
