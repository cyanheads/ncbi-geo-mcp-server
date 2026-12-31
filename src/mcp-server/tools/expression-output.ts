/**
 * @fileoverview The output schema of `ncbigeo_get_expression`: matrices with their samples, groups, and rows, and the inputs no row was found for.
 * @module mcp-server/tools/expression-output
 */

import { z } from '@cyanheads/mcp-ts-core';
import { attributeValuesField } from './sample-groups.js';
import { dataProcessingField, gapsField, stagedField } from './shared-output.js';
import { VALUE_TYPES } from './study-matrices.js';
import { dataNoticeField } from './submitter-text.js';

const inputKind = z
  .enum(['symbol', 'locus_tag', 'alias', 'gene_id', 'ensembl_id', 'mirna', 'feature_id'])
  .describe(
    'What the input was read as. locus_tag: a systematic gene identifier such as YFL039C, a FlyBase ID or a WormBase ID. mirna: a microRNA. feature_id: a row ID.',
  );

const statsFields = {
  n: z.number().int().describe('Samples with a value.'),
  missing: z.number().int().describe('Samples without a value.'),
  mean: z.number().optional().describe('Mean.'),
  median: z.number().optional().describe('Median.'),
  sd: z
    .number()
    .optional()
    .describe('Sample standard deviation (n - 1). Absent for a single value.'),
  min: z.number().optional().describe('Lowest value.'),
  max: z.number().optional().describe('Highest value.'),
};

const geneFields = {
  geneId: z.string().optional().describe('NCBI Gene ID.'),
  symbol: z.string().optional().describe('Gene symbol.'),
};

const matrixSample = z
  .object({
    gsm: z.string().describe('Sample accession.'),
    title: z.string().describe('Sample title.'),
    attributes: attributeValuesField.describe(
      'Its attributes, without those in commonAttributes. When the call names attributes, only those.',
    ),
    group: z.string().optional().describe('The id of its group. Absent when it is in none.'),
    columnTotal: z
      .number()
      .optional()
      .describe('Its raw counts summed over every gene: the library size. NCBI counts only.'),
  })
  .describe('One sample.');

const matrixFeature = z
  .object({
    featureId: z.string().describe('Row ID as the matrix writes it. Pass it in features.'),
    site: z
      .object({
        chromosome: z.string().describe('Chromosome without the chr prefix.'),
        position: z.number().int().positive().describe('Probe position from MAPINFO.'),
        genomeBuild: z.string().describe('Reference build for this probe. It can vary by row.'),
        geneRegions: z
          .array(z.string())
          .optional()
          .describe(
            'Distinct regions for the matched genes. A row requested by ID or with unpaired annotations lists all regions.',
          ),
        island: z.string().optional().describe('Relation to a UCSC CpG island as published.'),
      })
      .optional()
      .describe(
        'Methylation probe site when the platform supplies its coordinates and genome build.',
      ),
    genes: z
      .array(z.object(geneFields).describe('One gene.'))
      .describe('Every gene the row measures. Empty when the gene tables read name none for it.'),
    microRNAs: z
      .array(z.string())
      .optional()
      .describe(
        'The microRNAs the row measures, by name, or by miRBase accession where its table gives no name. Absent when the tables read name none for it.',
      ),
    matched: z
      .array(
        z
          .object({
            input: z.string().describe('The entry of genes or features.'),
            as: inputKind,
            via: z
              .enum([
                'gene_id',
                'ensembl_id',
                'symbol',
                'locus_tag',
                'alias',
                'mirna',
                'feature_id',
              ])
              .describe(
                'What ties the row to it. mirna: the microRNA by its whole name or accession. alias is the weakest: the row can belong to another gene.',
              ),
          })
          .describe('One entry.'),
      )
      .describe('The inputs this row answers.'),
    values: z
      .array(z.number().nullable())
      .optional()
      .describe('One value for each entry of samples, in that order. null where there is none.'),
    summary: z
      .object(statsFields)
      .describe(
        'Statistics over every selected sample, on the values as published, logged or not.',
      ),
    groups: z
      .array(
        z
          .object({ id: z.string().describe('The id of the group.'), ...statsFields })
          .describe('One group.'),
      )
      .optional()
      .describe('Statistics over every selected sample of each group.'),
  })
  .describe('One row of the matrix, such as a probe.');

const matrix = z
  .object({
    source: z
      .enum(['ncbi_counts', 'series_matrix'])
      .describe(
        "ncbi_counts: NCBI's own RNA-seq counts. series_matrix: values the submitter deposited.",
      ),
    platform: z.string().optional().describe('Platform (GPL). Absent for NCBI counts.'),
    organisms: z.array(z.string()).describe('Organisms its genes were looked up in.'),
    valueType: z
      .enum(VALUE_TYPES)
      .describe('What the values are. submitter: as deposited; columnDefinitions may say.'),
    scale: z.enum(['linear', 'unknown']).describe('unknown: the values may be logged.'),
    status: z
      .enum(['read', 'not_read', 'too_large', 'not_numeric', 'failed'])
      .describe(
        'not_read: no sample or row was there to look for. not_numeric: it holds text, such as genotype calls. Only read returns rows.',
      ),
    statusReason: z.string().optional().describe('Why its values are not here.'),
    twoChannel: z.boolean().describe('true when each value compares the two channels of an array.'),
    columnDefinitions: z
      .object({
        gsm: z.string().describe('The sample whose record these come from.'),
        columns: z
          .array(
            z
              .object({
                name: z.string().describe('Column name.'),
                definition: z.string().describe("The submitter's definition."),
              })
              .describe('One column.'),
          )
          .describe('Empty when the record defines none.'),
      })
      .optional()
      .describe(
        "The submitter's definitions of one sample's data columns. VALUE defines the matrix: its scale, or which channel is over which.",
      ),
    dataProcessing: dataProcessingField
      .optional()
      .describe("The submitter's processing notes, the most common first. Absent for NCBI counts."),
    range: z
      .object({
        min: z.number().describe('Lowest value.'),
        max: z.number().describe('Highest value.'),
        missing: z.number().int().describe('Cells without a value.'),
      })
      .optional()
      .describe(
        'Over every value in the file, whatever was selected. Absent when the file was only loaded for SQL.',
      ),
    url: z.string().describe('Download URL of the matrix file.'),
    fileDate: z.string().optional().describe('Date of the file, YYYY-MM-DD.'),
    sizeBytes: z.number().optional().describe('Size of the file in bytes, compressed.'),
    annotation: z
      .array(
        z
          .object({
            source: z
              .enum(['ncbi', 'submitter', 'human_gene_table'])
              .describe(
                "ncbi: NCBI's annotation of the platform. submitter: the platform table or the EPIC manifest for GPL21145 and GPL23976. human_gene_table: NCBI's table for its counts.",
              ),
            date: z.string().optional().describe('Date of the table, YYYY-MM-DD.'),
            url: z.string().describe('URL of the table.'),
          })
          .describe('One table.'),
      )
      .describe('Gene tables that were read to tie rows to genes.'),
    commonAttributes: attributeValuesField.describe(
      'Attributes with the same value in every selected sample. When the call names attributes, only those: others the samples share are not listed.',
    ),
    samples: z
      .array(matrixSample)
      .optional()
      .describe(
        'The samples of values, in that order: one page of the selected ones. Those in samplesWithoutValues come after all others, each part in the order of the study.',
      ),
    samplesSelected: z.number().int().describe('Selected samples this matrix answers for.'),
    samplesWithoutValues: z
      .array(z.string())
      .describe(
        'Selected samples (GSM) with no value here. They count as missing in the statistics.',
      ),
    groups: z
      .array(
        z
          .object({
            id: z.string().describe('Name used in samples and features. The same in every matrix.'),
            name: z.string().describe('The attribute values, or the name given in groups.'),
            by: attributeValuesField
              .optional()
              .describe(
                'The attribute values that define it, each in its most common spelling. Absent for a group given in groups.',
              ),
            sampleCount: z.number().int().describe('Its selected samples in this matrix.'),
          })
          .describe('One group.'),
      )
      .optional()
      .describe('Groups with a sample in this matrix.'),
    ungrouped: z
      .array(z.string())
      .optional()
      .describe(
        'Selected samples (GSM) in no group, such as those without a value for a group_by attribute.',
      ),
    features: z
      .array(matrixFeature)
      .describe('One page of the rows found, in the order of genes and then features.'),
    totalFeatures: z
      .number()
      .int()
      .optional()
      .describe('Rows found. Absent when none were asked for or the matrix was not read.'),
    featureIdExamples: z
      .array(z.string())
      .optional()
      .describe(
        'A few row IDs of the matrix, as it writes them, for features. Present only when unresolved has an input that needs one: unknown_feature or platform_not_annotated.',
      ),
  })
  .describe('One matrix.');

export const expressionOutput = z.object({
  study: z.string().describe('The study (GSE).'),
  available: z
    .boolean()
    .describe(
      'false when no matrix with these values covers the selected samples. guidance then says what to do.',
    ),
  valuesAvailable: z
    .array(z.enum(VALUE_TYPES))
    .describe('Every kind of value this study has a matrix of.'),
  guidance: z
    .string()
    .optional()
    .describe('The next step when available is false, or when every matrix is too large to read.'),
  candidateFiles: z
    .array(
      z
        .object({
          name: z.string().describe('File name. Pass it to ncbigeo_read_file.'),
          sizeBytes: z.number().optional().describe('Size in bytes, rounded.'),
          url: z.string().optional().describe('Download URL.'),
        })
        .describe('One file.'),
    )
    .optional()
    .describe(
      "The submitter's tables that may hold values, excluding readmes and MTX label lists.",
    ),
  matrices: z.array(matrix).describe('The matrices that hold the selected samples.'),
  nextOffset: z
    .number()
    .int()
    .optional()
    .describe('Pass as offset for more rows. Absent when no matrix has more.'),
  nextSampleOffset: z
    .number()
    .int()
    .optional()
    .describe('Pass as sample_offset for the values of more samples. Absent when there are none.'),
  unresolved: z
    .array(
      z
        .object({
          input: z.string().describe('The entry of genes or features.'),
          platform: z
            .string()
            .optional()
            .describe('The matrix this is about, by platform. Absent for NCBI counts.'),
          reason: z
            .enum([
              'unknown_gene',
              'ambiguous',
              'not_measured',
              'not_checked',
              'platform_not_annotated',
              'unknown_feature',
            ])
            .describe(
              'unknown_gene: neither NCBI nor the gene tables read have such a gene for this organism. ambiguous: an alias of several genes, listed in candidates, or a microRNA that has no row by that name, where nearNames lists names that can mean it. not_measured: no row maps to it, which is not zero expression. not_checked: a source could not be read; gaps says which. platform_not_annotated: the available annotation cannot identify this gene or this kind of microRNA name or accession. Use features with row IDs such as those in featureIdExamples of the matrix. unknown_feature: no row has this ID; featureIdExamples shows how the matrix writes them.',
            ),
          candidates: z
            .array(
              z
                .object({
                  ...geneFields,
                  taxId: z.number().int().describe('NCBI taxonomy ID of its organism.'),
                  description: z.string().optional().describe('Full gene name.'),
                })
                .describe('One gene.'),
            )
            .optional()
            .describe('Genes the input can mean. Pass the geneId of one.'),
          nearNames: z
            .array(z.string())
            .optional()
            .describe(
              'MicroRNAs the platform names that can be the input, such as the same one with or without its strand. Pass the one you mean in genes.',
            ),
        })
        .describe('One input without a row.'),
    )
    .describe('Inputs a matrix has no row for, and why.'),
  geo2rUrl: z
    .string()
    .optional()
    .describe("GEO's own page for a differential-expression test of this study."),
  staged: stagedField.optional(),
  gaps: gapsField,
  dataNotice: dataNoticeField,
});

export type ExpressionOutput = z.infer<typeof expressionOutput>;
export type MatrixOutput = z.infer<typeof matrix>;
