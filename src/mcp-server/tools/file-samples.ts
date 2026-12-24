/**
 * @fileoverview The sample sheets behind submitter files: which columns belong to which sample, and what the submitter says about how the values were made.
 * @module mcp-server/tools/file-samples
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { matchTable } from '@/services/files/column-match.js';
import { optionalPart, reasonOf } from '@/services/ncbi/call-budget.js';
import type {
  Gap,
  OpenTable,
  ProcessingNote,
  RemoteFile,
  Sample,
  SampleMatch,
  SampleSheet,
  UnavailableSample,
} from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';
import type { FileColumn } from './file-columns.js';
import { describeEmptySheet } from './no-samples.js';
import type { Notices } from './notices.js';

/** The study whose folder a file is in; `undefined` for a file of one sample. */
export function studyOf({ url = '' }: RemoteFile): string | undefined {
  return /\/series\/[^/]+\/(GSE\d+)\//.exec(url)?.[1];
}

/** A sentence on a sample whose record GEO does not show. */
function whyAbsent({ gsm, state, date }: UnavailableSample): string {
  switch (state) {
    case 'private':
      return `${gsm} is private${date ? ` until ${date}` : ''}.`;
    case 'deleted':
      return `GEO deleted ${gsm}${date ? ` on ${date}` : ''}.`;
    case 'not_found':
      return `GEO has no sample ${gsm}.`;
    default:
      return `The record of ${gsm} could not be read.`;
  }
}

export interface FileSheets {
  /** A sentence on each study and sample here whose record GEO does not show. */
  absent: string[];
  /** The samples that have files of their own, from however many studies. */
  ofSamples?: SampleSheet;
  /** The whole sheet of each study that has a file here. */
  ofStudies: ReadonlyMap<string, SampleSheet>;
}

/**
 * Reads the sheets of the studies and samples the files belong to. What cannot be read is a gap, a study that GEO
 * has withdrawn included, since its files can outlast its record.
 */
export async function readSheets(
  files: readonly RemoteFile[],
  gaps: Gap[],
  ctx: Context,
): Promise<FileSheets> {
  const { sheets } = getServices();
  const studies = new Set(files.flatMap((file) => studyOf(file) ?? []));
  const gsms = new Set(files.flatMap(({ gsm }) => gsm ?? []));

  const absent: string[] = [];
  const read = <T>(part: string, open: (partCtx: Context) => Promise<T>) =>
    optionalPart(part, gaps, ctx, async (partCtx) => {
      try {
        return await open(partCtx);
      } catch (error) {
        if (!(error instanceof Error && reasonOf(error)?.startsWith('accession_'))) throw error;
        absent.push(error.message);
        gaps.push({ part, reason: error.message });
        return;
      }
    });

  const [ofSamples, ...ofStudies] = await Promise.all([
    gsms.size > 0
      ? read('samples of the files', (part) => sheets.sheetForSamples([...gsms], part))
      : undefined,
    ...Array.from(studies, async (study) => {
      const sheet = await read(`samples of ${study}`, (part) => sheets.sheet(study, part));
      return sheet && ([study, sheet] as const);
    }),
  ]);
  const found = ofStudies.filter((entry) => entry !== undefined);
  gaps.push(...found.flatMap(([, sheet]) => sheet.gaps), ...(ofSamples?.sheet.gaps ?? []));
  for (const sample of ofSamples?.unavailable ?? []) {
    const reason = whyAbsent(sample);
    absent.push(reason);
    gaps.push({ part: `record of ${sample.gsm}`, reason });
  }
  for (const gsm of ofSamples?.deferred ?? []) {
    gaps.push({ part: `record of ${gsm}`, reason: 'It was not read in the time this call had.' });
  }
  return { absent, ofStudies: new Map(found), ...(ofSamples && { ofSamples: ofSamples.sheet }) };
}

/** The sheet a file's samples are in: that of its study or, for a file of one sample, of all such files. */
function sheetOf(file: RemoteFile, { ofStudies, ofSamples }: FileSheets): SampleSheet | undefined {
  return file.gsm ? ofSamples : ofStudies.get(studyOf(file) ?? '');
}

/** The scientific names of the organisms the tables are about, for looking up genes in them. */
export function organismsOf(tables: readonly OpenTable[], sheets: FileSheets): string[] {
  return [...new Set(tables.flatMap(({ file }) => sheetOf(file, sheets)?.organisms ?? []))];
}

/** An open table with its sample columns marked, and the match that marked them. A file of one sample has none. */
export interface MatchedTable extends OpenTable {
  match?: SampleMatch;
}

/** Matches the columns of a study's file with the samples of that study, when it lists any. */
export function matchFile(table: OpenTable, sheets: FileSheets): MatchedTable {
  const sheet = table.file.gsm ? undefined : sheetOf(table.file, sheets);
  if (!sheet || sheet.samples.length === 0) return table;
  const matched = matchTable(table, sheet);
  return { ...matched.table, match: matched.match };
}

/** Names each study with a table here whose record lists no samples. */
export async function addNoSamplesNotices(
  tables: readonly OpenTable[],
  { ofStudies }: FileSheets,
  notices: Notices,
  gaps: Gap[],
  ctx: Context,
): Promise<void> {
  for (const study of new Set(tables.flatMap(({ file }) => studyOf(file) ?? []))) {
    if (ofStudies.get(study)?.samples.length !== 0) continue;
    notices.add(await describeEmptySheet(study, gaps, ctx));
  }
}

const distinct = <T>(items: readonly T[], keyOf: (item: T) => string): T[] => [
  ...new Map(items.map((item) => [keyOf(item), item])).values(),
];

type ColumnSample = SampleMatch['matched'][number];

const distinctSamples = (matched: readonly ColumnSample[]) =>
  distinct(matched, ({ column, gsm }) => `${gsm} ${column}`);

/** The samples of the columns `shown`, by each file's own names for them. */
export function samplesOfColumns(
  tables: readonly MatchedTable[],
  shown: readonly FileColumn[],
): ColumnSample[] {
  const matched = tables.flatMap(({ columns, match }) => {
    const names = new Set(shown.flatMap(({ position }) => columns[position]?.name ?? []));
    return match?.matched.filter(({ column }) => names.has(column)) ?? [];
  });
  return distinctSamples(matched);
}

/** What the matches of several files say together. A sample is unmatched when no file has a column for it. */
export function joinMatches(tables: readonly MatchedTable[]): SampleMatch | undefined {
  const matches = tables.flatMap(({ match }) => match ?? []);
  const [first, ...others] = matches;
  if (!first || others.length === 0) return first;
  const matched = distinctSamples(matches.flatMap((match) => match.matched));
  const withColumn = new Set(matched.map(({ gsm }) => gsm));
  const rules = new Set(matches.flatMap(({ rule }) => rule ?? []));
  const skipped = new Set(matches.flatMap(({ skippedAccessions = [] }) => skippedAccessions));
  return {
    ...(rules.size > 0 && { rule: [...rules].join('; ') }),
    matched,
    unmatchedColumns: [...new Set(matches.flatMap(({ unmatchedColumns }) => unmatchedColumns))],
    unmatchedSamples: distinct(
      matches.flatMap(({ unmatchedSamples }) => unmatchedSamples),
      ({ gsm }) => gsm,
    ).filter(({ gsm }) => !withColumn.has(gsm)),
    ...(skipped.size > 0 && { skippedAccessions: [...skipped] }),
  };
}

/**
 * The processing notes of the samples in the tables: of the matched ones, or of a whole study when none of its
 * samples could be matched.
 */
export function processingOf(
  tables: readonly MatchedTable[],
  sheets: FileSheets,
): ProcessingNote[] {
  const concerned = new Map<string, Sample>();
  for (const { file, match } of tables) {
    const gsms = new Set(file.gsm ? [file.gsm] : match?.matched.map(({ gsm }) => gsm));
    for (const sample of sheetOf(file, sheets)?.samples ?? []) {
      if (gsms.size === 0 || gsms.has(sample.gsm)) concerned.set(sample.gsm, sample);
    }
  }
  return getServices().sheets.processing([...concerned.values()]);
}
