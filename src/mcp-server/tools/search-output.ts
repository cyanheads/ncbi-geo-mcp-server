/**
 * @fileoverview Output fields, summaries, and text that both search tools share.
 * @module mcp-server/tools/search-output
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { accessionUrl, entrezUid } from '@/services/ncbi/accession.js';
import type { EntrezSummary } from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';
import { code } from './shared-output.js';

/** What a search says of a study. A field is absent when NCBI's summary of the study lacks it. */
export const studyFields = {
  accession: z.string().describe('Study accession (GSE), for ncbigeo_get_study.'),
  title: z.string().describe('Study title.'),
  studyTypes: z.array(z.string()).describe('GEO study types. A study can have several.'),
  sampleCount: z.number().int().optional().describe('Samples in the study.'),
  releaseDate: z.string().optional().describe('Release date, YYYY-MM-DD.'),
  platforms: z.array(z.string()).describe('Platform accessions (GPL).'),
  url: z.string().describe("The study's page on GEO."),
};

export function toStudyFields({
  accession,
  title,
  studyTypes,
  sampleCount,
  date,
  platforms,
}: EntrezSummary) {
  return {
    accession,
    title,
    studyTypes,
    ...(sampleCount !== undefined && { sampleCount }),
    ...(date && { releaseDate: date }),
    platforms,
    url: accessionUrl(accession),
  };
}

/** NCBI's summaries of studies, by accession. One it has none of is left out. */
export async function readStudySummaries(
  accessions: readonly string[],
  ctx: Context,
): Promise<Map<string, EntrezSummary>> {
  const summaries = await getServices().entrez.summaries(accessions.map(entrezUid), ctx);
  return new Map([...summaries.values()].map((summary) => [summary.accession, summary]));
}

export function renderQuery(query: string): string {
  return `Search as Entrez read it: ${code(query)}`;
}

/** A list for a table cell or a line of text. An absent one stays blank, and an empty one reads `none`. */
export function list(values: readonly string[] | undefined): string {
  return values?.length === 0 ? 'none' : (values?.join(', ') ?? '');
}
