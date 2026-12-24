/**
 * @fileoverview The SRA runs of the samples `ncbigeo_get_samples` returns: their field, the reading of them, and their table.
 * @module mcp-server/tools/sample-runs
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import type { Gap } from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';
import type { Notices } from './notices.js';
import type { SampleRow } from './sample-rows.js';
import { blocks, table } from './shared-output.js';

/** `identifiers.runs` of a sample. */
export const runsField = z
  .array(
    z
      .object({
        srr: z.string().describe('Run accession, which prefetch and fasterq-dump take.'),
        srx: z
          .string()
          .optional()
          .describe("Its experiment, when that is the sample's second one, from relations."),
        spots: z
          .number()
          .int()
          .optional()
          .describe('Reads, with the two mates of a pair counted as one.'),
        bases: z.number().int().optional().describe('Bases.'),
        layout: z.enum(['SINGLE', 'PAIRED']).optional().describe('Library layout.'),
        sizeMb: z
          .number()
          .int()
          .optional()
          .describe('Size of its SRA file in whole megabytes. 0 is less than one.'),
      })
      .describe('One run. A value SRA leaves blank is absent.'),
  )
  .optional()
  .describe(
    'Public runs of its experiment, which hold the raw reads. Empty when SRA lists none. Absent without srx, and when they could not be read, which the notice says.',
  );

/** The SRA experiments a sample's record links. The second one of a few samples is among their relations. */
function experimentsOf({ identifiers }: SampleRow): string[] {
  if (!identifiers?.srx) return [];
  const others = identifiers.relations.flatMap((relation) =>
    relation.startsWith('SRA:') ? (relation.match(/\b[SED]RX\d+/g) ?? []) : [],
  );
  return [...new Set([identifiers.srx, ...others])];
}

/**
 * The rows with the runs of those that link an SRA experiment. Rows without `identifiers` link none, and cost no
 * request. A sample gets its runs once all its experiments are read, since a part of them would look like the whole.
 */
export async function withRuns(
  rows: SampleRow[],
  notices: Notices,
  ctx: Context,
): Promise<{ samples: SampleRow[]; gaps: Gap[] }> {
  const experiments = [...new Set(rows.flatMap(experimentsOf))];
  if (experiments.length === 0) return { samples: rows, gaps: [] };
  const { runs, gaps } = await getServices().entrez.runs(experiments, ctx);

  const without = experiments.filter((srx) => runs.get(srx)?.length === 0);
  if (without.length > 0) {
    const isAll = without.length > 1 && without.length === experiments.length;
    const which = isAll ? `any of the ${without.length} SRA experiments shown` : without.join(', ');
    notices.add(
      `SRA lists no public run for ${which}. Reads can be withdrawn, or under controlled access in dbGaP.`,
    );
  }

  let unread = 0;
  const samples = rows.map((row): SampleRow => {
    const own = experimentsOf(row);
    if (!row.identifiers || own.length === 0) return row;
    if (!own.every((srx) => runs.has(srx))) {
      unread++;
      return row;
    }
    const [first] = own;
    const ownRuns = own.flatMap((srx) =>
      (runs.get(srx) ?? []).map((run) => ({ ...run, ...(srx !== first && { srx }) })),
    );
    return { ...row, identifiers: { ...row.identifiers, runs: ownRuns } };
  });
  if (unread > 0) {
    notices.add(
      `The SRA runs of ${unread} of the ${rows.length} samples shown could not be read, so whether SRA has any is unknown. Repeat the same call, which asks only for those.`,
    );
  }
  return { samples, gaps };
}

/** The cell of a sample's row: how many runs it has, in a table of their own. Nothing for one without an experiment. */
export function runsCell({ identifiers }: SampleRow): string | undefined {
  if (!identifiers?.srx) return;
  if (!identifiers.runs) return '_not read_';
  return identifiers.runs.length === 0 ? '_none_' : String(identifiers.runs.length);
}

/** One row a run, since a sample can have hundreds. */
export function renderRuns(samples: readonly SampleRow[]): string {
  const runs = samples.flatMap(({ gsm, identifiers }) =>
    (identifiers?.runs ?? []).map((run) => ({ ...run, gsm, first: identifiers?.srx })),
  );
  if (runs.length === 0) return '';
  const hasSecond = runs.some(({ srx }) => srx);
  const rows = runs.map(({ srr, gsm, srx, first, spots, bases, layout, sizeMb }) => [
    srr,
    gsm,
    ...(hasSecond ? [srx ?? first] : []),
    ...[spots, bases, layout, sizeMb],
  ]);
  const experiment = hasSecond ? ['Experiment'] : [];
  return blocks(
    table(['SRA run', 'Sample', ...experiment, 'Spots', 'Bases', 'Layout', 'Size (MB)'], rows),
    rows.some((row) => row.includes(undefined))
      ? 'An empty cell means that SRA gives no value.'
      : '',
  );
}
