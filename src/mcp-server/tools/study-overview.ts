/**
 * @fileoverview The parts of `ncbigeo_get_study` that follow the study's record, read side by side so that a host that fails costs only its own part.
 * @module mcp-server/tools/study-overview
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { accessionUrl, entrezUid, staticDirectory } from '@/services/ncbi/accession.js';
import { optionalPart } from '@/services/ncbi/call-budget.js';
import type {
  EntrezSummary,
  Gap,
  MatrixHeader,
  MatrixRef,
  RemoteFile,
  SampleSheet,
  StudyRecord,
} from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';
import { describeNoSamples } from './no-samples.js';
import type { Notices } from './notices.js';
import { totalFileTypes } from './shared-output.js';
import {
  cellMatrixAdvice,
  countedSamples,
  isReadme,
  libraryGroups,
  type StandardMatrix,
  samplesIn,
  singleCellEvidence,
  standardMatrices,
  valueTables,
} from './study-data.js';
import { gapInMatrices, geo2rLink } from './study-matrices.js';
import type { StudyOutput } from './study-output.js';

/** Tables listed for a study; `ncbigeo_list_files` has the rest. */
const TABLES_LISTED = 25;

type FoundParts = Required<Pick<StudyOutput, 'study' | 'data'>> &
  Pick<StudyOutput, 'samples' | 'truncated' | 'namedInArticles'>;

/** What was read. A part is `undefined` when a gap says why it is missing. */
interface Readings {
  /** The raw archive's own row, and its members. Empty when the study has no archive. */
  archive: RemoteFile[] | undefined;
  countFiles: MatrixRef[];
  files: RemoteFile[] | undefined;
  headers: MatrixHeader[];
  sheet: SampleSheet | undefined;
  /** By Entrez UID. */
  summaries: Map<string, EntrezSummary> | undefined;
}

/** Reads and shapes everything but the record, and adds what a reader should know first. */
export async function describeStudy(
  record: StudyRecord,
  valueLimit: number,
  gaps: Gap[],
  notices: Notices,
  ctx: Context,
): Promise<FoundParts> {
  const [readings, namedInArticles] = await Promise.all([
    readParts(record, gaps, ctx),
    record.pmids.length === 0
      ? getServices().entrez.articlesNaming(record.accession, gaps, ctx)
      : undefined,
  ]);
  if (namedInArticles?.total) {
    notices.add(
      'These articles mention the study and may reuse its data. Compare authors, titles and dates before attributing the deposit.',
    );
  }
  const { archive = [], countFiles, files = [], headers, sheet, summaries } = readings;

  const matrices = standardMatrices(record, countFiles, headers, sheet, {
    hasUnreadHeader: gapInMatrices(gaps, 'submitter') !== undefined,
  });
  const members = archive.filter(({ level, inArchive }) => level === 'sample' || inArchive);
  const tables = valueTables(files, [...files, ...members]);
  const sampleFiles = members.filter(({ level }) => level === 'sample');
  const submitted = [...files.filter(({ origin }) => origin === 'submitter'), ...members];

  const samples = sheet && {
    count: sheet.samples.length,
    twoChannel: sheet.twoChannel,
    attributes: getServices().sheets.summarize(sheet, sheet.samples, valueLimit),
    library: libraryGroups(sheet),
  };

  addNotices({ record, matrices, tables, sampleFiles, readings, gaps }, notices);
  if (samples && samples.count > 1 && !samples.attributes.some(({ varies }) => varies)) {
    notices.add(
      'No attribute separates these samples. Compare titles and descriptions with ncbigeo_get_samples.',
    );
  }

  return {
    study: studyFields(record, summaries),
    ...(namedInArticles && { namedInArticles }),
    ...(samples && { samples }),
    data: {
      // What could not be listed is left out: an empty list or a zero would say that there is nothing.
      ...((matrices.length > 0 || !gapInMatrices(gaps, undefined)) && {
        standardMatrices: matrices,
      }),
      // A count file that was not read can hold other samples than the rest.
      ...(!gapInMatrices(gaps, 'raw_count') && countedSamples(record, countFiles)),
      ...(readings.files && {
        submitterTables: tables.slice(0, TABLES_LISTED),
        submitterTablesTotal: tables.length,
      }),
      ...(readings.files && readings.archive && { filesByType: totalFileTypes(submitted) }),
      ...(sampleFiles.length > 0 && { sampleFiles: countAndSize(sampleFiles) }),
      singleCellEvidence: singleCellEvidence(record, sheet, submitted),
      ...geo2rLink(record.accession, summaries),
    },
    truncated: samples?.attributes.some(({ valuesOmitted }) => valuesOmitted > 0) ?? false,
  };
}

/** Files counted, with their sizes added up when every one is known. */
function countAndSize(files: readonly RemoteFile[]): { count: number; totalBytes?: number } {
  const sizes = files.flatMap(({ sizeBytes }) => sizeBytes ?? []);
  return {
    count: files.length,
    ...(sizes.length === files.length && { totalBytes: sizes.reduce((sum, size) => sum + size) }),
  };
}

async function readParts(
  { accession, platforms }: StudyRecord,
  gaps: Gap[],
  ctx: Context,
): Promise<Readings> {
  const { entrez, listing } = getServices();
  const folder = staticDirectory({ kind: 'GSE', id: accession }, 'suppl');
  const [summaries, matrices, files, archive] = await Promise.all([
    optionalPart('platform names and GEO2R link', gaps, ctx, (part) =>
      entrez.summaries([accession, ...platforms].map(entrezUid), part),
    ),
    readMatrices(accession, gaps, ctx),
    optionalPart(
      "the study's own files",
      gaps,
      ctx,
      async (part) => (await listing.directory(folder, part)) ?? [],
    ),
    optionalPart(
      'files of single samples',
      gaps,
      ctx,
      async (part) => (await listing.fileList(accession, part)) ?? [],
    ),
  ]);
  return { ...matrices, summaries, files, archive };
}

async function readMatrices(
  study: string,
  gaps: Gap[],
  ctx: Context,
): Promise<Pick<Readings, 'countFiles' | 'headers' | 'sheet'>> {
  const { matrices, sheets } = getServices();
  // The sheet and the count files both ask for the headers, which are kept once they have arrived.
  const { headers, gaps: headerGaps } = await sheets.headers(study, ctx);
  const [sheet, located] = await Promise.all([
    optionalPart('samples', gaps, ctx, (part) => sheets.sheet(study, part)),
    matrices.locate(study, ctx),
  ]);
  gaps.push(...headerGaps, ...(sheet?.gaps ?? []), ...located.gaps);
  // `locate` leaves out a Series Matrix with an empty table, which a caller has to hear about.
  const countFiles = located.matrices.filter(({ source }) => source === 'ncbi_counts');
  return { headers, sheet, countFiles };
}

/** The record as returned: samples as a count, and platforms with the names Entrez has for them. */
function studyFields(record: StudyRecord, summaries: Readings['summaries']): FoundParts['study'] {
  const { sampleIds, platforms, ...fields } = record;
  return {
    ...fields,
    url: accessionUrl(record.accession),
    sampleCount: sampleIds.length,
    platforms: platforms.map((accession) => {
      const { title, technology, organisms = [] } = summaries?.get(entrezUid(accession)) ?? {};
      return {
        accession,
        ...(title && { title }),
        ...(technology && { technology }),
        organisms: [...organisms],
      };
    }),
  };
}

interface Findings {
  gaps: readonly Gap[];
  matrices: readonly StandardMatrix[];
  readings: Readings;
  record: StudyRecord;
  sampleFiles: readonly RemoteFile[];
  tables: readonly RemoteFile[];
}

function addNotices(
  { record, matrices, tables, sampleFiles, readings, gaps }: Findings,
  notices: Notices,
): void {
  const parts = record.superSeriesOf.join(', ');
  const hasSamples = record.sampleIds.length > 0;
  if (!hasSamples) {
    notices.add(describeNoSamples(record));
  } else if (parts) {
    notices.add(`This SuperSeries repeats the samples of ${parts}. Count them once.`);
  }
  const counts = matrices.find(({ source }) => source === 'ncbi_counts');
  if (counts?.samplesMissingTotal) {
    notices.add(`NCBI's count matrix leaves out ${samplesIn(counts.samplesMissingTotal)}.`);
  }
  if (tables.length > TABLES_LISTED) {
    notices.add(
      `submitterTables has the first ${TABLES_LISTED} of ${tables.length} tables. ncbigeo_list_files lists them all.`,
    );
  }

  // A matrix that could not be looked for may still exist.
  if (matrices.some(({ readable }) => readable) || gapInMatrices(gaps, undefined)) return;
  const tooLarge = matrices.filter(({ hasValues }) => hasValues).length;
  const none =
    tooLarge === 0
      ? 'No standard matrix of this study has values.'
      : tooLarge === 1
        ? 'The matrix with values is over the 300 MB read limit: download it from its url.'
        : 'The matrices with values are over the 300 MB read limit: download them from their urls.';
  const { files, archive } = readings;
  if (tables.length > 0) {
    notices.add(`${none} Read submitterTables with ncbigeo_read_file.`);
  } else if (parts) {
    // The parts of a SuperSeries without samples have none either, and so no matrix.
    const what = hasSamples ? 'one' : 'a table';
    notices.add(`${none} The study's parts may have ${what} to read: ${parts}.`);
  } else if (files && valueTables(sampleFiles, [...files, ...sampleFiles]).length > 0) {
    notices.add(
      `${none} The study's tables are per sample: list them with ncbigeo_list_files, level: sample, and read them with ncbigeo_read_file.`,
    );
  } else if (files && archive) {
    const all = [...files, ...sampleFiles];
    const advice = cellMatrixAdvice(all);
    if (advice) notices.add(`${none} ${advice}`);
    else if (all.some(isReadme)) notices.add(none);
    else
      notices.add(
        `${none} The study has no table to read either. ncbigeo_list_files lists every file.`,
      );
  }
}
