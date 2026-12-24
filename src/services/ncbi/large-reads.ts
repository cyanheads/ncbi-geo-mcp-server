/**
 * @fileoverview The two slots all large file reads in the process share.
 * @module services/ncbi/large-reads
 */

import { MAX_LARGE_READS } from './limits.js';
import { createSlotLine } from './slot-line.js';

/**
 * Waits for one of the process's large-read slots and holds it until disposed:
 * `using slot = await largeReadSlot(ctx);` before opening a matrix, a submitter file, or a platform table, in the
 * scope that reads it to its end. Fails `rate_limited` after 20 seconds in line. Never wait for a second slot
 * while holding one: two calls doing so would each hold what the other needs.
 */
export const largeReadSlot = createSlotLine('large-reads', {
  slots: MAX_LARGE_READS,
  busy: 'Other large files are being read, and the line is longer than this call can wait.',
});
