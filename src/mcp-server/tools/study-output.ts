/**
 * @fileoverview The output schema of `ncbigeo_get_study`: how the lookup ended, the study's record, its samples in summary, and what can be read.
 * @module mcp-server/tools/study-output
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  attributeSummaryField,
  fileTypeTotalsField,
  gapsField,
  remoteFileField,
} from './shared-output.js';
import { VALUE_TYPES } from './study-matrices.js';
import { dataNoticeField } from './submitter-text.js';

const studyField = z
  .object({
    accession: z.string().describe('Study accession.'),
    url: z.string().describe("The study's page on GEO."),
    title: z.string().describe('Title.'),
    summary: z.string().optional().describe('Summary.'),
    overallDesign: z.string().optional().describe("What was compared, in the submitter's words."),
    studyTypes: z.array(z.string()).describe('GEO study types.'),
    organisms: z.array(z.string()).describe('Organisms of the samples.'),
    taxIds: z.array(z.number().int()).describe('Their NCBI taxonomy IDs.'),
    releaseDate: z.string().optional().describe('Release date, YYYY-MM-DD.'),
    submittedDate: z.string().optional().describe('Submission date, YYYY-MM-DD.'),
    updatedDate: z.string().optional().describe('Date of the last update, YYYY-MM-DD.'),
    contributors: z.array(z.string()).describe('Contributors.'),
    institute: z.string().optional().describe("The submitter's institute."),
    pmids: z.array(z.string()).describe('PubMed IDs of its papers.'),
    citations: z.array(z.string()).describe('Papers cited without a PubMed ID.'),
    platforms: z
      .array(
        z
          .object({
            accession: z.string().describe('Platform accession (GPL).'),
            title: z.string().optional().describe('Name of the array or sequencer.'),
            technology: z.string().optional().describe('Technology type.'),
            organisms: z
              .array(z.string())
              .describe("The platform's organisms. Empty when its record could not be read."),
          })
          .describe('One platform.'),
      )
      .describe('Arrays or sequencers used.'),
    sampleCount: z.number().int().describe('Samples the study lists.'),
    superSeriesOf: z
      .array(z.string())
      .describe('Studies this SuperSeries is made of. Empty for any other study.'),
    subSeriesOf: z.array(z.string()).describe('SuperSeries this study is part of.'),
    bioproject: z.string().optional().describe('BioProject accession.'),
    sraStudy: z.string().optional().describe('SRA study accession, for the raw reads.'),
  })
  .describe("The study's record.");

const samplesField = z
  .object({
    count: z.number().int().describe('Samples that were read.'),
    twoChannel: z
      .boolean()
      .describe(
        'Whether each array compares two channels. Which one is the reference differs by study.',
      ),
    attributes: z
      .array(attributeSummaryField)
      .describe(
        'What the samples are described by. Those with varies: true separate them. Pass a key to where or group_by.',
      ),
    library: z
      .array(
        z
          .object({
            strategy: z.string().optional().describe('Library strategy, such as RNA-Seq.'),
            source: z.string().optional().describe('Library source, such as transcriptomic.'),
            samples: z.number().int().describe('Samples with both.'),
          })
          .describe('One kind of sequencing library.'),
      )
      .describe('Samples counted by kind of sequencing library. Empty for arrays.'),
  })
  .describe('The samples in summary. Absent when they could not be read.');

const standardMatrixField = z
  .object({
    source: z
      .enum(['ncbi_counts', 'series_matrix'])
      .describe(
        "ncbi_counts: NCBI's own RNA-seq counts. series_matrix: GEO's file of the values the submitter deposited.",
      ),
    platform: z.string().optional().describe('Its platform (GPL). Series Matrix only.'),
    valueTypes: z
      .array(z.enum(VALUE_TYPES))
      .describe('What to pass as values to ncbigeo_get_expression. Empty without values.'),
    hasValues: z
      .boolean()
      .describe('false for a Series Matrix that only describes samples, as for sequencing.'),
    readable: z
      .boolean()
      .describe(
        'Whether ncbigeo_get_expression reads it: it has values and is not over 300 MB. Download a larger one from url.',
      ),
    sampleCount: z.number().int().describe('Samples in the file.'),
    samplesMissing: z
      .array(z.string())
      .optional()
      .describe(
        "Samples the file leaves out: of the whole study for NCBI's counts, of the platform for a Series Matrix.",
      ),
    sizeBytes: z.number().int().optional().describe('Size in bytes, compressed.'),
    url: z.string().describe('Download URL.'),
  })
  .describe('One matrix file.');

const dataField = z
  .object({
    standardMatrices: z
      .array(standardMatrixField)
      .optional()
      .describe(
        'Files that ncbigeo_get_expression reads when readable is true. Absent when they could not be looked for.',
      ),
    submitterTables: z
      .array(remoteFileField)
      .optional()
      .describe(
        "The submitter's study-level tables, at most 25. Pass a name to ncbigeo_read_file. Absent when they could not be listed.",
      ),
    submitterTablesTotal: z
      .number()
      .int()
      .optional()
      .describe('How many such tables there are, listed here or not.'),
    filesByType: fileTypeTotalsField
      .optional()
      .describe(
        'Submitter files by type, the raw archive (TAR) and each file inside it included. Sizes of study-level files are rounded. Absent when some could not be listed.',
      ),
    sampleFiles: z
      .object({
        count: z.number().int().describe('Files.'),
        totalBytes: z.number().optional().describe('Their sizes added up, when all are known.'),
      })
      .optional()
      .describe(
        'Files of single samples, listed by ncbigeo_list_files with level: sample. Absent when there are none or gaps names them.',
      ),
    singleCellEvidence: z
      .array(z.string())
      .describe(
        'Phrases of the record and file types that point to single cells, each after the place it stands in. A bulk study can cite a single-cell one.',
      ),
    geo2rUrl: z
      .string()
      .optional()
      .describe("GEO's own differential expression page, when it has one for the study."),
  })
  .describe('What can be read.');

export const studyOutput = z.object({
  outcome: z
    .enum(['found', 'private', 'deleted', 'not_found', 'several_studies'])
    .describe('How the lookup ended. study, samples, and data are present only for found.'),
  guidance: z.string().optional().describe('What to do next when there is no study to show.'),
  releaseDate: z.string().optional().describe('When a private record is released, YYYY-MM-DD.'),
  deletedOn: z.string().optional().describe('When GEO deleted the record, YYYY-MM-DD.'),
  candidates: z
    .array(
      z
        .object({
          accession: z.string().describe('Study accession.'),
          title: z.string().optional().describe('Study title.'),
        })
        .describe('One study.'),
    )
    .optional()
    .describe('The studies a sample belongs to, for several_studies.'),
  study: studyField.optional(),
  samples: samplesField.optional(),
  data: dataField.optional(),
  truncated: z
    .boolean()
    .describe('true when an attribute has more values than value_limit let through.'),
  gaps: gapsField,
  dataNotice: dataNoticeField,
});

export type StudyOutput = z.infer<typeof studyOutput>;
