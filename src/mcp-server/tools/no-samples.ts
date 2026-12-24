/**
 * @fileoverview What the tools say of a study whose record lists no samples, as many reanalyses of public data do: that it has none, and what it has instead.
 * @module mcp-server/tools/no-samples
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { staticDirectory } from '@/services/ncbi/accession.js';
import { optionalPart } from '@/services/ncbi/call-budget.js';
import type { Gap, StudyRecord } from '@/services/ncbi/types.js';
import { getServices, type TermCount } from '@/services/services.js';
import { valueTables } from './study-data.js';

/** Accessions that a sentence names. More of them are counted. */
const MAX_NAMED = 5;

const counted = (count: number, one: string, more: string) =>
  count === 0 ? [] : [`${count} ${count === 1 ? one : more}`];

/** `GSE1 lists no samples of its own.` */
export function listNoSamples(studies: readonly string[]): string {
  return studies.length === 1
    ? `${studies[0]} lists no samples of its own.`
    : `${studies.join(', ')} list no samples of their own.`;
}

/**
 * Those of `studies` that list no samples, by what the search index counts under each accession: the study, its
 * samples, and their platforms. One that was not counted is left out.
 */
export function studiesWithoutSamples(
  studies: readonly string[],
  termCounts: readonly TermCount[][],
): string[] {
  const alone = new Set(
    termCounts.flat().flatMap(({ term, count }) => (count === 1 ? [term.replaceAll('"', '')] : [])),
  );
  return studies.filter((study) => alone.has(`${study}[ACCN]`));
}

/** That the study lists no samples, and whose data it analyzes when its record links any. */
export function describeNoSamples({ accession, reanalysisOf }: StudyRecord): string {
  const sentence = listNoSamples([accession]);
  if (reanalysisOf.length === 0) return sentence;
  if (reanalysisOf.length <= MAX_NAMED) {
    return `${sentence} It reanalyzes the data of ${reanalysisOf.join(', ')}, which ncbigeo_get_samples reads.`;
  }
  const studies = reanalysisOf.filter((accession) => accession.startsWith('GSE')).length;
  const used = [
    ...counted(studies, 'study', 'studies'),
    ...counted(reanalysisOf.length - studies, 'sample', 'samples'),
  ].join(' and ');
  return `${sentence} It reanalyzes the data of ${used}, which ncbigeo_get_samples reads: ncbigeo_get_study lists them in reanalysisOf.`;
}

/** The record of a study whose sheet is empty. The sheet can be kept for longer than the record, which is a gap when it cannot be read again. */
async function recordOf(
  study: string,
  gaps: Gap[],
  ctx: Context,
): Promise<StudyRecord | undefined> {
  const { records } = getServices();
  return (await optionalPart('study record', gaps, ctx, (part) => records.study(study, part)))
    ?.study;
}

/** {@link describeNoSamples} for a study whose sheet is empty. */
export async function describeEmptySheet(
  study: string,
  gaps: Gap[],
  ctx: Context,
): Promise<string> {
  const record = await recordOf(study, gaps, ctx);
  return record ? describeNoSamples(record) : listNoSamples([study]);
}

/** The answer to a request for the sample sheet of such a study: {@link describeNoSamples}, and where its tables are. */
export async function explainNoSamples(study: string, gaps: Gap[], ctx: Context): Promise<string> {
  const { listing } = getServices();
  const [record, files] = await Promise.all([
    recordOf(study, gaps, ctx),
    optionalPart('supplementary files', gaps, ctx, async (part) => {
      const folder = staticDirectory({ kind: 'GSE', id: study }, 'suppl');
      return (await listing.directory(folder, part)) ?? [];
    }),
  ]);
  const sentences = [record ? describeNoSamples(record) : listNoSamples([study])];
  const parts = record?.superSeriesOf.join(', ');
  if (parts) {
    sentences.push(`It is a SuperSeries: open its parts, ${parts}, with ncbigeo_get_study.`);
  }
  if (!files) {
    sentences.push('Its files could not be listed: try ncbigeo_list_files.');
    // Such a study has no archive of its samples' files, so these are all of them.
  } else if (valueTables(files, files).length > 0) {
    sentences.push(
      'Its tables are in submitterTables of ncbigeo_get_study: read them with ncbigeo_read_file.',
    );
  }
  return sentences.join(' ');
}
