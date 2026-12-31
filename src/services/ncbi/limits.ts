/**
 * @fileoverview Fixed limits on calls, waits, and reads. None of them is configurable.
 * @module services/ncbi/limits
 */

const MB = 1024 * 1024;

/** One tool call, counted from `ctx.timestamp`. */
export const CALL_BUDGET_MS = 50_000;

/** How much earlier than the call a part that may become a gap stops. */
export const OPTIONAL_PART_MARGIN_MS = 5_000;

/** Time for the matrix read and staging after the platform reads, before the optional-part margin. */
export const MATRIX_RESERVE_MS = 20_000;

/** Longest wait for the record viewer, before the file server is asked in its place. */
export const VIEWER_WAIT_MS = 20_000;

/** Longest wait for a study's matrix files, before the record viewer is asked for its samples. */
export const MATRIX_FILES_WAIT_MS = 25_000;

/** Longest wait in a host's queue, or for a large-read slot. */
export const MAX_QUEUE_WAIT_MS = 20_000;

/** Leave the search queue to primary calls under load. Allow a short cooldown between requests. */
export const MENTION_QUEUE_WAIT_MS = 2_000;

/** Give a full text or summary already identified priority over starting another mention lookup. */
export const ARTICLE_QUEUE_WAIT_MS = 2 * MENTION_QUEUE_WAIT_MS;

/** Files read at once, per process, under the limits below. */
export const MAX_LARGE_READS = 2;

/** Longest wait for the SRA runs of a page of samples, which is then answered without the rest of them. */
export const RUN_TABLES_WAIT_MS = 30_000;

/** Lists of SRA experiments read at once, per process. It leaves searches one of the four slots of their host. */
export const MAX_RUN_TABLES = 3;

/** Queries of callers run at once, per process. */
export const MAX_SQL_QUERIES = 2;

/** What one query returns, by its column names and values as text. */
export const MAX_SQL_BYTES = 8_000_000;

/** Columns one query returns. */
export const MAX_SQL_COLUMNS = 2_000;

/** Bytes of a file as stored on the server, and after gunzip. */
export interface ByteLimits {
  decodedBytes: number;
  storedBytes: number;
}

/** A Series Matrix or an NCBI count file. */
export const MATRIX_FILE_LIMITS: ByteLimits = { storedBytes: 300 * MB, decodedBytes: 1024 * MB };

/** Submitter text files, summed over one call. */
export const TEXT_FILE_LIMITS: ByteLimits = { storedBytes: 100 * MB, decodedBytes: 200 * MB };

/** Columns of a submitter's table. The canvas has room for a table of about this many. */
export const MAX_TABLE_COLUMNS = 50_000;

/** Characters of a line that has quotes in it, and of one cell in quotes that spans lines. */
export const MAX_QUOTED_CHARACTERS = 5_000_000;

/** Comments, blank lines, and whatever a caller's header row leaves above it, before a submitter's table. */
export const MAX_LINES_BEFORE_TABLE = 10_000;
export const MAX_BYTES_BEFORE_TABLE = 8 * MB;

/** Lines before a header that an answer lists, and the characters it gives of each. */
export const MAX_PREAMBLE_LINES = 50;
export const MAX_PREAMBLE_CHARACTERS = 2_000;

/** A submitter workbook: `decodedBytes` is the unpacked size in the ZIP directory. */
export const WORKBOOK_LIMITS: ByteLimits = { storedBytes: 30 * MB, decodedBytes: 400 * MB };

/** A platform table, counting only the prefix read from a platform family. */
export const PLATFORM_TABLE_LIMITS: ByteLimits = {
  storedBytes: 1024 * MB,
  decodedBytes: 1024 * MB,
};

/** Row count times selected samples in one matrix load. */
export const MAX_STAGED_VALUES = 40_000_000;

/** Samples in one matrix load. */
export const MAX_STAGED_SAMPLES = 8_000;
