/**
 * @fileoverview Whether GEO has an accession, and its study record, from the record viewer or from the file server while the viewer is down.
 * @module services/geo/record-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { type McpError, notFound } from '@cyanheads/mcp-ts-core/errors';
import { readUnavailablePage, staticDirectory } from '@/services/ncbi/accession.js';
import { optionalPart, reasonOf, remainingMs } from '@/services/ncbi/call-budget.js';
import { ExpiringCache } from '@/services/ncbi/expiring-cache.js';
import { STATIC_HOST, VIEWER_HOST } from '@/services/ncbi/hosts.js';
import { OPTIONAL_PART_MARGIN_MS, VIEWER_WAIT_MS } from '@/services/ncbi/limits.js';
import { retryRead } from '@/services/ncbi/retry-read.js';
import type { Accession, AccessionState, Gap } from '@/services/ncbi/types.js';
import { unrecognizedAnswer, upstreamUnavailable } from '@/services/ncbi/upstream-errors.js';
import { getServices, type RecordService } from '@/services/services.js';
import { listMatrixFiles, readMatrixFile } from './matrix-header.js';
import { ORGANISM_SEPARATOR, softRecords, softText, studyRecord } from './soft-parser.js';

/** A found accession, as the file server shows it. */
interface StandIn {
  fileDate?: string;
  /** `true` when a matrix file gave the study's fields. Otherwise only the accession is known. */
  hasFields: boolean;
  record: string;
}

/** Builds the record service. Its cache holds public study records alone. */
export function createRecordService(): RecordService {
  const studies = new ExpiringCache<string>({
    maxAgeMs: 60 * 60 * 1000,
    maxEntries: 200,
    weight: { max: 100_000, weigh: (record) => record.match(/^!Series_sample_id/gm)?.length ?? 0 },
  });

  /** What the record viewer says. Caches a study it has. */
  async function askViewer(accession: Accession, ctx: Context): Promise<AccessionState> {
    const state = await readState(accession, ctx);
    if (accession.kind === 'GSE' && state.state === 'found') {
      studies.set(accession.id, state.record);
    }
    return state;
  }

  /** The viewer's answer or, while it is down, what the file server shows with the viewer's failure beside it. */
  async function resolve(
    accession: Accession,
    ctx: Context,
  ): Promise<{ state: AccessionState; standIn?: StandIn; failure?: unknown }> {
    const known = accession.kind === 'GSE' ? studies.get(accession.id) : undefined;
    if (known !== undefined) return { state: { state: 'found', record: known } };

    let failure: unknown;
    // Late in a call the viewer has little or none of its usual wait, and then it is the call that ran out of time.
    const hasFairWait = remainingMs(ctx) - OPTIONAL_PART_MARGIN_MS >= VIEWER_WAIT_MS / 2;
    const ask = async (part: Context) => {
      try {
        return await askViewer(accession, part);
      } catch (error) {
        // The viewer's own time is up here. The call has more.
        failure =
          hasFairWait && reasonOf(error) === 'call_timed_out'
            ? upstreamUnavailable(VIEWER_HOST, 'did not answer in time', {}, error)
            : error;
        throw error;
      }
    };
    const state = await optionalPart('record viewer', [], ctx, ask, { maxMs: VIEWER_WAIT_MS });
    if (state) return { state };
    const standIn = await optionalPart('file server', [], ctx, (part) =>
      readStandIn(accession, part),
    );
    if (!standIn) throw failure;
    return { state: { state: 'found', record: standIn.record }, standIn, failure };
  }

  return {
    async state(accession, ctx) {
      return (await resolve(accession, ctx)).state;
    },

    async study(gse, ctx) {
      const { state, standIn, failure } = await resolve({ kind: 'GSE', id: gse }, ctx);
      if (state.state !== 'found') throw accessionError(state);
      const gaps: Gap[] = [];
      if (standIn) {
        if (!standIn.hasFields) throw failure;
        const dated = standIn.fileDate ? ` dated ${standIn.fileDate}` : '';
        gaps.push({ part: 'study record', reason: `record read from the matrix file${dated}` });
      }
      for await (const { fields } of softRecords(state.record.split('\n'))) {
        return { study: studyRecord(gse, fields, standIn ? STATIC_HOST : VIEWER_HOST), gaps };
      }
      throw unrecognizedAnswer(VIEWER_HOST);
    },

    async columnDefinitions(gsm, ctx) {
      const text = await viewerText(gsm, 'quick', ctx);
      for await (const { id, columns } of softRecords(text.split(/\r?\n/))) {
        if (id === gsm) return { gsm, columns };
      }
      throw missingRecord(text);
    },
  };
}

/** The page or text of one accession. */
function viewerText(acc: string, view: 'brief' | 'quick', ctx: Context): Promise<string> {
  return retryRead(`read the record of ${acc}`, ctx, async () => {
    const params = { acc, targ: 'self', view, form: 'text' };
    return (await getServices().http.viewer(params, ctx)).text();
  });
}

async function readState({ id }: Accession, ctx: Context): Promise<AccessionState> {
  const text = await viewerText(id, 'brief', ctx);
  for await (const record of softRecords(text.split(/\r?\n/))) {
    if (record.id === id) return { state: 'found', record: softText(record) };
  }
  const unavailable = readUnavailablePage(text);
  if (!unavailable) throw unrecognizedAnswer(VIEWER_HOST);
  return unavailable;
}

/** The failure for a page without the record asked for. */
function missingRecord(page: string): McpError {
  const state = readUnavailablePage(page);
  return state ? accessionError(state) : unrecognizedAnswer(VIEWER_HOST);
}

/** The declared `accession_private`, `accession_deleted`, and `accession_not_found` failures. */
function accessionError({ message, ...state }: Exclude<AccessionState, { state: 'found' }>) {
  const { state: name, ...dates } = state;
  return notFound(`${message.replace(/\.$/, '')}.`, { reason: `accession_${name}`, ...dates });
}

/** `undefined` when the file server has no directory for the accession, which does not say that GEO lacks it. */
async function readStandIn(accession: Accession, ctx: Context): Promise<StandIn | undefined> {
  const { kind, id } = accession;
  const names = kind === 'GSE' ? await listMatrixFiles(id, ctx) : undefined;
  if (names && names.length > 0) {
    const files = await Promise.all(names.map((name) => readMatrixFile(id, name, ctx)));
    const [first] = files;
    // The study's lines give its organisms as numbers only. The names are on the samples.
    const organisms = files.flatMap(({ samples }) =>
      samples.flatMap(({ channels }) =>
        channels.flatMap(({ organism }) => organism?.split(ORGANISM_SEPARATOR) ?? []),
      ),
    );
    if (first) {
      const fields = new Map(first.series).set('sample_organism', [...new Set(organisms)]);
      const { fileDate } = first.header;
      return {
        record: softText({ kind: 'Series', id, fields }),
        hasFields: true,
        ...(fileDate && { fileDate }),
      };
    }
  }
  const directory = staticDirectory(accession, 'suppl').replace(/suppl\/$/, '');
  if (!(await getServices().listing.directory(directory, ctx))) return;
  const entity = { GSE: 'SERIES', GSM: 'SAMPLE', GPL: 'PLATFORM', GDS: 'DATASET' }[kind];
  return { record: `^${entity} = ${id}`, hasFields: false };
}
