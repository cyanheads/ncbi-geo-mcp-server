/**
 * @fileoverview The load of submitter tables into SQL, after the samples table of the study they belong to.
 * @module mcp-server/tools/file-stage
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { optionalPart } from '@/services/ncbi/call-budget.js';
import type {
  Gap,
  OpenTable,
  SampleMatch,
  SampleSheet,
  StageTarget,
  TableSelection,
} from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';
import { type FileSheets, studyOf } from './file-samples.js';
import type { Notices } from './notices.js';

/** The studies that every one of the samples is in. */
function studiesHolding(gsms: readonly string[], { samples }: SampleSheet): string[] {
  const studiesOf = new Map(samples.map(({ gsm, studies }) => [gsm, studies]));
  const [first = [], ...others] = gsms.map((gsm) => studiesOf.get(gsm) ?? []);
  return first.filter((study) => others.every((studies) => studies.includes(study)));
}

/**
 * Loads the whole samples table of each study the tables belong to, but for a study that lists no samples. Files of
 * single samples belong to the study that holds all of them, and get none when no study does.
 */
async function stageSheets(
  tables: readonly OpenTable[],
  { ofStudies, ofSamples }: FileSheets,
  target: StageTarget,
  notices: Notices,
  gaps: Gap[],
  ctx: Context,
): Promise<void> {
  const { sheets, staging } = getServices();
  const own = new Set(tables.flatMap(({ file }) => studyOf(file) ?? []));
  const wanted = new Map(
    [...ofStudies].filter(([study, { samples }]) => own.has(study) && samples.length > 0),
  );

  const gsms = tables.flatMap(({ file }) => file.gsm ?? []);
  if (gsms.length > 0 && ofSamples) {
    const holding = studiesHolding(gsms, ofSamples);
    if (holding.length === 0) {
      notices.add('No study holds the samples of all these files, so no samples were staged.');
    } else if (!holding.some((study) => wanted.has(study))) {
      // Of several, such as a study and its SuperSeries, the one the samples were read from.
      const study = holding.find((gse) => ofSamples.studies.includes(gse)) ?? holding[0] ?? '';
      const sheet = await optionalPart(`samples table of ${study}`, gaps, ctx, (part) =>
        sheets.sheet(study, part),
      );
      if (sheet) wanted.set(study, sheet);
    }
  }
  for (const sheet of wanted.values()) await staging.samples(sheet, undefined, target, ctx);
}

/** The match without the columns that belong to one sample in one file and to another in the next. */
function oneSampleEach(match: SampleMatch): SampleMatch {
  const samplesOf = Map.groupBy(match.matched, ({ column }) => column);
  return {
    ...match,
    matched: match.matched.filter(({ column }) => samplesOf.get(column)?.length === 1),
  };
}

/** Loads the samples, then the rows and columns `selection` keeps of the tables. `selectsRows` is false when it keeps none. */
export async function stageFiles(
  tables: OpenTable[],
  {
    sheets,
    match,
    selection,
    selectsRows,
  }: {
    match: SampleMatch | undefined;
    selection: TableSelection;
    selectsRows: boolean;
    sheets: FileSheets;
  },
  target: StageTarget,
  notices: Notices,
  gaps: Gap[],
  ctx: Context,
): Promise<void> {
  // Files of single samples take their study from this table, so it goes first.
  await stageSheets(tables, sheets, target, notices, gaps, ctx);
  if (selectsRows) {
    const staged = match && oneSampleEach(match);
    await getServices().staging.file(tables, staged, selection, target, ctx);
  } else {
    notices.add('No row was selected, so no table of the files was staged.');
  }
}
