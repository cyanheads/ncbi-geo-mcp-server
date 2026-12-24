/**
 * @fileoverview From a study, sample, or DataSet accession to one study's record, or to the reason there is none and what to do next.
 * @module mcp-server/tools/study-lookup
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { entrezUid, requireAccession, staticDirectory } from '@/services/ncbi/accession.js';
import { optionalPart, reasonOf } from '@/services/ncbi/call-budget.js';
import { EUTILS_HOST, VIEWER_HOST } from '@/services/ncbi/hosts.js';
import type { Accession, AccessionState, Gap, StudyRecord } from '@/services/ncbi/types.js';
import { upstreamUnavailable } from '@/services/ncbi/upstream-errors.js';
import { getServices } from '@/services/services.js';
import type { Notices } from './notices.js';

type MissingState = Exclude<AccessionState, { state: 'found' }>;

/** A study's record, or why there is none. A miss is an answer, so it carries the next step and is not thrown. */
export type StudyLookup =
  | { outcome: 'found'; gaps: Gap[]; record: StudyRecord }
  | {
      outcome: MissingState['state'];
      deletedOn?: string;
      gaps: Gap[];
      guidance: string;
      releaseDate?: string;
    }
  | {
      outcome: 'several_studies';
      candidates: { accession: string; title?: string }[];
      gaps: Gap[];
      guidance: string;
    };

/**
 * Finds the study `input` names or belongs to. A notice names the study when `input` is a sample or a DataSet.
 * Throws `invalid_accession`, and the upstream failures when GEO cannot be asked.
 */
export async function findStudy(
  input: string,
  notices: Notices,
  ctx: Context,
): Promise<StudyLookup> {
  const accession = requireAccession(input, 'GSE', 'GSM', 'GDS');
  if (accession.kind === 'GSE') return await readRecord(accession.id, ctx);

  const home = await (accession.kind === 'GSM'
    ? studiesOfSample(accession, ctx)
    : studiesOfDataSet(accession, ctx));
  if (!Array.isArray(home)) return missed(home);
  const [study, ...others] = home;
  if (study === undefined) {
    const host = accession.kind === 'GSM' ? VIEWER_HOST : EUTILS_HOST;
    throw upstreamUnavailable(host, `names no study for ${accession.id}`);
  }
  if (others.length > 0) return await severalStudies(accession, home, ctx);
  notices.add(`${accession.id} belongs to ${study}, which this result is about.`);
  return await readRecord(study, ctx);
}

async function readRecord(gse: string, ctx: Context): Promise<StudyLookup> {
  try {
    const { study, gaps } = await getServices().records.study(gse, ctx);
    return { outcome: 'found', record: study, gaps };
  } catch (error) {
    const state = stateIn(error);
    if (!state) throw error;
    return missed(state);
  }
}

/** The state behind an `accession_*` failure; `undefined` for any other error. */
function stateIn(error: unknown): MissingState | undefined {
  if (!(error instanceof McpError)) return;
  const { message, data } = error;
  const dateIn = (value: unknown) => (typeof value === 'string' ? value : undefined);
  const releaseDate = dateIn(data?.releaseDate);
  const deletedOn = dateIn(data?.deletedOn);
  switch (reasonOf(error)) {
    case 'accession_private':
      return { state: 'private', message, ...(releaseDate && { releaseDate }) };
    case 'accession_deleted':
      return { state: 'deleted', message, ...(deletedOn && { deletedOn }) };
    case 'accession_not_found':
      return { state: 'not_found', message };
    default:
      return;
  }
}

function missed(state: MissingState): StudyLookup {
  switch (state.state) {
    case 'private': {
      const { releaseDate } = state;
      const released = releaseDate
        ? `GEO releases this record on ${releaseDate}.`
        : 'GEO has not released this record.';
      return {
        outcome: 'private',
        ...(releaseDate && { releaseDate }),
        guidance: `${released} Use ncbigeo_search_studies to find related public studies.`,
        gaps: [],
      };
    }
    case 'deleted': {
      const { deletedOn } = state;
      return {
        outcome: 'deleted',
        ...(deletedOn && { deletedOn }),
        guidance: `GEO deleted this record${deletedOn ? ` on ${deletedOn}` : ''}. Its files or a later version may be under another accession: use ncbigeo_search_studies with the paper's PMID.`,
        gaps: [],
      };
    }
    case 'not_found':
      return {
        outcome: 'not_found',
        guidance:
          'GEO has no public or private record with this accession. Check the digits, or use ncbigeo_search_studies.',
        gaps: [],
      };
  }
}

async function studiesOfSample(
  accession: Accession,
  ctx: Context,
): Promise<string[] | MissingState> {
  const { entrez, records } = getServices();
  const state = await records.state(accession, ctx);
  if (state.state !== 'found') return state;
  const named = [...state.record.matchAll(/^!Sample_series_id = (GSE\d+)/gm)];
  if (named.length > 0) return named.flatMap(([, gse]) => gse ?? []);
  // While the record viewer is down, the file server says only that the sample exists.
  const uid = entrezUid(accession.id);
  return (await entrez.summaries([uid], ctx)).get(uid)?.studies ?? [];
}

/** The viewer has no text record of a DataSet, so the search index and the file server answer for it. */
async function studiesOfDataSet(
  accession: Accession,
  ctx: Context,
): Promise<string[] | MissingState> {
  const { entrez, listing } = getServices();
  const uid = entrezUid(accession.id);
  const summary = (await entrez.summaries([uid], ctx)).get(uid);
  if (summary) return summary.studies;
  const files = await listing.directory(staticDirectory(accession, 'soft'), ctx);
  // GEO makes DataSets from public studies alone, so one that neither host has is not a private one.
  return files ? [] : { state: 'not_found', message: `${accession.id} is not a DataSet.` };
}

async function severalStudies(
  { kind }: Accession,
  studies: readonly string[],
  ctx: Context,
): Promise<StudyLookup> {
  const gaps: Gap[] = [];
  const summaries = await optionalPart('titles of the candidates', gaps, ctx, (part) =>
    getServices().entrez.summaries(studies.map(entrezUid), part),
  );
  return {
    outcome: 'several_studies',
    candidates: studies.map((accession) => {
      const title = summaries?.get(entrezUid(accession))?.title;
      return { accession, ...(title && { title }) };
    }),
    guidance: `This ${kind === 'GDS' ? 'DataSet' : 'sample'} belongs to several studies. Call again with one of the candidates.`,
    gaps,
  };
}
