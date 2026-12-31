/**
 * @fileoverview A study's sample sheet and matrices together, which matrix answers for which sample, and what to say when none has values.
 * @module mcp-server/tools/study-matrices
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { NCBI_COUNTS_PART } from '@/services/matrix/matrix-service.js';
import { entrezUid, staticDirectory } from '@/services/ncbi/accession.js';
import { optionalPart } from '@/services/ncbi/call-budget.js';
import type {
  EntrezSummary,
  Gap,
  MatrixRef,
  RemoteFile,
  Sample,
  SampleSheet,
} from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';
import { cellMatrixAdvice, isReadme, valueTables } from './study-data.js';

export type ValueType = MatrixRef['valueType'];

/** Every kind of value, in the order results list them. */
export const VALUE_TYPES = [
  'tpm',
  'fpkm',
  'raw_count',
  'submitter',
] as const satisfies readonly ValueType[];

export interface StudySource {
  gaps: Gap[];
  /** Present when GEO offers its own analysis page for the study. */
  geo2rUrl?: string;
  /** Matrices with values. A gap names one that could not be found out about. */
  matrices: MatrixRef[];
  sheet: SampleSheet;
}

/** GEO's own analysis page of the study, as a field to spread: `{}` when its summary offers none. */
export function geo2rLink(
  study: string,
  summaries: ReadonlyMap<string, EntrezSummary> | undefined,
): { geo2rUrl?: string } {
  return summaries?.get(entrezUid(study))?.geo2r
    ? { geo2rUrl: `https://www.ncbi.nlm.nih.gov/geo/geo2r/?acc=${study}` }
    : {};
}

/** Reads what a study has. Throws the `accession_*` reasons. */
export async function openStudy(study: string, ctx: Context): Promise<StudySource> {
  const { entrez, matrices, sheets } = getServices();
  const gaps: Gap[] = [];
  // The sheet and the matrices both start from the headers, which are kept once they have arrived.
  await sheets.headers(study, ctx);
  const [sheet, located, summaries] = await Promise.all([
    sheets.sheet(study, ctx),
    matrices.locate(study, ctx),
    optionalPart('GEO2R link', gaps, ctx, (part) => entrez.summaries([entrezUid(study)], part)),
  ]);
  return {
    sheet,
    matrices: located.matrices,
    gaps: distinctGaps([...sheet.gaps, ...located.gaps, ...gaps]),
    ...geo2rLink(study, summaries),
  };
}

/**
 * Those of the samples and platforms `asked` for that the study does not list. A sheet with gaps can lack some
 * that it does, so what such a sheet has not got is looked up in the study's record.
 */
export async function notInStudy(
  study: string,
  { samples, platforms, gaps }: SampleSheet,
  asked: readonly string[],
  ctx: Context,
): Promise<string[]> {
  const inSheet = new Set([...platforms, ...samples.map(({ gsm }) => gsm)]);
  const absent = asked.filter((accession) => !inSheet.has(accession));
  if (absent.length === 0 || gaps.length === 0) return absent;
  const { study: record } = await getServices().records.study(study, ctx);
  const listed = new Set([...record.platforms, ...record.sampleIds]);
  return absent.filter((accession) => !listed.has(accession));
}

/** One entry for a failure that several parts of a call met. */
export function distinctGaps(gaps: readonly Gap[]): Gap[] {
  return [...new Map(gaps.map((gap) => [`${gap.part}\n${gap.reason}`, gap])).values()];
}

/** The matrices of the kind asked for: TPM and every Series Matrix when none is. */
export function chooseMatrices(
  matrices: readonly MatrixRef[],
  values: ValueType | undefined,
): MatrixRef[] {
  return matrices.filter(({ valueType }) =>
    values ? valueType === values : valueType === 'tpm' || valueType === 'submitter',
  );
}

/** The gap that leaves open whether the study has a matrix of the kind asked for, when none was found. */
export function gapInMatrices(
  gaps: readonly Gap[],
  values: ValueType | undefined,
): Gap | undefined {
  const concernsCounts = ({ part }: Gap) => part.startsWith(NCBI_COUNTS_PART);
  const concernsSeries = ({ part }: Gap) => /^matrix files of |_series_matrix/.test(part);
  return gaps.find(
    (gap) =>
      (values !== 'submitter' && concernsCounts(gap)) ||
      ((values === undefined || values === 'submitter') && concernsSeries(gap)),
  );
}

/**
 * The selected samples each matrix answers for, in sheet order. A sample no file holds goes to the matrix of its
 * platform or, when that has none, to NCBI's counts, which leave out samples they should cover: there it shows as
 * missing. Samples of a platform whose own matrix is not among `chosen` are in no list, and a matrix without a
 * sample is left out.
 */
export function assignSamples(
  chosen: readonly MatrixRef[],
  located: readonly MatrixRef[],
  selected: readonly Sample[],
): Map<MatrixRef, Sample[]> {
  const files = chosen.map((ref) => ({ ref, sampleIds: new Set(ref.sampleIds) }));
  const withMatrix = new Set(located.flatMap(({ platform }) => platform ?? []));
  const assigned = new Map<MatrixRef, Sample[]>(chosen.map((ref) => [ref, []]));
  for (const sample of selected) {
    const holders = files.filter(({ sampleIds }) => sampleIds.has(sample.gsm));
    const standIn = withMatrix.has(sample.platform)
      ? chosen.find(({ platform }) => platform === sample.platform)
      : chosen.find(({ source }) => source === 'ncbi_counts');
    const homes = holders.length > 0 ? holders.map(({ ref }) => ref) : [standIn];
    for (const home of homes) if (home) assigned.get(home)?.push(sample);
  }
  return new Map([...assigned].filter(([, samples]) => samples.length > 0));
}

/** Readable tables of the whole study, and what to do in place of reading a matrix. */
export interface Alternative {
  candidateFiles?: Pick<RemoteFile, 'name' | 'sizeBytes' | 'url'>[];
  guidance: string;
}

/**
 * Where the values may be when the study has no matrix. `about` opens the guidance: a sentence that says what is
 * missing.
 */
export async function findAlternative(
  study: string,
  about: string,
  gaps: Gap[],
  ctx: Context,
): Promise<Alternative> {
  const { listing } = getServices();
  const [parts, files, archived] = await Promise.all([
    partsOf(study, gaps, ctx),
    optionalPart('supplementary files', gaps, ctx, async (part) => {
      const folder = staticDirectory({ kind: 'GSE', id: study }, 'suppl');
      return (await listing.directory(folder, part)) ?? [];
    }),
    optionalPart(
      'per-sample files',
      gaps,
      ctx,
      async (part) => (await listing.fileList(study, part)) ?? [],
    ),
  ]);
  const all = [...(files ?? []), ...(archived ?? [])];
  const tables = valueTables(files ?? [], all);
  const candidates = tables.length > 0 && {
    candidateFiles: tables.map(({ name, sizeBytes, url }) => ({
      name,
      ...(sizeBytes !== undefined && { sizeBytes }),
      ...(url && { url }),
    })),
  };

  if (parts.length > 0) {
    return {
      ...candidates,
      guidance: `${about} ${study} is a SuperSeries: call again with one of its parts, ${parts.join(', ')}.`,
    };
  }
  if (candidates) {
    return {
      ...candidates,
      guidance: `${about} Read the submitter's tables in candidateFiles with ncbigeo_read_file.`,
    };
  }
  if (!files || !archived) {
    return { guidance: `${about} Its files could not be listed: try ncbigeo_list_files.` };
  }
  const ofSamples = archived.filter(({ level }) => level === 'sample');
  if (valueTables(ofSamples, all).length > 0) {
    return {
      guidance: `${about} Its tables are per sample: list them with ncbigeo_list_files, level: sample, and read them with ncbigeo_read_file.`,
    };
  }
  const advice = cellMatrixAdvice([...files, ...ofSamples]);
  if (advice) return { guidance: `${about} ${advice}` };
  if (all.some(isReadme)) return { guidance: about };
  return {
    guidance: `${about} It has no table that ncbigeo_read_file can read either. ncbigeo_list_files lists every file it has.`,
  };
}

/** The studies a SuperSeries is made of; none for any other study. */
async function partsOf(study: string, gaps: Gap[], ctx: Context): Promise<string[]> {
  const { records, sheets } = getServices();
  const { headers } = await sheets.headers(study, ctx);
  const [header] = headers;
  if (header) return header.superSeriesOf;
  const record = await optionalPart('study record', gaps, ctx, (part) =>
    records.study(study, part),
  );
  return record?.study.superSeriesOf ?? [];
}
