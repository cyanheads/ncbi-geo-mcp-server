/**
 * @fileoverview Submitters' files where GEO keeps them, and the studies and samples they belong to, for tests that read a table as a caller does.
 *
 * ```ts
 * serveStudies(ncbi, { gse: 'GSE900', samples: [{ gsm: 'GSM901', title: 'S1' }, { gsm: 'GSM902', title: 'S2' }] });
 * serveFile(ncbi, 'GSE900_counts.txt.gz', tsv(['Gene', 'S1', 'S2'], ['TP53', 5, 7]));
 * serveFile(ncbi, 'GSM901_counts.txt.gz', tsv(['Gene', 'count'], ['TP53', 5]));
 * const { data } = await clock.settle(callTool(readFileTool, { files: ['GSE900_counts.txt.gz'] }));
 * ```
 * @module tests/helpers/submitter-files
 */

import { gz, lines } from './fixtures.js';
import { type StudySpec, serveStudy, summaries, summary, supplFolder } from './geo-answers.js';
import type { FileOptions, NcbiRouter, Reply } from './ncbi-router.js';

/** Where GEO keeps a file, under the static host's root, by the study or sample its name starts with. */
export function filePath(name: string): string {
  const gsm = /^GSM\d+/.exec(name)?.[0];
  const folder = gsm
    ? `samples/GSM${gsm.slice(3, -3)}nnn/${gsm}/suppl/`
    : supplFolder(/^GSE\d+/.exec(name)?.[0] ?? '');
  return `${folder}${encodeURIComponent(name)}`;
}

/** Puts a file on the server, gzipped when its name says so. A {@link Reply} answers in its place. */
export function serveFile(
  ncbi: NcbiRouter,
  name: string,
  body: string | Uint8Array<ArrayBuffer> | Reply,
  options?: FileOptions,
): void {
  const isPacked = typeof body !== 'function' && name.endsWith('.gz');
  ncbi.file(filePath(name), isPacked ? gz(body) : body, options);
}

/** Rows of a table with tabs between their cells. */
export function tsv(...rows: readonly (readonly (string | number)[])[]): string {
  return lines(...rows.map((cells) => cells.join('\t')));
}

/** Studies as `serveStudy` serves each, with NCBI's index of them all and of their samples. */
export function serveStudies(ncbi: NcbiRouter, ...studies: StudySpec[]): void {
  for (const study of studies) serveStudy(ncbi, study);
  const studiesOf = new Map<string, string[]>();
  for (const { gse, samples } of studies) {
    for (const { gsm } of samples) {
      studiesOf.set(gsm, [...(studiesOf.get(gsm) ?? []), gse.slice(3)]);
    }
  }
  const records = [
    ...studies.map(({ gse }) => summary(gse)),
    ...Array.from(studiesOf, ([gsm, gses]) => summary(gsm, { gse: gses.join(';') })),
  ];
  ncbi.eutils('esummary', {}, summaries(records));
}
