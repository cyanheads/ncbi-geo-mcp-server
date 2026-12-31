/**
 * @fileoverview The errors of the dataframe tools: a next step where the canvas gives none, or one that no tool here offers.
 * @module mcp-server/tools/dataframe-errors
 */

import { DUCKDB_ERROR_REASONS } from '@cyanheads/mcp-ts-core/canvas';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { reasonOf } from '@/services/ncbi/call-budget.js';

/** The operators behind `SHOW TABLES` and `information_schema`, which the canvas refuses. */
const CATALOG_OPERATORS = /\bDUCKDB_(?:COLUMNS|TABLES|VIEWS)\b/;

/** A table function refusing its arguments as the query runs. */
const RUNNING_BINDER_ERROR = /^Canvas query failed: Binder Error:/;

/** Why the call failed, where the canvas does not say or its hint needs replacing. */
function correction(error: McpError): { hint: string; reason: string } | undefined {
  const { message } = error;
  const reason = reasonOf(error);
  if (reason === DUCKDB_ERROR_REASONS.queryOutOfMemory) {
    return {
      reason: 'out_of_memory',
      hint: 'Filter the rows, select only the columns you need, and aggregate a table before joining it. For a median or another quantile, approx_quantile needs far less memory.',
    };
  }
  if (reason === 'plan_operator_not_allowed' && CATALOG_OPERATORS.test(message)) {
    return {
      reason,
      hint: "List the canvas's tables and columns with ncbigeo_dataframe_describe.",
    };
  }
  // The canvas's own hint goes on to defining a view.
  if (reason === 'sql_execution_error' && RUNNING_BINDER_ERROR.test(message)) {
    return {
      reason,
      hint: 'Correct the argument the message names, such as a zero step or an infinite bound in range or generate_series.',
    };
  }
  return;
}

/** What a dataframe tool throws when a canvas call fails with `error`: the error itself, unless {@link correction} has more to say. */
export function dataframeError(error: unknown): unknown {
  if (!(error instanceof McpError)) return error;
  const corrected = correction(error);
  if (!corrected) return error;
  const { hint, reason } = corrected;
  return new McpError(
    error.code,
    error.message,
    { ...error.data, reason, recovery: { hint } },
    { cause: error },
  );
}
