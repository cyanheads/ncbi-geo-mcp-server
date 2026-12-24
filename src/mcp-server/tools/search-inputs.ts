/**
 * @fileoverview The filters both search tools take, and their reading into the filters of the search service.
 * @module mcp-server/tools/search-inputs
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { SampleFilters } from '@/services/entrez/query-builder.js';
import { attributesInput, clean, cleanAttributes } from './inputs.js';

/** Input fields to spread into a search tool's own. Read them through {@link readFilters}. */
export const filterInputs = {
  query: z
    .string()
    .optional()
    .describe(
      'Words to find anywhere in the record, all of them unless OR or NOT is written. A minus sign excludes nothing. Entrez syntax works, such as "single cell" AND fibrosis[TITL].',
    ),
  organism: z
    .string()
    .optional()
    .describe(
      'Scientific or common name, or a taxonomy ID, such as Homo sapiens, mouse, or 10090.',
    ),
  study_type: z
    .string()
    .optional()
    .describe(
      'Assay, such as RNA-seq, ChIP-seq, ATAC-seq, microarray, or methylation array, or one of GEO\'s own study types. GEO has no single-cell type: use RNA-seq with "single cell" in query.',
    ),
  attributes: attributesInput,
  platform: z
    .string()
    .optional()
    .describe(
      'Platform accession (GPL) or full name, such as GPL570 or Illumina NovaSeq 6000. Pass organism with a sequencer name, since GEO has a platform for each organism it was used on.',
    ),
  file_types: z
    .array(z.string())
    .optional()
    .describe('Extensions of deposited files, such as CSV, MTX, or H5AD. Any one matches.'),
  released_from: z.string().optional().describe('Earliest release date, YYYY-MM-DD.'),
  released_to: z.string().optional().describe('Latest release date, YYYY-MM-DD.'),
};

const filterInputsSchema = z.object(filterInputs);

/** The filters that were given. `platform` is as typed, for `entrez.platform()` to look up. */
export function readFilters(input: z.output<typeof filterInputsSchema>): SampleFilters {
  const attributes = cleanAttributes(input.attributes);
  return {
    query: clean(input.query),
    organism: clean(input.organism),
    attributes: attributes.length > 0 ? attributes : undefined,
    platform: clean(input.platform),
    fileTypes: clean(input.file_types),
    releasedFrom: clean(input.released_from),
    releasedTo: clean(input.released_to),
  };
}
