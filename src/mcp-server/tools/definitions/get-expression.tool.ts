/**
 * @fileoverview `ncbigeo_get_expression`: values and group statistics for genes in a study's matrices, or the matrices as SQL tables.
 * @module mcp-server/tools/definitions/get-expression
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import { renderExpression } from '@/mcp-server/tools/expression-format.js';
import {
  describeMatrix,
  readMatrices,
  unknownFeatures,
  withRowIds,
} from '@/mcp-server/tools/expression-matrix.js';
import {
  addMatrixNotices,
  addSampleNotices,
  addSpellingNotices,
} from '@/mcp-server/tools/expression-notices.js';
import { type ExpressionOutput, expressionOutput } from '@/mcp-server/tools/expression-output.js';
import { lookUpGenes } from '@/mcp-server/tools/gene-rows.js';
import {
  canvasIdInput,
  clean,
  cleanWhere,
  offsetInput,
  whereInput,
} from '@/mcp-server/tools/inputs.js';
import { noMatchNotice } from '@/mcp-server/tools/no-match.js';
import { describeEmptySheet } from '@/mcp-server/tools/no-samples.js';
import { Notices, noticeEnrichment, noticeTrailer } from '@/mcp-server/tools/notices.js';
import {
  groupByAttributes,
  listedGroups,
  problemInGroups,
  readGroups,
} from '@/mcp-server/tools/sample-groups.js';
import {
  assignSamples,
  chooseMatrices,
  distinctGaps,
  findAlternative,
  gapInMatrices,
  notInStudy,
  openStudy,
  VALUE_TYPES,
} from '@/mcp-server/tools/study-matrices.js';
import { DATA_NOTICE } from '@/mcp-server/tools/submitter-text.js';
import { chooseAttributes } from '@/services/geo/attributes.js';
import { requireAccession } from '@/services/ncbi/accession.js';
import { getServices } from '@/services/services.js';

const MAX_GROUPS = 100;

const featureLimit = countLimit({
  field: 'limit',
  default: 25,
  cap: 100,
  description: 'Rows to return from each matrix.',
});

const sampleLimit = countLimit({
  field: 'sample_limit',
  default: 50,
  cap: 500,
  description: 'Samples to return values for. Statistics cover every selected sample regardless.',
});

const NO_MATRIX = 'This study has no matrix with values.';

const unique = (values: readonly string[]) => [...new Set(values)];

export const getExpressionTool = tool('ncbigeo_get_expression', {
  description:
    "Read values for genes, or for microRNAs on a microRNA array, across a study's samples, or load the matrix for SQL. Reads NCBI's RNA-seq counts (human) or the study's Series Matrix (arrays). Pass study and at least one of genes, features, or stage. Set group_by to get statistics per group. Every probe of a gene is returned separately. Series Matrix values are whatever the submitter deposited, often logged: read columnDefinitions and dataProcessing before comparing. In a two-channel array a value is a ratio, and columnDefinitions says of which channel over which. When a study has neither source, the result lists the submitter's tables for ncbigeo_read_file.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    {
      reason: 'nothing_requested',
      code: JsonRpcErrorCode.ValidationError,
      when: 'None of genes, features, and stage is given',
      recovery: 'Pass genes or features to read values, or stage: true to load the matrix for SQL.',
    },
    {
      reason: 'sample_not_in_study',
      code: JsonRpcErrorCode.ValidationError,
      when: 'samples or groups names a GSM the study does not list',
      recovery: 'Remove the accessions in the message, or look them up with ncbigeo_get_samples.',
    },
    {
      reason: 'invalid_groups',
      code: JsonRpcErrorCode.ValidationError,
      when: 'group_by is used with groups, a sample is in two groups, or a group lacks a name or samples',
      recovery:
        'Use group_by or groups, not both. Give each group a name and at least one sample, and list each sample once.',
    },
    {
      reason: 'too_many_groups',
      code: JsonRpcErrorCode.ValidationError,
      when: 'group_by gives more than 100 groups',
      recovery: 'Pass groups with your own ranges, or stage: true and group in SQL.',
    },
    {
      reason: 'platform_not_in_study',
      code: JsonRpcErrorCode.ValidationError,
      when: 'platform is not one of the study',
      recovery: 'Use a platform from the message.',
    },
    {
      reason: 'stage_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The selection is over 40 million values or 8,000 samples',
      recovery:
        'Narrow the load with genes, where, or samples, or download the file from the URL in the message.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_attribute',
      code: JsonRpcErrorCode.ValidationError,
      when: 'where, group_by, or attributes names a key the study lacks',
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
      when: 'A value is not a GEO accession of the kind the input takes',
      recovery:
        'Pass the kind the message names: study takes a GSE, samples and groups take GSMs, and platform takes a GPL from ncbigeo_get_study. That tool also finds the study of a GSM.',
      thrownBy: 'service',
    },
    {
      reason: 'accession_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'GEO has no such record',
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
        'Repeat the same call, since NCBI is often slow for only a moment. If that fails too, download the matrix from the url ncbigeo_get_study gives.',
      thrownBy: 'service',
    },
    {
      reason: 'canvas_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'This deployment has no SQL tables',
      recovery:
        'This deployment has no SQL tables. Call again without stage, and name the rows to read in genes or features.',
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
    study: z.string().describe('Study accession (GSE), from ncbigeo_search_studies.'),
    genes: z
      .array(z.string())
      .max(500)
      .optional()
      .describe(
        'Up to 500 symbols, aliases, locus tags, NCBI Gene IDs, Ensembl gene IDs or systematic IDs such as Os01g0884300, FBgn0004837 and WBGene00006789. On arrays an Ensembl remapping or _PAR_Y suffix selects only that copy. A number is always a Gene ID. On microRNA arrays also mature microRNAs, by whole miRBase name or accession: hsa-miR-21-5p, MIMAT0000076. A name without a strand, hsa-miR-21, finds the rows of its gene where no row has that name. hsa-mir-21, with a lower-case r, is the stem-loop and is looked up as its gene; microRNAs on each row says what the row measures.',
      ),
    features: z
      .array(z.string())
      .max(500)
      .optional()
      .describe(
        'Up to 500 row IDs exactly as the matrix writes them, such as the probe ID 201746_at. A featureId from an earlier call works. When no row has the ID, featureIdExamples shows how the matrix writes them.',
      ),
    values: z
      .union([z.literal(''), z.enum(VALUE_TYPES).describe('A kind of value.')])
      .optional()
      .describe(
        "Kind of value. tpm, fpkm, and raw_count are NCBI's. submitter is the value in GEO's Series Matrix, not a table the submitter deposited as a file: ncbigeo_read_file reads those. Default: tpm where NCBI has counts, submitter for array platforms.",
      ),
    platform: z
      .string()
      .optional()
      .describe(
        'One platform (GPL) of the study, from ncbigeo_get_study. Default: every platform with values.',
      ),
    samples: z
      .array(z.string())
      .max(1000)
      .optional()
      .describe('Use only these samples (GSM) of the study, from ncbigeo_get_samples.'),
    where: whereInput,
    group_by: z
      .array(z.string())
      .max(3)
      .optional()
      .describe(
        'Attribute keys to group samples by, from attributes[] in ncbigeo_get_study or ncbigeo_get_samples. Several keys cross, as in tissue by infection. Values that differ only in accents, spacing, or typographic signs are one group. Letter case keeps values apart, since GG, Gg, and gg are genotypes.',
      ),
    groups: z
      .array(
        z
          .object({
            name: z.string().describe('Name for the group.'),
            samples: z.array(z.string()).describe('Its samples (GSM).'),
          })
          .describe('One group.'),
      )
      .max(50)
      .optional()
      .describe(
        'Your own groups instead of group_by, for groups that only sample titles name. Example: [{"name": "mock", "samples": ["GSM4996084", "GSM4996085"]}]',
      ),
    attributes: z
      .array(z.string())
      .optional()
      .describe(
        'Attribute keys to return for each sample and in commonAttributes, in this order, from attributes[] in ncbigeo_get_study or ncbigeo_get_samples. Default: every attribute. where, group_by, and stage still cover every one.',
      ),
    include_values: z
      .boolean()
      .optional()
      .describe('Return each sample and its values. Default: true, or false once grouped.'),
    limit: featureLimit.schema,
    offset: offsetInput.describe(
      'Rows of each matrix to skip. Pass nextOffset from the previous page.',
    ),
    sample_limit: sampleLimit.schema,
    sample_offset: offsetInput.describe(
      'Samples to skip. Pass nextSampleOffset from the previous page.',
    ),
    stage: z
      .boolean()
      .default(false)
      .describe(
        'Load the selected samples into SQL tables: the rows of genes and features, or every row when neither is given.',
      ),
    canvas_id: canvasIdInput,
  }),

  output: expressionOutput,
  enrichment: noticeEnrichment,
  enrichmentTrailer: noticeTrailer,

  async handler(input, ctx) {
    const notices = new Notices();
    const { sheets, staging } = getServices();
    const study = requireAccession(input.study, 'GSE').id;
    const genes = unique((clean(input.genes) ?? []).map((gene) => gene.trim()));
    const features = unique(clean(input.features) ?? []);
    const isAsked = genes.length + features.length > 0;
    if (!isAsked && !input.stage) {
      throw ctx.fail('nothing_requested', 'No genes, features, or stage were given.');
    }

    const values = input.values || undefined;
    const platformInput = clean(input.platform);
    const platform = platformInput && requireAccession(platformInput, 'GPL').id;
    const wanted = clean(input.samples)?.map((gsm) => requireAccession(gsm, 'GSM').id);
    const where = cleanWhere(input.where);
    const groupBy = clean(input.group_by);
    const listed = readGroups(input.groups);
    const problem =
      groupBy && listed.length > 0
        ? 'Both group_by and groups were given.'
        : problemInGroups(listed);
    if (problem) throw ctx.fail('invalid_groups', problem);

    const limit = featureLimit.apply(input.limit, notices);
    const samplesShown = sampleLimit.apply(input.sample_limit, notices);
    const canvasId = clean(input.canvas_id);
    if (canvasId && !input.stage) notices.add('canvas_id was not used, since stage is not true.');
    const target = input.stage ? await staging.open(canvasId, ctx) : undefined;

    const { sheet, matrices: located, geo2rUrl, gaps } = await openStudy(study, ctx);
    const valuesAvailable = VALUE_TYPES.filter((kind) =>
      located.some(({ valueType }) => valueType === kind),
    );
    type Answer = Partial<ExpressionOutput> & Pick<ExpressionOutput, 'available'>;
    const answer = (parts: Answer): ExpressionOutput => {
      if (target && !parts.staged) notices.add('Nothing was staged.');
      notices.write(ctx);
      return {
        study,
        valuesAvailable,
        matrices: [],
        unresolved: [],
        ...(geo2rUrl && { geo2rUrl }),
        ...parts,
        gaps: distinctGaps(gaps),
        dataNotice: DATA_NOTICE,
      };
    };

    // Without samples no attribute, platform, or sample asked for can be in the study.
    if (sheet.samples.length === 0) {
      const about = `${await describeEmptySheet(study, gaps, ctx)} ${NO_MATRIX}`;
      return answer({ available: false, ...(await findAlternative(study, about, gaps, ctx)) });
    }
    if (platform && (await notInStudy(study, sheet, [platform], ctx)).length > 0) {
      throw ctx.fail(
        'platform_not_in_study',
        `${study} does not use ${platform}. Its platforms: ${sheet.platforms.join(', ')}.`,
      );
    }
    const named = unique([...(wanted ?? []), ...listed.flatMap(({ samples }) => samples)]);
    const foreign = await notInStudy(study, sheet, named, ctx);
    if (foreign.length > 0) {
      const list = foreign.join(', ');
      throw ctx.fail('sample_not_in_study', `${study} does not list ${list}.`);
    }
    const readable = new Set(sheet.samples.map(({ gsm }) => gsm));
    const unread = named.filter((gsm) => !readable.has(gsm));
    if (unread.length > 0) {
      gaps.push({ part: 'selected samples', reason: `Not read: ${unread.join(', ')}.` });
    }

    const selected = sheets
      .select(sheet, { where, ...(wanted && { samples: wanted }) })
      .filter((sample) => !platform || sample.platform === platform);
    const byAttribute = groupBy && groupByAttributes(sheet, selected, groupBy);
    const groups = byAttribute?.groups ?? (listed.length > 0 ? listedGroups(listed) : undefined);
    // What the answer shows of the samples. A sheet without samples has no attributes, so any name would fail.
    const shownSheet = {
      ...sheet,
      attributes: chooseAttributes(
        sheet.attributes,
        sheet.samples.length > 0 ? clean(input.attributes) : undefined,
      ),
    };
    const chosen = chooseMatrices(located, values);
    if (chosen.length === 0) {
      const unknown = gapInMatrices(gaps, values);
      if (unknown) {
        throw ctx.fail(
          'upstream_unavailable',
          `It is not known whether ${study} has a matrix with these values. ${unknown.reason}`,
          { part: unknown.part },
        );
      }
      const kinds = valuesAvailable.join(', ');
      if (kinds && values !== 'submitter') {
        const guidance = `This study has ${kinds}. Call again with one of those.`;
        return answer({ available: false, guidance });
      }
      const about = kinds
        ? `The Series Matrix has no values. NCBI's counts are there: pass ${kinds} as values.`
        : NO_MATRIX;
      return answer({
        available: false,
        ...(await findAlternative(study, about, gaps, ctx)),
      });
    }

    if (groups && groups.length > MAX_GROUPS) {
      throw ctx.fail(
        'too_many_groups',
        `group_by gives ${groups.length} groups, and one call returns at most ${MAX_GROUPS}.`,
      );
    }

    if (selected.length === 0) {
      notices.add(noMatchNotice(sheet, where));
      const statusReason = 'No sample was selected, so its values were not read.';
      return answer({
        available: true,
        matrices: chosen.map((ref) => ({ ...describeMatrix(ref, [], sheet), statusReason })),
      });
    }

    const assigned = assignSamples(chosen, located, selected);
    if (assigned.size === 0) {
      const platforms = unique(selected.map((sample) => sample.platform)).join(', ');
      const about = `No matrix with these values covers the selected samples, on ${platforms}.`;
      return answer({
        available: false,
        ...(await findAlternative(study, about, gaps, ctx)),
      });
    }

    const organisms = [...assigned.keys()].flatMap((ref) => ref.organisms);
    const [lookups] = await Promise.all([
      lookUpGenes(genes, organisms, { mayFail: features.length > 0, gaps }, ctx),
      target && staging.samples(sheet, undefined, target, ctx),
    ]);
    const request = {
      query: { genes, features },
      lookups,
      sheet: shownSheet,
      groups,
      includeValues: input.include_values ?? !groups,
      limit,
      offset: input.offset,
      sampleLimit: samplesShown,
      sampleOffset: input.sample_offset,
      rawCounts: located.find(({ valueType }) => valueType === 'raw_count'),
      target,
    };
    const answers = await readMatrices(assigned, request, gaps, ctx);

    addSampleNotices(selected, assigned, groups, notices);
    if (byAttribute) addSpellingNotices(byAttribute, notices);
    addMatrixNotices(answers, target !== undefined, notices);
    const staged = target && (await staging.finish(target, ctx));
    const unresolved = [
      ...answers.flatMap((own) => own.unresolved),
      ...unknownFeatures(features, answers),
    ];
    const matrices = answers.map((own) => withRowIds(own, unresolved));
    const isTooLarge = matrices.every(({ status }) => status === 'too_large');
    const alternative =
      isTooLarge &&
      (await findAlternative(
        study,
        'No matrix with these values is small enough to read here.',
        gaps,
        ctx,
      ));
    const end = input.offset + limit;
    const sampleEnd = input.sample_offset + samplesShown;
    const hasMoreRows = matrices.some(({ totalFeatures = 0 }) => totalFeatures > end);
    const hasMoreSamples = matrices.some(
      ({ samples, samplesSelected }) => samples && samplesSelected > sampleEnd,
    );
    return answer({
      available: true,
      matrices,
      ...alternative,
      ...(hasMoreRows && { nextOffset: end }),
      ...(hasMoreSamples && { nextSampleOffset: sampleEnd }),
      unresolved,
      ...(staged && { staged }),
    });
  },

  format: (output) => [{ type: 'text', text: renderExpression(output) }],
});
