/**
 * @fileoverview Sample sheets: a study's samples from its matrix files or the record viewer, a GSM list from the fewest studies that hold it, and the groups GEO's curators assigned.
 * @module services/geo/sample-sheet-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { entrezUid, requireAccession } from '@/services/ncbi/accession.js';
import { callOf, callTimedOut, optionalPart, reasonOf } from '@/services/ncbi/call-budget.js';
import { ExpiringCache } from '@/services/ncbi/expiring-cache.js';
import { VIEWER_HOST } from '@/services/ncbi/hosts.js';
import { MATRIX_FILE_LIMITS, MATRIX_FILES_WAIT_MS } from '@/services/ncbi/limits.js';
import { decodedChunks, textLines } from '@/services/ncbi/read-body.js';
import { retryRead } from '@/services/ncbi/retry-read.js';
import type {
  AccessionState,
  Gap,
  ProcessingNote,
  Sample,
  SampleSheet,
  UnavailableSample,
} from '@/services/ncbi/types.js';
import { unrecognizedAnswer } from '@/services/ncbi/upstream-errors.js';
import { type EntrezService, getServices, type SampleSheetService } from '@/services/services.js';
import {
  fold,
  keyAttributes,
  type NamedValue,
  selectSamples,
  summarizeAttributes,
} from './attributes.js';
import { readCuratedGroups } from './curated-groups.js';
import { listMatrixFiles, type MatrixFile, readMatrixFile } from './matrix-header.js';
import { organismsOf, type SampleRecord, sampleRecord, softRecords } from './soft-parser.js';

/** Samples read for one GSM list, and the studies they may come from. */
const MAX_LISTED_SAMPLES = 500;
const MAX_LISTED_STUDIES = 100;
/** Samples without a summary whose state is looked up one by one. */
const MAX_STATE_LOOKUPS = 20;
/** Studies read at once for a GSM list, so that none waits long in a host's queue. */
const STUDIES_AT_ONCE = 4;

/** A study's samples as read, before their attributes get keys. */
interface StudySamples {
  /** Curated groups by GSM. */
  curated: ReadonlyMap<string, readonly NamedValue[]>;
  gaps: Gap[];
  /** Those the study's record names, when it lists no samples that would. */
  organisms?: readonly string[];
  samples: readonly SampleRecord[];
  sources: SampleSheet['sources'];
}

/** The curated DataSets of a study, by its accession. */
type DataSetLookup = (gse: string, ctx: Context) => Promise<string[]>;

const lookUpDataSets: DataSetLookup = async (gse, ctx) => {
  const uid = entrezUid(gse);
  const summaries = await getServices().entrez.summaries([uid], ctx);
  return summaries.get(uid)?.curatedDataSets ?? [];
};

/** Builds the sample-sheet service. Its caches hold only studies that were read whole. */
export function createSampleSheetService(): SampleSheetService {
  const limits = { maxAgeMs: 60 * 60 * 1000, maxEntries: 200 };
  const matrixCache = new ExpiringCache<readonly MatrixFile[]>({
    ...limits,
    weight: {
      max: 100_000,
      weigh: (files) => files.reduce((sum, { samples }) => sum + samples.length, 0),
    },
  });
  const studyCache = new ExpiringCache<StudySamples>({
    ...limits,
    weight: { max: 100_000, weigh: ({ samples }) => samples.length },
  });

  /** By study, what each call under way has asked for. */
  const askedBy = new WeakMap<Context, Map<string, ReturnType<typeof readMatrixFiles>>>();

  /**
   * The headers of all matrix files a study has. No files and no gaps means that it has none. A call reads them once:
   * after a wait for a server that does not answer, there is no time for another.
   */
  async function matrixFiles(
    gse: string,
    ctx: Context,
  ): Promise<{ files: readonly MatrixFile[]; gaps: Gap[] }> {
    const known = matrixCache.get(gse);
    if (known) return { files: known, gaps: [] };
    const asked = askedBy.get(callOf(ctx)) ?? new Map();
    askedBy.set(callOf(ctx), asked);
    const reading = asked.get(gse) ?? readMatrixFiles(gse, ctx);
    asked.set(gse, reading);
    const { files, gaps } = await reading;
    return { files, gaps: [...gaps] };
  }

  async function readMatrixFiles(
    gse: string,
    ctx: Context,
  ): Promise<{ files: readonly MatrixFile[]; gaps: readonly Gap[] }> {
    const gaps: Gap[] = [];
    const endsAt = Date.now() + MATRIX_FILES_WAIT_MS;
    const read = <T>(part: string, reader: (partCtx: Context) => Promise<T>) =>
      optionalPart(part, gaps, ctx, reader, { maxMs: endsAt - Date.now() });
    const names = await read(`matrix files of ${gse}`, (part) => listMatrixFiles(gse, part));
    const found = await Promise.all(
      (names ?? []).map((name) => read(name, (part) => readMatrixFile(gse, name, part))),
    );
    const files = found.filter((file) => file !== undefined);
    if (files.length > 0 && gaps.length === 0) matrixCache.set(gse, files);
    return { files, gaps };
  }

  /** Samples from the matrix files or, when those lack any, from the record viewer. None when the study's record lists none. */
  async function readSamples(gse: string, ctx: Context): Promise<Omit<StudySamples, 'curated'>> {
    const { files, gaps } = await matrixFiles(gse, ctx);
    const samples = files.flatMap((file) => file.samples);
    const sources = files.map(({ header: { fileDate } }) => ({
      study: gse,
      from: 'series_matrix' as const,
      ...(fileDate && { fileDate }),
    }));
    const listed = files[0]?.studySampleIds;
    if (listed && missingFrom(samples, listed) === 0) return { samples, sources, gaps };

    const viewerSource = [{ study: gse, from: 'record_viewer' as const }];
    if (!listed) {
      // No matrix file says nothing about the study. This does, and throws when there is none.
      const { sampleIds, organisms } = (await getServices().records.study(gse, ctx)).study;
      // The viewer would send an empty text for these samples, which for any other study is a failed read.
      if (sampleIds.length === 0) return { samples: [], organisms, sources: [], gaps: [] };
      const fromViewer = await readViewerSamples(gse, ctx);
      const missing = missingSamples(gse, fromViewer, sampleIds);
      return { samples: fromViewer, sources: viewerSource, gaps: missing };
    }
    const fromViewer = await optionalPart(`all samples of ${gse}`, gaps, ctx, (part) =>
      readViewerSamples(gse, part),
    );
    // The viewer's answer replaces the files, so what they lacked no longer matters.
    if (fromViewer && missingFrom(fromViewer, listed) <= missingFrom(samples, listed)) {
      const missing = missingSamples(gse, fromViewer, listed);
      return { samples: fromViewer, sources: viewerSource, gaps: missing };
    }
    return { samples, sources, gaps: [...gaps, ...missingSamples(gse, samples, listed)] };
  }

  /** Everything a sheet needs from one study. Throws the `accession_*` reasons. */
  async function readStudy(
    gse: string,
    ctx: Context,
    dataSetsOf: DataSetLookup = lookUpDataSets,
  ): Promise<StudySamples> {
    const known = studyCache.get(gse);
    if (known) return known;
    const curatedGaps: Gap[] = [];
    const [read, curated = new Map<string, NamedValue[]>()] = await Promise.all([
      readSamples(gse, ctx),
      optionalPart(`curated groups of ${gse}`, curatedGaps, ctx, async (part) =>
        curatedValues(await dataSetsOf(gse, part), part),
      ),
    ]);
    // Without samples there are no groups to miss.
    const gaps = read.samples.length > 0 ? [...read.gaps, ...curatedGaps] : read.gaps;
    const study = { ...read, curated, gaps };
    if (study.gaps.length === 0) studyCache.set(gse, study);
    return study;
  }

  /** The studies of a GSM list, a few at a time. One the call has no time for is in `outOfTime`, and any other failure is a gap. */
  async function readStudies(
    studies: readonly string[],
    gaps: Gap[],
    ctx: Context,
  ): Promise<{ read: Map<string, StudySamples>; outOfTime: Set<string> }> {
    const arrived = new Map<string, StudySamples>();
    const missing = new Map<string, Gap[]>();
    const outOfTime = new Set<string>();
    let summaries: ReturnType<EntrezService['summaries']> | undefined;
    // One request for all studies, made by the first that needs it.
    const dataSetsOf: DataSetLookup = async (gse, part) => {
      summaries ??= getServices().entrez.summaries(studies.map(entrezUid), part);
      return (await summaries).get(entrezUid(gse))?.curatedDataSets ?? [];
    };

    const readOne = async (gse: string) => {
      const part = `samples of ${gse}`;
      const missed: Gap[] = [];
      const study = await optionalPart(part, missed, ctx, async (partCtx) => {
        try {
          return await readStudy(gse, partCtx, dataSetsOf);
        } catch (error) {
          const reason = reasonOf(error);
          if (reason === 'call_timed_out') outOfTime.add(gse);
          // A study can be gone while its samples are still indexed. The others are worth reading.
          if (!(error instanceof McpError && reason?.startsWith('accession_'))) throw error;
          missed.push({ part, reason: error.message });
          return;
        }
      });
      if (study) arrived.set(gse, study);
      else if (!outOfTime.has(gse)) missing.set(gse, missed);
    };

    const queue = studies.values();
    await Promise.all(
      Array.from({ length: STUDIES_AT_ONCE }, async () => {
        for (const gse of queue) await readOne(gse);
      }),
    );

    // In the order of `studies`, so that which one arrives first does not change the sheet.
    const read = new Map<string, StudySamples>();
    for (const gse of studies) {
      const study = arrived.get(gse);
      if (study) read.set(gse, study);
      gaps.push(...(missing.get(gse) ?? []));
    }
    return { read, outOfTime };
  }

  return {
    async headers(gse, ctx) {
      const { files, gaps } = await matrixFiles(gse, ctx);
      return { headers: files.map(({ header }) => header), gaps };
    },

    async sheet(gse, ctx) {
      return toSheet([gse], await readStudy(gse, ctx));
    },

    async sheetForSamples(gsms, ctx) {
      const asked = [...new Set(gsms.map((gsm) => requireAccession(gsm, 'GSM').id))];
      const wanted = asked.slice(0, MAX_LISTED_SAMPLES);
      const gaps: Gap[] = [];
      const { studiesOf, states } = await placeSamples(wanted, gaps, ctx);
      const chosen = fewestStudies(studiesOf, MAX_LISTED_STUDIES);
      const { read, outOfTime } = await readStudies([...new Set(chosen.values())], gaps, ctx);

      const found = new Map<string, { gse: string; sample: SampleRecord }>();
      for (const [gse, study] of read) {
        for (const sample of study.samples) {
          if (!found.has(sample.gsm)) found.set(sample.gsm, { gse, sample });
        }
      }

      const samples: SampleRecord[] = [];
      const used = new Set<string>();
      const deferred = new Set(asked.slice(MAX_LISTED_SAMPLES));
      const unavailable: UnavailableSample[] = [];
      for (const gsm of wanted) {
        const home = found.get(gsm);
        const studies = studiesOf.get(gsm);
        const study = chosen.get(gsm);
        if (home) {
          used.add(home.gse);
          samples.push(studies ? { ...home.sample, studies } : home.sample);
        } else if (studies && (!study || outOfTime.has(study))) {
          deferred.add(gsm);
        } else {
          unavailable.push(states.get(gsm) ?? { gsm, state: 'unknown' });
        }
      }
      if (samples.length === 0 && outOfTime.size > 0) throw callTimedOut();

      const sources = [...read].filter(([gse]) => used.has(gse));
      const sheet = toSheet(
        sources.map(([gse]) => gse),
        {
          samples,
          curated: new Map(sources.flatMap(([, study]) => [...study.curated])),
          sources: sources.flatMap(([, study]) => study.sources),
          gaps: [...gaps, ...sources.flatMap(([, study]) => study.gaps)],
        },
      );
      return { sheet, unavailable, deferred: asked.filter((gsm) => deferred.has(gsm)) };
    },

    select: selectSamples,
    summarize: summarizeAttributes,
    processing: processingNotes,
  };
}

/** Every sample of a study from the record viewer, which streams them as one text. */
function readViewerSamples(gse: string, ctx: Context): Promise<SampleRecord[]> {
  return retryRead(`read the samples of ${gse}`, ctx, async () => {
    const params = { acc: gse, targ: 'gsm', view: 'brief', form: 'text' };
    const response = await getServices().http.viewer(params, ctx);
    const samples: SampleRecord[] = [];
    const lines = textLines(decodedChunks(response, MATRIX_FILE_LIMITS, ctx));
    for await (const { kind, fields } of softRecords(lines)) {
      if (kind === 'Sample') samples.push(sampleRecord(fields, VIEWER_HOST));
    }
    if (samples.length === 0) throw unrecognizedAnswer(VIEWER_HOST);
    return samples;
  });
}

/** Curated groups by GSM, over every DataSet of a study. */
async function curatedValues(
  dataSets: readonly string[],
  ctx: Context,
): Promise<Map<string, NamedValue[]>> {
  const groups = await Promise.all(dataSets.map((dataSet) => readCuratedGroups(dataSet, ctx)));
  const values = new Map<string, NamedValue[]>();
  for (const { type, value, gsms } of groups.flat()) {
    for (const gsm of gsms) {
      const known = values.get(gsm) ?? [];
      values.set(gsm, known);
      // Two DataSets of one study can assign a sample the same group.
      const repeats = known.some(
        (group) => fold(group.name) === fold(type) && fold(group.value) === fold(value),
      );
      if (!repeats) known.push({ name: type, value });
    }
  }
  return values;
}

function toSheet(studies: string[], study: StudySamples): SampleSheet {
  const { samples, organisms = organismsOf(samples), curated, sources, gaps } = study;
  return {
    studies,
    platforms: [...new Set(samples.map(({ platform }) => platform))],
    organisms: [...organisms],
    ...keyAttributes(samples, curated),
    // One entry for the files of several platforms that share a date.
    sources: [
      ...new Map(sources.map((source) => [Object.values(source).join(' '), source])).values(),
    ].map((source) => ({ ...source })),
    gaps: gaps.map((gap) => ({ ...gap })),
  };
}

function missingFrom(samples: readonly SampleRecord[], listed: readonly string[]): number {
  const read = new Set(samples.map(({ gsm }) => gsm));
  return listed.filter((gsm) => !read.has(gsm)).length;
}

/** A gap when a study lists samples that were not read. */
function missingSamples(
  gse: string,
  samples: readonly SampleRecord[],
  listed: readonly string[],
): Gap[] {
  const missing = missingFrom(samples, listed);
  if (missing === 0) return [];
  const reason = `${missing} of the study's ${listed.length} samples were not read.`;
  return [{ part: `samples of ${gse}`, reason }];
}

/**
 * The studies of each sample, from its summary. Up to 20 samples without one are looked up in the record viewer,
 * for their studies when GEO has them and for their state when it does not.
 */
async function placeSamples(
  gsms: readonly string[],
  gaps: Gap[],
  ctx: Context,
): Promise<{ studiesOf: Map<string, string[]>; states: Map<string, UnavailableSample> }> {
  const { entrez, records } = getServices();
  const summaries = await optionalPart('sample index', gaps, ctx, (part) =>
    entrez.summaries(gsms.map(entrezUid), part),
  );
  const studiesOf = new Map<string, string[]>();
  for (const gsm of gsms) {
    const studies = summaries?.get(entrezUid(gsm))?.studies;
    if (studies && studies.length > 0) studiesOf.set(gsm, studies);
  }

  const states = new Map<string, UnavailableSample>();
  const lookupGaps: Gap[] = [];
  const unplaced = gsms.filter((gsm) => !studiesOf.has(gsm)).slice(0, MAX_STATE_LOOKUPS);
  await Promise.all(
    unplaced.map(async (gsm) => {
      const state = await optionalPart('sample states', lookupGaps, ctx, (part) =>
        records.state({ kind: 'GSM', id: gsm }, part),
      );
      if (state?.state === 'found') {
        const studies = await seriesOf(state.record);
        if (studies.length > 0) studiesOf.set(gsm, studies);
      } else if (state) {
        states.set(gsm, toUnavailable(gsm, state));
      }
    }),
  );
  // One failure of the host stands for all lookups that met it.
  gaps.push(...lookupGaps.slice(0, 1));
  return { studiesOf, states };
}

async function seriesOf(record: string): Promise<string[]> {
  for await (const { fields } of softRecords(record.split('\n'))) {
    return [...(fields.get('series_id') ?? [])];
  }
  return [];
}

function toUnavailable(
  gsm: string,
  state: Exclude<AccessionState, { state: 'found' }>,
): UnavailableSample {
  const date =
    state.state === 'private'
      ? state.releaseDate
      : state.state === 'deleted'
        ? state.deletedOn
        : undefined;
  return { gsm, state: state.state, ...(date && { date }) };
}

/**
 * The study to read each sample from, so that few studies are read: the one that holds the most samples still
 * without a study goes next, and of equals the one with the lowest number. Samples past `limit` studies have none.
 */
function fewestStudies(
  studiesOf: ReadonlyMap<string, readonly string[]>,
  limit: number,
): Map<string, string> {
  const candidates = new Map<string, Set<string>>();
  for (const [gsm, studies] of studiesOf) {
    for (const gse of studies) {
      candidates.set(gse, (candidates.get(gse) ?? new Set()).add(gsm));
    }
  }
  const ordered = [...candidates].sort(([a], [b]) => Number(a.slice(3)) - Number(b.slice(3)));
  const chosen = new Map<string, string>();
  for (let count = 0; count < limit; count++) {
    const [gse, members] = ordered.reduce<[string, Set<string>]>(
      (most, next) => (next[1].size > most[1].size ? next : most),
      ['', new Set()],
    );
    if (members.size === 0) break;
    for (const gsm of [...members]) {
      chosen.set(gsm, gse);
      for (const [, others] of ordered) others.delete(gsm);
    }
  }
  return chosen;
}

function processingNotes(samples: Sample[]): ProcessingNote[] {
  const notes = new Map<string, ProcessingNote>();
  for (const { processing } of samples) {
    if (processing.length === 0) continue;
    const id = processing.join('\n');
    const note = notes.get(id) ?? { lines: [...processing], sampleCount: 0 };
    note.sampleCount++;
    notes.set(id, note);
  }
  return [...notes.values()].sort((a, b) => b.sampleCount - a.sampleCount);
}
