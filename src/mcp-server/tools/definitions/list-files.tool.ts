/**
 * @fileoverview `ncbigeo_list_files`: the files of a study or a sample, and which tool reads each.
 * @module mcp-server/tools/definitions/list-files
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import {
  hasAllSubmitterFiles,
  sampleFiles,
  studyFiles,
  withReader,
} from '@/mcp-server/tools/file-listing.js';
import { clean, offsetInput } from '@/mcp-server/tools/inputs.js';
import { Notices, noticeEnrichment, noticeTrailer } from '@/mcp-server/tools/notices.js';
import {
  blocks,
  fileTypeTotalsField,
  gapsField,
  nextOffset,
  pageFields,
  remoteFileField,
  renderFiles,
  renderFileTypeTotals,
  renderGaps,
  renderPage,
  totalFileTypes,
} from '@/mcp-server/tools/shared-output.js';
import { DATA_NOTICE, dataNoticeField } from '@/mcp-server/tools/submitter-text.js';
import { requireAccession } from '@/services/ncbi/accession.js';
import { looseText } from '@/services/ncbi/plain-text.js';
import { fileType } from '@/services/ncbi/static-listing.js';

const fileLimit = countLimit({
  field: 'limit',
  default: 50,
  cap: 3000,
  description: 'Files to return.',
});

export const listFilesTool = tool('ncbigeo_list_files', {
  description:
    "List the files of a study or sample with size, date, type, and download URL, and say which ones ncbigeo_read_file can read. Pass study or sample. Covers submitter files, the members of the raw archive one by one, NCBI's count matrices, and the Series Matrix.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    {
      reason: 'no_target',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Neither study nor sample is given',
      recovery: 'Pass study with a GSE accession, or sample with a GSM accession.',
    },
    {
      reason: 'invalid_accession',
      code: JsonRpcErrorCode.ValidationError,
      when: 'study is not a GSE accession, or sample is not a GSM accession',
      recovery:
        'Pass a GSE accession as study, or a GSM accession as sample. Use ncbigeo_search_studies to find a study by topic or paper.',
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
      recovery: 'Repeat the same call in a minute.',
      thrownBy: 'service',
    },
  ],

  input: z.object({
    study: z
      .string()
      .optional()
      .describe('Study accession (GSE), from ncbigeo_search_studies. Pass this or sample.'),
    sample: z
      .string()
      .optional()
      .describe('Sample accession (GSM), from ncbigeo_get_samples, to list the files of it alone.'),
    level: z
      .union([z.literal(''), z.enum(['study', 'sample', 'all']).describe('Which files.')])
      .default('study')
      .describe(
        "Which files of a study to list. study: the study's own, NCBI's counts, and the Series Matrix. sample: the per-sample files of the raw archive, one by one. all: both. Not used with sample.",
      ),
    types: z
      .array(z.string())
      .optional()
      .describe('Keep files of these types, such as CSV or H5AD. Case is ignored.'),
    name_contains: z
      .string()
      .optional()
      .describe('Keep files with this text in their name. Case is ignored.'),
    limit: fileLimit.schema,
    offset: offsetInput.describe('Files to skip. Pass nextOffset from the previous page.'),
  }),

  output: z.object({
    files: z
      .array(
        remoteFileField
          .extend({
            readable: z
              .boolean()
              .describe(
                'Whether a tool of this server opens such a file, by its name and stored size. A text file that unpacks to more than 200 MB is still refused.',
              ),
            readWith: z
              .enum(['ncbigeo_read_file', 'ncbigeo_get_expression'])
              .optional()
              .describe(
                "The tool that reads it: ncbigeo_read_file takes its name or url, and ncbigeo_get_expression takes the study for a Series Matrix or NCBI's counts. A Series Matrix can hold no values, which that tool then says.",
              ),
            notReadableBecause: z
              .enum([
                'container',
                'track',
                'raw_array',
                'archive',
                'document',
                'other',
                'too_large',
              ])
              .optional()
              .describe(
                'container: H5, RDS, MTX, and the like. track: a signal track or alignment. raw_array: raw array data such as CEL. archive: an archive, or a file that only its archive holds. other: images, sequences, and other files without a table. too_large: over what one call reads. Download such a file from url.',
              ),
          })
          .describe('One file.'),
      )
      .describe('Files on this page.'),
    total: z.number().int().describe('Files that match.'),
    totalsByType: fileTypeTotalsField.describe('Every file that matches, counted by type.'),
    ...pageFields,
    gaps: gapsField,
    dataNotice: dataNoticeField,
  }),
  enrichment: noticeEnrichment,
  enrichmentTrailer: noticeTrailer,

  async handler(input, ctx) {
    const notices = new Notices();
    const study = clean(input.study);
    const sample = clean(input.sample);
    const target = sample
      ? requireAccession(sample, 'GSM')
      : study
        ? requireAccession(study, 'GSE')
        : undefined;
    if (!target) throw ctx.fail('no_target', 'Neither study nor sample was given.');
    const isSample = target.kind === 'GSM';
    const limit = fileLimit.apply(input.limit, notices);

    const listing = await (isSample ? sampleFiles : studyFiles)(target, ctx);
    const { files, gaps } = listing;
    if (isSample && study !== undefined) {
      notices.add(`study was not used: these are the files of ${target.id} alone.`);
    }

    const wantedLevel = input.level || 'study';
    const isWhole = isSample || wantedLevel === 'all';
    const ofLevel = isWhole ? files : files.filter(({ level }) => level === wantedLevel);
    const perSample = files.filter(({ level }) => level === 'sample');
    if (hasAllSubmitterFiles(listing)) {
      if (!files.some(({ origin }) => origin === 'submitter')) {
        notices.add(`This ${isSample ? 'sample' : 'study'} has no supplementary files.`);
      } else if (ofLevel.length === 0) {
        notices.add('This study has no per-sample files. Its own are listed with level: study.');
      }
    }
    if (!isWhole && wantedLevel === 'study' && perSample.length > 0) {
      const { length: count } = perSample;
      const readable = perSample.filter((file) => withReader(file).readable).length;
      notices.add(
        `${count} per-sample ${count === 1 ? 'file is' : 'files are'} listed with level: sample. ncbigeo_read_file can read ${readable} of ${count}.`,
      );
    }

    // The same reading of an extension as in `type`, so that `.csv.gz` finds CSV.
    const types = new Set(clean(input.types)?.map((type) => fileType(`file.${type.trim()}`)));
    const nameText = clean(input.name_contains);
    const text = nameText === undefined ? undefined : looseText(nameText);
    const matching = ofLevel.filter(
      ({ name, type }) =>
        (types.size === 0 || types.has(type)) &&
        (text === undefined || looseText(name).includes(text)),
    );
    if (matching.length === 0 && ofLevel.length > 0) {
      const found = totalFileTypes(ofLevel).map(({ type, count }) => `${type} (${count})`);
      notices.add(`No file passes these filters. Without them there are: ${found.join(', ')}.`);
    }

    const page = matching.slice(input.offset, input.offset + limit);
    notices.write(ctx);
    return {
      files: page.map(withReader),
      total: matching.length,
      totalsByType: totalFileTypes(matching),
      offset: input.offset,
      ...nextOffset(input.offset, page.length, matching.length),
      gaps,
      dataNotice: DATA_NOTICE,
    };
  },

  format: ({ files, total, totalsByType, offset, nextOffset: next, gaps, dataNotice }) => {
    const text = blocks(
      dataNotice,
      renderPage('files', { total, shown: files.length, offset, nextOffset: next }),
      renderFiles(files, [
        { header: 'Readable', value: ({ readable }) => readable },
        {
          header: 'Read with, or why not',
          value: ({ readWith, notReadableBecause }) => readWith ?? notReadableBecause,
        },
      ]),
      totalsByType.length > 0 ? '**Files by type**, over every page' : '',
      renderFileTypeTotals(totalsByType),
      renderGaps(gaps),
    );
    return [{ type: 'text', text }];
  },
});
