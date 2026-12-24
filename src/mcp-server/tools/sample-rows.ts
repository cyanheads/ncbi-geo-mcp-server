/**
 * @fileoverview The output schema of `ncbigeo_get_samples`, and a sample of a sheet as one of its rows.
 * @module mcp-server/tools/sample-rows
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { AttributeKey, Sample } from '@/services/ncbi/types.js';
import { attributeValuesField } from './sample-groups.js';
import { runsField } from './sample-runs.js';
import {
  attributeSummaryWithColumnField,
  dataProcessingField,
  gapsField,
  pageFields,
  stagedField,
} from './shared-output.js';
import { dataNoticeField } from './submitter-text.js';

/** Parts of a sample that are left out unless asked for. */
export const SAMPLE_PARTS = ['protocols', 'processing', 'files', 'identifiers'] as const;
export type SamplePart = (typeof SAMPLE_PARTS)[number];

const channelNumber = z.union([z.literal(1), z.literal(2)]);

const sampleRow = z
  .object({
    gsm: z.string().describe('Sample accession.'),
    title: z.string().describe('Title. Some studies name the group only here.'),
    platform: z.string().describe('Platform accession (GPL).'),
    studies: z.array(z.string()).describe('Studies it was read from or is known to belong to.'),
    channels: z
      .array(
        z
          .object({
            channel: channelNumber.describe('Channel number.'),
            source: z.string().optional().describe('Source name, such as a tissue or cell line.'),
            organism: z.string().optional().describe('Organism.'),
            taxId: z.number().int().optional().describe('NCBI taxonomy ID, for one organism.'),
            label: z.string().optional().describe('Dye or label, such as Cy3.'),
            molecule: z.string().optional().describe('Molecule, such as total RNA.'),
          })
          .describe('What was measured in one channel.'),
      )
      .describe(
        'One entry, or two for a two-channel array; GEO does not mark which is the reference.',
      ),
    attributes: attributeValuesField.describe(
      'Every attribute it has a value for. When the call names attributes, only those.',
    ),
    library: z
      .object({
        strategy: z.string().optional().describe('Strategy, such as RNA-Seq or ATAC-seq.'),
        source: z.string().optional().describe('Source, such as transcriptomic.'),
        selection: z.string().optional().describe('Selection, such as cDNA.'),
        instrument: z.string().optional().describe('Sequencer.'),
      })
      .optional()
      .describe('Its sequencing library. Absent for arrays.'),
    description: z
      .array(z.string())
      .describe('Description, line by line. Can hold attributes too.'),
    protocols: z
      .array(
        z
          .object({
            name: z.string().describe('growth, treatment, extract, label, hyb, or scan.'),
            channel: channelNumber.optional().describe('The channel it is given for.'),
            text: z.string().describe('The protocol.'),
          })
          .describe('One protocol.'),
      )
      .optional()
      .describe('With include: protocols.'),
    processing: z
      .array(z.string())
      .optional()
      .describe('Its data processing note, line by line. With include: processing.'),
    files: z.array(z.string()).optional().describe('URLs of its own files. With include: files.'),
    identifiers: z
      .object({
        srx: z
          .string()
          .optional()
          .describe(
            'SRA experiment (SRX). A few samples have a second one, which is in relations.',
          ),
        runs: runsField,
        biosample: z.string().optional().describe('BioSample accession.'),
        relations: z
          .array(z.string())
          .describe('Other relations, such as a reanalysis or an alternative version.'),
      })
      .optional()
      .describe('With include: identifiers.'),
  })
  .describe('One sample.');

export type SampleRow = z.infer<typeof sampleRow>;

export const samplesOutput = z.object({
  studies: z.array(z.string()).describe('Studies the samples were read from.'),
  sampleCount: z
    .number()
    .int()
    .describe(
      'Samples read: the whole study or, without study, the accessions in samples that could be read.',
    ),
  matched: z.number().int().describe('Samples that pass every filter. Rows page through these.'),
  twoChannel: z
    .boolean()
    .describe('Whether arrays compare two channels. Attribute keys then start with ch1: or ch2:.'),
  samples: z.array(sampleRow).describe('This page of the matched samples.'),
  attributes: z
    .array(attributeSummaryWithColumnField)
    .describe(
      'How each attribute is spread over all matched samples, not only this page. When the call names attributes, only those.',
    ),
  dataProcessing: dataProcessingField
    .optional()
    .describe(
      'The distinct data processing notes of all matched samples, the most common first. With include: processing.',
    ),
  sources: z
    .array(
      z
        .object({
          study: z.string().describe('Study accession.'),
          from: z
            .enum(['series_matrix', 'record_viewer'])
            .describe("series_matrix: GEO's matrix file. record_viewer: the samples' own records."),
          fileDate: z.string().optional().describe('Date of the file, YYYY-MM-DD.'),
        })
        .describe('One source.'),
    )
    .describe('Where the samples were read.'),
  unavailable: z
    .array(
      z
        .object({
          gsm: z.string().describe('Sample accession.'),
          state: z
            .enum(['private', 'deleted', 'not_found', 'not_in_study', 'unknown'])
            .describe(
              'private: not released. deleted: by GEO staff. not_found: no such record. not_in_study: the study does not list it. unknown: it could not be read.',
            ),
          date: z
            .string()
            .optional()
            .describe('Release date when private, deletion date when deleted, YYYY-MM-DD.'),
        })
        .describe('One sample.'),
    )
    .describe('Samples asked for that cannot be shown, and why.'),
  deferred: z
    .array(z.string())
    .describe('Samples not read in this call. Pass them as samples in the next one.'),
  ...pageFields,
  staged: stagedField.optional(),
  gaps: gapsField,
  dataNotice: dataNoticeField,
});

export type SamplesOutput = z.infer<typeof samplesOutput>;

/** A row with the parts asked for, and its values of `attributes`, in their order. */
export function toRow(
  sample: Sample,
  attributes: readonly AttributeKey[],
  include: ReadonlySet<SamplePart>,
): SampleRow {
  const { gsm, title, platform, studies, channels, library, description } = sample;
  return {
    gsm,
    title,
    platform,
    studies: [...studies],
    channels: [...channels],
    attributes: attributes.flatMap(({ key }) => {
      const value = sample.attributes[key];
      return value === undefined ? [] : [{ key, value }];
    }),
    ...(library && { library }),
    description: [...description],
    ...(include.has('protocols') && { protocols: [...sample.protocols] }),
    ...(include.has('processing') && { processing: [...sample.processing] }),
    ...(include.has('files') && { files: [...sample.files] }),
    ...(include.has('identifiers') && {
      identifiers: { ...sample.identifiers, relations: [...sample.identifiers.relations] },
    }),
  };
}
