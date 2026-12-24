/**
 * @fileoverview The public runs of SRA experiments, which hold the raw reads of a sequencing sample.
 * @module services/entrez/sra-runs
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { parse } from 'csv-parse/sync';
import { optionalPart } from '@/services/ncbi/call-budget.js';
import { ExpiringCache } from '@/services/ncbi/expiring-cache.js';
import { EUTILS_HOST } from '@/services/ncbi/hosts.js';
import { MAX_RUN_TABLES, RUN_TABLES_WAIT_MS } from '@/services/ncbi/limits.js';
import { createSlotLine } from '@/services/ncbi/slot-line.js';
import type { Gap, SraRun } from '@/services/ncbi/types.js';
import { unrecognizedAnswer } from '@/services/ncbi/upstream-errors.js';
import { type EntrezService, getServices } from '@/services/services.js';

/**
 * Experiments in one request. NCBI works about 50 ms on each, several requests side by side, and has left some out of
 * a list of 500 without saying so, never out of one of 200.
 */
const LIST_SIZE = 50;

const COLUMNS = ['Run', 'Experiment', 'spots', 'bases', 'LibraryLayout', 'size_MB'];

const runTableSlot = createSlotLine('sra-run-tables', {
  slots: MAX_RUN_TABLES,
  busy: 'Other calls are reading SRA runs, and the line is longer than this call can wait.',
});

/** Builds {@link EntrezService.runs}. It keeps the runs it has read, so a repeated call asks for the rest alone. */
export function createRunReader(): EntrezService['runs'] {
  const kept = new ExpiringCache<SraRun[]>({
    maxAgeMs: 60 * 60 * 1000,
    maxEntries: 10_000,
    weight: { max: 100_000, weigh: (runs) => runs.length },
  });

  return async (experiments, ctx) => {
    const runs = new Map<string, SraRun[]>();
    const gaps: Gap[] = [];
    const endsAt = Date.now() + RUN_TABLES_WAIT_MS;

    /**
     * Adds the runs of `wanted` to `runs`, and returns the experiments to ask about once more: those that an answer
     * left out and the last one it has, since an answer that breaks off can lack some of that one's runs too.
     */
    async function ask(wanted: readonly string[]): Promise<string[]> {
      const openStill: string[] = [];
      const lists = Array.from({ length: Math.ceil(wanted.length / LIST_SIZE) }, (_, index) =>
        wanted.slice(index * LIST_SIZE, (index + 1) * LIST_SIZE),
      ).values();
      const readLists = async () => {
        for (const list of lists) {
          const read = (partCtx: Context) => readRuns(list, partCtx);
          const maxMs = endsAt - Date.now();
          const found = await optionalPart('SRA runs', gaps, ctx, read, { maxMs });
          if (!found) continue;
          const isWhole = list.every((srx) => found.has(srx));
          const last = isWhole ? undefined : [...found.keys()].at(-1);
          for (const srx of list) {
            const own = found.get(srx);
            if (!own || srx === last) openStill.push(srx);
            const known = runs.get(srx) ?? [];
            if (!own || own.length < known.length) continue;
            runs.set(srx, own);
            // A second answer that has no more of them settles it.
            if (srx !== last || known.length > 0) kept.set(srx, own);
          }
        }
      };
      await Promise.all(Array.from({ length: MAX_RUN_TABLES }, readLists));
      return openStill;
    }

    const unread = [...new Set(experiments)].filter((srx) => {
      const own = kept.get(srx);
      if (own) runs.set(srx, own);
      return !own;
    });
    // An answer can leave out an experiment that has runs, so only the second one without it is believed.
    for (const srx of await ask(await ask(unread))) {
      if (!runs.has(srx)) runs.set(srx, []);
    }
    return { runs, gaps };
  };
}

/** The runs of each experiment the answer has a row for, which SRA can also give of one nobody asked about. */
async function readRuns(
  experiments: readonly string[],
  ctx: Context,
): Promise<Map<string, SraRun[]>> {
  using _slot = await runTableSlot(ctx);
  const table = await getServices().http.runTable(experiments, ctx);
  return table === undefined ? new Map() : parseTable(table);
}

function parseTable(table: string): Map<string, SraRun[]> {
  let rows: string[][];
  try {
    rows = parse(table, { relax_column_count: true, relax_quotes: true, skip_empty_lines: true });
  } catch {
    // The parser's message quotes the table, so it is not kept as the cause.
    throw unrecognizedAnswer(EUTILS_HOST);
  }
  const [header = [], ...records] = rows;
  const places = COLUMNS.map((name) => header.indexOf(name));
  if (places.includes(-1)) throw unrecognizedAnswer(EUTILS_HOST);

  const found = new Map<string, SraRun[]>();
  for (const record of records) {
    const [srr = '', srx = '', ...values] = places.map((place) => record[place] ?? '');
    if (srr === '') continue;
    const own = found.get(srx);
    const run = toRun(srr, values);
    if (own) own.push(run);
    else found.set(srx, [run]);
  }
  return found;
}

/** A run from its cells in the order of {@link COLUMNS}. A blank one is a value SRA does not give, and not 0. */
function toRun(srr: string, [spots, bases, layout, sizeMb]: readonly string[]): SraRun {
  const run: SraRun = { srr };
  if (isCount(spots)) run.spots = Number(spots);
  if (isCount(bases)) run.bases = Number(bases);
  if (layout === 'SINGLE' || layout === 'PAIRED') run.layout = layout;
  if (isCount(sizeMb)) run.sizeMb = Number(sizeMb);
  return run;
}

const isCount = (cell = '') => /^\d+$/.test(cell);
