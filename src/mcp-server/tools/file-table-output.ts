/**
 * @fileoverview The output schema of `ncbigeo_read_file`: what became of each file, the columns and rows of the table they make, and the samples and genes in it.
 * @module mcp-server/tools/file-table-output
 */

import { z } from '@cyanheads/mcp-ts-core';
import { MAX_PREAMBLE_CHARACTERS, MAX_PREAMBLE_LINES } from '@/services/ncbi/limits.js';
import { dataProcessingField, gapsField, pageFields, stagedField } from './shared-output.js';
import { dataNoticeField } from './submitter-text.js';

const fileField = z
  .object({
    name: z.string().describe('File name, or the entry of files when it is not one.'),
    outcome: z
      .enum(['read', 'unsupported_format', 'too_large', 'not_found', 'columns_differ', 'failed'])
      .describe(
        'read: its rows are in this result. columns_differ: left out, since its columns are not those of the other files. Any other: not read; reason says why.',
      ),
    reason: z.string().optional().describe('Why its rows are not in this result.'),
    url: z.string().optional().describe('Download URL.'),
    gsm: z.string().optional().describe('The sample it belongs to, from its name.'),
    sizeBytes: z.number().optional().describe('Size in bytes, as stored.'),
    fileDate: z.string().optional().describe('Date of the file, YYYY-MM-DD.'),
    rows: z.number().int().optional().describe('Rows under its header.'),
    headerRow: z
      .number()
      .int()
      .optional()
      .describe('Line of its header, from 1. Absent when it has none. Wrong? Pass header_row.'),
    delimiter: z.string().optional().describe('What separates its columns. Absent for a workbook.'),
    sheet: z.string().optional().describe('The workbook sheet that was read.'),
    sheets: z.array(z.string()).optional().describe('Every sheet of the workbook, for sheet.'),
    preamble: z
      .array(z.string())
      .optional()
      .describe(
        `Filled lines before the header, as deposited: at most the first ${MAX_PREAMBLE_LINES}, and at most ${MAX_PREAMBLE_CHARACTERS.toLocaleString('en-US')} characters of each. A line cut there ends in ….`,
      ),
    preambleTotal: z
      .number()
      .int()
      .optional()
      .describe(
        `Filled lines the file has before its header. Over ${MAX_PREAMBLE_LINES}, preamble leaves out the rest.`,
      ),
    ownHeaders: z
      .array(
        z
          .object({
            column: z.string().describe('Name in columns, such as value.'),
            header: z.string().describe("This file's own name for it."),
          })
          .describe('One column.'),
      )
      .optional()
      .describe('For stacked files: the header in this file of each column named value.'),
    columnSums: z
      .array(
        z
          .object({
            column: z.string().describe('Name in columns.'),
            sum: z.number().describe('Sum over every row of this file.'),
          })
          .describe('One column.'),
      )
      .optional()
      .describe("For stacked files: this file's sum of each number column shown."),
  })
  .describe('One file.');

const columnField = z
  .object({
    name: z.string().describe('Name to pass in columns.'),
    type: z
      .enum(['number', 'text'])
      .describe('number: every filled cell in the file is a number or a missing-value mark.'),
    role: z
      .enum(['identifier', 'sample', 'statistic', 'number', 'text'])
      .describe(
        'identifier: names the row; genes searches it, and for a microRNA every text column. sample: belongs to a sample, named in sampleMatch. statistic: a test result such as a fold change. number, text: the rest.',
      ),
    idType: z
      .enum(['gene_id', 'symbol', 'ensembl', 'other'])
      .optional()
      .describe(
        'Kind of identifier. Other identifiers include systematic gene names and unmapped row IDs.',
      ),
    examples: z
      .array(z.string())
      .optional()
      .describe(
        'Identifier columns only: the first few different identifiers in the file, as written and whatever is selected. Any of them works in contains.',
      ),
    sum: z
      .number()
      .optional()
      .describe(
        'Sum over every row of the file, whatever is selected: the library size of a count column. Rows that count reads given to no gene, such as __no_feature, are left out. Stacked files: see columnSums.',
      ),
    missing: z.number().int().describe('Cells without a value, over every row of the file.'),
    textCells: z
      .object({
        count: z.number().int().describe('Cells that are not numbers.'),
        examples: z.array(z.string()).describe('Some of them.'),
      })
      .optional()
      .describe(
        'In a column of mostly numbers, the text that makes it a text column without a sum. A number with a comma, such as 0,14, is text too.',
      ),
  })
  .describe('One column.');

const sampleField = {
  gsm: z.string().describe('Sample accession.'),
  title: z.string().describe('Sample title.'),
};

const sampleMatchField = z
  .object({
    rule: z.string().optional().describe('How the names were matched. Absent when none was.'),
    matched: z
      .array(
        z
          .object({
            column: z.string().describe("Column, by the file's own header."),
            ...sampleField,
            measure: z
              .string()
              .optional()
              .describe(
                'Measure at either end of the header, including qualifiers such as rawcount or normalized_count.',
              ),
          })
          .describe('One column and its sample.'),
      )
      .describe(
        'The columns shown whose sample is known. For every column, stage the file and query the table that ends in _columns.',
      ),
    matchedTotal: z.number().int().describe('Columns of the whole table whose sample is known.'),
    unmatchedColumns: z
      .array(z.string())
      .describe('Columns of numbers that match no sample by name, up to column_limit.'),
    unmatchedColumnsTotal: z.number().int().describe('How many such columns the table has.'),
    unmatchedSamples: z
      .array(z.object(sampleField).describe('One sample.'))
      .describe('Samples of the study without a column, up to column_limit.'),
    unmatchedSamplesTotal: z.number().int().describe('How many such samples the study has.'),
    skippedAccessions: z
      .array(z.string())
      .optional()
      .describe(
        "GSM numbers between the study's first and last sample that it does not list. An unmatched column can be theirs: pass them as samples to ncbigeo_get_samples to see whether GEO deleted them.",
      ),
  })
  .describe('Which column belongs to which sample, by name.');

const geneMatchField = z
  .object({
    input: z.string().describe('The entry of genes.'),
    status: z
      .enum(['matched', 'no_row', 'not_searchable', 'ambiguous', 'unknown_gene'])
      .describe(
        'no_row: no row for the gene or microRNA, which is not zero expression. not_searchable: it could not be looked for, mostly because the file uses identifiers this server cannot map: use contains with one written like the examples in columns. ambiguous: an alias of several genes, listed in candidates, or a microRNA that has no row by that name, where nearNames lists names that can mean it. unknown_gene: the lookup did not resolve the input and no row matched it.',
      ),
    rows: z.number().int().describe('Rows that name the gene, before contains.'),
    column: z.string().optional().describe('The column that names it.'),
    identifiers: z
      .array(z.string())
      .optional()
      .describe('Its identifiers found in the file, which tell its rows apart.'),
    genes: z
      .array(
        z
          .object({
            geneId: z.string().describe('NCBI Gene ID.'),
            symbol: z.string().optional().describe('Gene symbol.'),
          })
          .describe('One resolved gene.'),
      )
      .optional()
      .describe(
        'Distinct genes this input resolved to across organisms, whether or not a row matched.',
      ),
    candidates: z
      .array(
        z
          .object({
            geneId: z.string().describe('NCBI Gene ID. Pass it in genes.'),
            symbol: z.string().optional().describe('Gene symbol.'),
            description: z.string().optional().describe('Gene name.'),
            taxId: z.number().int().describe('NCBI taxonomy ID of its organism.'),
          })
          .describe('One gene.'),
      )
      .optional()
      .describe('Genes the input could mean.'),
    nearNames: z
      .array(z.string())
      .optional()
      .describe(
        'MicroRNAs the file names that can be the input, such as the same one with or without its strand. Pass the one you mean in genes.',
      ),
  })
  .describe('One gene asked for.');

export const fileTableOutput = z.object({
  files: z.array(fileField).describe('Each file and what became of it.'),
  columns: z
    .array(columnField)
    .describe('The columns shown: those named in columns, or else the first column_limit.'),
  totalColumns: z.number().int().describe('Columns the table has.'),
  truncated: z
    .boolean()
    .describe(
      'true when column_limit left entries out of columns, or of unmatchedColumns or unmatchedSamples in sampleMatch.',
    ),
  shownColumns: z
    .array(z.string())
    .describe(
      'Name of each cell in a row. Stacked files lead with file and gsm, and a column that each file names differently is value.',
    ),
  rows: z
    .array(
      z
        .array(
          z
            .union([
              z.string().describe('As written in the file.'),
              z.number().describe('A number cell of a workbook.'),
              z.null().describe('No cell.'),
            ])
            .describe('One cell.'),
        )
        .describe('One row, in the order of shownColumns.'),
    )
    .describe('Rows of this page, as deposited.'),
  totalRows: z.number().int().describe('Rows in the files read.'),
  matchedRows: z.number().int().describe('Rows that genes and contains select.'),
  ...pageFields,
  sampleMatch: sampleMatchField
    .optional()
    .describe(
      'Which column belongs to which sample. Absent for files of one sample each, and for a study that lists no samples.',
    ),
  geneMatches: z.array(geneMatchField).describe('One entry for each of genes.'),
  dataProcessing: dataProcessingField,
  identifierWarnings: z
    .object({
      count: z.number().int().describe('Identifier cells that look like a date.'),
      examples: z.array(z.string()).describe('Some of them.'),
    })
    .optional()
    .describe('Gene names that a spreadsheet seems to have turned into dates.'),
  deferred: z
    .array(z.string())
    .describe('Entries of files that this call did not get to. Pass them in another call.'),
  staged: stagedField.optional(),
  gaps: gapsField,
  dataNotice: dataNoticeField,
});

export type FileTableOutput = z.infer<typeof fileTableOutput>;
export type FileEntry = FileTableOutput['files'][number];
