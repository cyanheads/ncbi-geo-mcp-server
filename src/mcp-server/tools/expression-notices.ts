/**
 * @fileoverview What `ncbigeo_get_expression` says beside its result: genes with several rows or none, ratios, and selected samples without a matrix.
 * @module mcp-server/tools/expression-notices
 */

import { isMicroRna } from '@/services/genes/microrna-names.js';
import type { MatrixRef, Sample } from '@/services/ncbi/types.js';
import type { MatrixAnswer } from './expression-matrix.js';
import type { MatrixOutput } from './expression-output.js';
import { addGreekNameNotice } from './greek-names.js';
import type { Notices } from './notices.js';
import type { SampleGroup, Spellings } from './sample-groups.js';
import { addStemLoopNotices } from './stem-loops.js';

function nameOf({ platform }: MatrixOutput): string {
  return platform ? `the matrix of ${platform}` : "NCBI's count matrix";
}

/** Selected samples that no matrix covers, and groups that lost all their samples to the other filters. */
export function addSampleNotices(
  selected: readonly Sample[],
  assigned: ReadonlyMap<MatrixRef, Sample[]>,
  groups: readonly SampleGroup[] = [],
  notices: Notices,
): void {
  const covered = new Set([...assigned.values()].flat());
  const uncovered = selected.filter((sample) => !covered.has(sample));
  if (uncovered.length > 0) {
    const platforms = [...new Set(uncovered.map(({ platform }) => platform))].join(', ');
    notices.add(
      `Selected samples in none of these matrices: ${uncovered.length}, on ${platforms}.`,
    );
  }
  for (const { name, gsms } of groups) {
    if (!selected.some(({ gsm }) => gsms.has(gsm))) {
      notices.add(`The group "${name}" has no selected sample.`);
    }
  }
}

/** Names the attribute values that one group holds in several spellings, and those that letter case keeps apart. */
export function addSpellingNotices(
  { spellings, casings }: { spellings: readonly Spellings[]; casings: readonly Spellings[] },
  notices: Notices,
): void {
  const listed = (alike: readonly Spellings[]) =>
    alike
      .map(({ key, values }) => `${values.map((value) => `"${value}"`).join(' and ')} in ${key}`)
      .join('; ');
  if (spellings.length > 0) {
    notices.add(
      `Values that differ only in accents, spacing, or typographic signs are one group: ${listed(spellings)}. Pass groups to keep them apart.`,
    );
  }
  if (casings.length > 0) {
    notices.add(
      `Values that differ in letter case are groups of their own: ${listed(casings)}. Where they mean the same, list their samples in groups to join them.`,
    );
  }
}

/** What to know about the rows and the scale of the matrices, leaving out those that could not be read. */
export function addMatrixNotices(
  answers: readonly MatrixAnswer[],
  isStaged: boolean,
  notices: Notices,
): void {
  const read = answers.filter(
    ({ matrix: { status } }) => status === 'read' || status === 'not_read',
  );
  for (const { matrix, repeated, rows, unresolved } of read) {
    const where = read.length > 1 ? ` in ${nameOf(matrix)}` : '';
    for (const [symbol, count] of repeated) notices.add(`${symbol} has ${count} rows${where}.`);

    const missing = unresolved.filter(({ reason }) => reason === 'not_measured');
    if (missing.length > 0) {
      const inputs = missing.map(({ input }) => input).join(', ');
      const name = nameOf(matrix).replace(/^the/, 'The');
      notices.add(`${name} has no row for ${inputs}, which is not zero expression.`);
    }
    const microRnas = missing.filter(({ input }) => isMicroRna(input));
    if (matrix.source === 'ncbi_counts' && microRnas.length > 0) {
      notices.add(
        "NCBI's counts are of genes and have no mature microRNA. For the stem-loop pass its gene, such as MIR21 for hsa-miR-21-5p.",
      );
    }
    if (isStaged && matrix.totalFeatures !== undefined && rows.length === 0) {
      notices.add(`No row was found in ${nameOf(matrix)}, so none was staged from it.`);
    }
  }

  addStemLoopNotices(
    read.flatMap(({ stemLoops }) => stemLoops),
    notices,
  );
  addGreekNameNotice(
    read.flatMap(({ unresolved }) =>
      unresolved.filter(({ reason }) => reason === 'unknown_gene').map(({ input }) => input),
    ),
    notices,
  );

  const ratios = read.filter(({ matrix }) => matrix.twoChannel);
  if (ratios.length === 0) return;
  notices.add('Each value compares two channels.');
  if (ratios.some(({ matrix }) => matrix.columnDefinitions)) {
    notices.add("columnDefinitions holds the submitter's words on which is divided by which.");
  }
}
