/**
 * @fileoverview SRA's tables of runs, as `efetch` gives them for a list of experiments.
 *
 * ```ts
 * ncbi.eutils('efetch', { db: 'sra' }, [runTables({ SRX901: ['SRR901', 'SRR902'], SRX902: [] })]);
 * ```
 * @module tests/helpers/sra-answers
 */

import { fixtureText, lines } from './fixtures.js';
import type { Reply } from './ncbi-router.js';

/** The real header line, with its 47 columns. */
export const RUN_HEADER = fixtureText('eutils/efetch-sra-runinfo.csv').split('\n', 1)[0] ?? '';

const COLUMNS = RUN_HEADER.split(',');

/** Cells of one run by SRA's own column names. What a test does not name has the value of an ordinary run. */
export type RunCells = { Run: string } & Record<string, string>;

/** One line of the table. */
export function runLine(cells: Record<string, string>): string {
  const run: Record<string, string> = {
    spots: '1000',
    bases: '150000',
    size_MB: '12',
    LibraryLayout: 'PAIRED',
    ...cells,
  };
  return COLUMNS.map((name) => {
    const cell = run[name] ?? '';
    return /[",]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
  }).join(',');
}

/** What SRA answers for a list in which it knows no accession. */
export const emptyList: Reply = () =>
  new Response('ID+list+is+empty!+In+it+there+are+neither+IDs+nor+accessions.\n', { status: 400 });

/** SRA with these experiments and no others. One with an empty list is known, and has no public run. */
export function runTables(known: Record<string, readonly (string | RunCells)[]>): Reply {
  return (request) => {
    const asked = (request.params.id ?? '').split(',').filter((srx) => Object.hasOwn(known, srx));
    if (asked.length === 0) return emptyList(request);
    const rows = asked.flatMap((srx) =>
      (known[srx] ?? []).map((run) =>
        runLine({ ...(typeof run === 'string' ? { Run: run } : run), Experiment: srx }),
      ),
    );
    return new Response(lines(RUN_HEADER, ...rows));
  };
}

/** Experiments `SRX1001`, `SRX1002`, … each with one run of the same number. */
export function plainExperiments(count: number): Record<string, string[]> {
  const numbers = Array.from({ length: count }, (_, index) => 1001 + index);
  return Object.fromEntries(numbers.map((number) => [`SRX${number}`, [`SRR${number}`]]));
}
