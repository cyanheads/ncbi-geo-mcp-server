/**
 * @fileoverview The notice for a stem-loop found by its name, `hsa-mir-21`, which callers also write for the mature microRNA.
 * @module mcp-server/tools/stem-loops
 */

import type { Notices } from './notices.js';

/** An input whose rows are those of a stem-loop, and the names its mature microRNAs have beside it. */
export interface StemLoopMatch {
  input: string;
  matureNames: readonly string[];
}

/** Says what the rows measure, and what to pass for the mature microRNAs. */
export function addStemLoopNotices(matches: Iterable<StemLoopMatch>, notices: Notices): void {
  for (const { input, matureNames } of matches) {
    notices.add(
      `${input} is the stem-loop. For its mature microRNAs pass ${matureNames.join(', ')}.`,
    );
  }
}
