/**
 * @fileoverview The sample sheet a call is about, and the samples it asked for that are not in it: withheld or deleted by GEO, of another study, or left for the next call.
 * @module mcp-server/tools/sheet-lookup
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { entrezUid } from '@/services/ncbi/accession.js';
import { optionalPart } from '@/services/ncbi/call-budget.js';
import type { Gap, SampleSheet, UnavailableSample } from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';
import { notInStudy } from './study-matrices.js';

/** Samples whose state is looked up one by one. Of the rest it is known only that the study does not list them. */
const MAX_STATE_LOOKUPS = 20;

export interface SheetLookup {
  /** Samples to ask for in the next call. */
  deferred: string[];
  /** The sheet's own gaps, and those of the lookups. */
  gaps: Gap[];
  sheet: SampleSheet;
  unavailable: UnavailableSample[];
}

/**
 * The whole sheet of `study` or, without one, a sheet of the samples in `asked`. Throws the `accession_*` reasons
 * for a study. A sample that cannot be read is in `unavailable`, never an error.
 */
export async function readSheet(
  study: string | undefined,
  asked: string[],
  ctx: Context,
): Promise<SheetLookup> {
  const { sheets } = getServices();
  if (study === undefined) {
    const found = await sheets.sheetForSamples(asked, ctx);
    return { ...found, gaps: found.sheet.gaps };
  }
  const sheet = await sheets.sheet(study, ctx);
  const gaps = [...sheet.gaps];
  const unavailable = await explainAbsent(study, sheet, asked, gaps, ctx);
  return { sheet, unavailable, deferred: [], gaps };
}

/** Why the sheet lacks some of `asked`. One that the study lists and the sheet could not be given is `unknown`. */
async function explainAbsent(
  study: string,
  sheet: SampleSheet,
  asked: readonly string[],
  gaps: Gap[],
  ctx: Context,
): Promise<UnavailableSample[]> {
  const inSheet = new Set(sheet.samples.map(({ gsm }) => gsm));
  const absent = asked.filter((gsm) => !inSheet.has(gsm));
  if (absent.length === 0) return [];
  const foreign = await optionalPart(`samples that ${study} lists`, gaps, ctx, (part) =>
    notInStudy(study, sheet, absent, part),
  );
  const states = await statesOf(foreign ?? [], gaps, ctx);
  const isForeign = new Set(foreign);
  return absent.map(
    (gsm) => states.get(gsm) ?? { gsm, state: isForeign.has(gsm) ? 'not_in_study' : 'unknown' },
  );
}

/** The state of each sample that GEO does not show. One with a summary is public, in another study. */
async function statesOf(
  gsms: readonly string[],
  gaps: Gap[],
  ctx: Context,
): Promise<Map<string, UnavailableSample>> {
  const states = new Map<string, UnavailableSample>();
  if (gsms.length === 0) return states;
  const { entrez, records } = getServices();
  const summaries = await optionalPart('sample index', gaps, ctx, (part) =>
    entrez.summaries(gsms.map(entrezUid), part),
  );
  const lookupGaps: Gap[] = [];
  const unindexed = gsms.filter((gsm) => !summaries?.has(entrezUid(gsm)));
  await Promise.all(
    unindexed.slice(0, MAX_STATE_LOOKUPS).map(async (gsm) => {
      const found = await optionalPart('sample states', lookupGaps, ctx, (part) =>
        records.state({ kind: 'GSM', id: gsm }, part),
      );
      if (!found || found.state === 'found') return;
      const date =
        found.state === 'private'
          ? found.releaseDate
          : found.state === 'deleted'
            ? found.deletedOn
            : undefined;
      states.set(gsm, { gsm, state: found.state, ...(date && { date }) });
    }),
  );
  // One failure of the host stands for all lookups that met it.
  gaps.push(...lookupGaps.slice(0, 1));
  return states;
}
