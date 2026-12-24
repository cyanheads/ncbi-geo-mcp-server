/**
 * @fileoverview The notice for genes typed with a Greek letter that NCBI knows under neither spelling.
 * @module mcp-server/tools/greek-names
 */

import type { Notices } from './notices.js';

/** Says how gene symbols write a Greek letter, when one of the names NCBI does not know has one. */
export function addGreekNameNotice(unknownGenes: Iterable<string>, notices: Notices): void {
  const greek = [...new Set(unknownGenes)].filter((name) => /\p{Script=Greek}/u.test(name));
  if (greek.length === 0) return;
  notices.add(
    `For ${greek.join(', ')} pass the official symbol: most write a Greek letter as a Latin one, such as IL1B.`,
  );
}
