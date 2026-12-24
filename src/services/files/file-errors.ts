/**
 * @fileoverview Why one submitter file could not be read, apart from an NCBI outage.
 * @module services/files/file-errors
 */

import { type McpError, notFound, validationError } from '@cyanheads/mcp-ts-core/errors';

/** The `data.reason` of a {@link fileFailure}, and the file's `outcome` in an answer about several files. */
export type FileOutcome = 'unsupported_format' | 'too_large' | 'not_found' | 'failed';

/**
 * A file that cannot be read however often it is asked for. `message` is a whole sentence for the file's `reason`.
 * An outage is `upstream_unavailable` instead, and is not an outcome of the file.
 */
export function fileFailure(outcome: FileOutcome, message: string, cause?: unknown): McpError {
  const failure = outcome === 'not_found' ? notFound : validationError;
  return failure(message, { reason: outcome }, { cause });
}
