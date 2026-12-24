/**
 * @fileoverview The functions a caller's SQL cannot call: those whose result is not in proportion to the staged data, and a few no query over it needs.
 * @module services/canvas/sql-functions
 */

import { z } from '@cyanheads/mcp-ts-core';
import { type McpError, validationError } from '@cyanheads/mcp-ts-core/errors';

interface Refusal {
  /** What does the same, as a whole sentence. */
  instead?: string;
  /** The one place where it is refused. Absent, it is refused everywhere. */
  only?: 'as a table' | 'in an expression';
}

const NO_OTHER: Refusal = {};
const ROUNDED: Refusal = {
  instead: "concat(round(x, 1), '%') makes the same text, and strftime formats a date.",
};
const PADDED: Refusal = { instead: "right(concat('00', x), 2) pads a short text." };
const LIST_AGGREGATE: Refusal = {
  instead: 'list_sum, list_avg, list_min, list_max, and list_median take the list alone.',
};
const EDIT_DISTANCE: Refusal = {
  instead: 'jaro_winkler_similarity compares two texts as well.',
};
const SERIES: Refusal = {
  only: 'in an expression',
  instead: 'It works in place of a table, as in FROM range(1, 10) AS series(n).',
};
const HISTOGRAM: Refusal = {
  only: 'as a table',
  instead: 'histogram works in the SELECT list, where it counts each value.',
};

/** From what `duckdb_functions()` lists in DuckDB 2.0.1. */
const REFUSED: ReadonlyMap<string, Refusal> = new Map([
  // An argument sets the size of the result.
  ['approx_top_k', { instead: 'Count with GROUP BY, then ORDER BY and LIMIT.' }],
  ['array_resize', NO_OTHER],
  ['bitstring', NO_OTHER],
  ['bitstring_agg', NO_OTHER],
  ['equi_width_bins', NO_OTHER],
  ['format', ROUNDED],
  ['generate_series', SERIES],
  ['histogram', HISTOGRAM],
  ['histogram_values', HISTOGRAM],
  ['json_pretty', NO_OTHER],
  ['list_resize', NO_OTHER],
  ['lpad', PADDED],
  ['printf', ROUNDED],
  ['range', SERIES],
  ['repeat', NO_OTHER],
  ['repeat_row', NO_OTHER],
  ['rpad', PADDED],
  ['variant_bytes_to_variant', NO_OTHER],
  // The result can grow with every member of a list.
  ['array_reduce', LIST_AGGREGATE],
  ['list_reduce', LIST_AGGREGATE],
  ['reduce', LIST_AGGREGATE],
  // For short texts only.
  ['damerau_levenshtein', EDIT_DISTANCE],
  ['editdist3', EDIT_DISTANCE],
  ['levenshtein', EDIT_DISTANCE],
  // A wait.
  ['pg_sleep', NO_OTHER],
  ['sleep_ms', NO_OTHER],
  // SQL, or the name of a function, in a text, where none of these would be seen.
  ['aggregate', LIST_AGGREGATE],
  ['array_aggr', LIST_AGGREGATE],
  ['array_aggregate', LIST_AGGREGATE],
  ['combine_aggr', NO_OTHER],
  ['json_execute_serialized_sql', NO_OTHER],
  ['json_serialize_plan', NO_OTHER],
  ['list_aggr', LIST_AGGREGATE],
  ['list_aggregate', LIST_AGGREGATE],
  ['query', NO_OTHER],
  ['to_aggregate_state', NO_OTHER],
]);

/** Ways to group in one statement. CUBE over seven columns has 128. */
const MAX_GROUPINGS = 64;

/** What `json_serialize_sql` makes of a text: its statements, or none when it does not parse as SELECTs. */
const ParsedSql = z.object({ statements: z.array(z.unknown()).default([]) });

/**
 * Reads what `json_serialize_sql` returned for a caller's SQL. Returns whether the SQL is one SELECT, and throws
 * `denied_function` or `invalid_sql` for a call or grouping that is refused.
 */
export function checkParsedSql(json: string): boolean {
  const { statements } = ParsedSql.parse(JSON.parse(json));
  let groupings = 0;
  for (const { node, place } of nodesOf(statements)) {
    if (typeof node.function_name === 'string') checkCall(node.function_name.toLowerCase(), place);
    if (Array.isArray(node.group_sets)) groupings += node.group_sets.length;
  }
  if (groupings > MAX_GROUPINGS) {
    throw validationError(
      `The SQL groups in ${groupings} ways, and one query can group in ${MAX_GROUPINGS}.`,
      {
        reason: 'invalid_sql',
        recovery: { hint: 'Name the groupings you need with GROUPING SETS.' },
      },
    );
  }
  return statements.length === 1;
}

type Place = 'as a table' | 'in an expression';

function checkCall(name: string, place: Place): void {
  const refusal = REFUSED.get(name);
  if (refusal && (refusal.only ?? place) === place) throw deniedFunction(name, refusal);
}

function deniedFunction(name: string, { instead, only }: Refusal): McpError {
  return validationError(`The function ${name} is not available ${only ? `${only} ` : ''}here.`, {
    reason: 'denied_function',
    function: name,
    ...(instead && { recovery: { hint: instead } }),
  });
}

/** Every object of a parse tree, and whether it stands where a FROM names a table. */
function* nodesOf(tree: unknown): Generator<{ node: Record<string, unknown>; place: Place }> {
  const left: { value: unknown; place: Place }[] = [{ value: tree, place: 'in an expression' }];
  for (let next = left.pop(); next; next = left.pop()) {
    const { place, value } = next;
    if (typeof value !== 'object' || value === null) continue;
    const node = value as Record<string, unknown>;
    yield { node, place };
    for (const [key, child] of Object.entries(node)) {
      const isTable = node.type === 'TABLE_FUNCTION' && key === 'function';
      left.push({ value: child, place: isTable ? 'as a table' : 'in an expression' });
    }
  }
}
