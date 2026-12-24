/**
 * @fileoverview DuckDB's functions as the limits on a caller's SQL see them: those it cannot call, and how long the value of the others can be.
 * @module services/canvas/sql-functions
 */

import { z } from '@cyanheads/mcp-ts-core';
import { type McpError, validationError } from '@cyanheads/mcp-ts-core/errors';
import { argumentsOf, constantText, type Node, numberIn } from './sql-tree.js';

interface Refusal {
  /** What does the same, as a whole sentence. */
  instead?: string;
  /** The one place where it is refused. Absent, it is refused everywhere. */
  only?: Place;
  /** Whether these arguments keep the result small, so that the call is not refused. */
  unless?: (given: readonly Node[]) => boolean;
}

/** Characters that a constant can pad a text to, or times it can repeat one. */
const MAX_LENGTH = 1_000;

/** Items of a list that `range` makes from constants. */
const MAX_SERIES_ITEMS = 10_000;

const hasSmallLength = ([, length]: readonly Node[]): boolean => numberIn(length) <= MAX_LENGTH;

function isShortSeries(given: readonly Node[]): boolean {
  const [first = Number.NaN, last, step = 1] = given.map(numberIn);
  const items = last === undefined ? first : (last - first) / step;
  return Math.abs(items) <= MAX_SERIES_ITEMS;
}

/** A width comes from digits in the format, or through `*` or braces inside braces from another argument. */
function hasPlainFormat([format]: readonly Node[]): boolean {
  const text = constantText(format);
  return text !== undefined && !/\d{5}|\*|\{[^}]*\{/.test(text);
}

function namesAllowedAggregate([, name]: readonly Node[]): boolean {
  const aggregate = constantText(name)?.toLowerCase();
  if (aggregate === undefined) return false;
  const refusal = REFUSED.get(aggregate);
  return !refusal || refusal.only === 'as a table';
}

const NO_OTHER: Refusal = {};
const FORMATTED: Refusal = {
  instead:
    "Write the format as one constant with no width of five digits, as in printf('%.2f', x) or format('{:.2f}', x).",
  unless: hasPlainFormat,
};
const PADDED: Refusal = {
  instead: "Pad to a constant length of at most 1,000, as in lpad(x, 2, '0').",
  unless: hasSmallLength,
};
const REPEATED: Refusal = {
  instead: 'Repeat a text a constant number of times, at most 1,000.',
  unless: hasSmallLength,
};
const LIST_AGGREGATE: Refusal = {
  instead: 'list_sum, list_avg, list_min, list_max, and list_median take the list alone.',
};
const NAMED_AGGREGATE: Refusal = {
  instead: "Name the aggregate as a constant, as in list_aggregate(x, 'stddev_samp').",
  unless: namesAllowedAggregate,
};
const SERIES: Refusal = {
  only: 'in an expression',
  instead:
    'Give constants that make at most 10,000 items, as in unnest(range(0, 90, 10)), or use it in place of a table, as in FROM range(1, 10) AS series(n).',
  unless: isShortSeries,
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
  ['format', FORMATTED],
  ['generate_series', SERIES],
  ['histogram', HISTOGRAM],
  ['histogram_values', HISTOGRAM],
  ['json_pretty', NO_OTHER],
  ['list_resize', NO_OTHER],
  ['lpad', PADDED],
  ['printf', FORMATTED],
  ['range', SERIES],
  ['repeat', REPEATED],
  ['repeat_row', NO_OTHER],
  ['rpad', PADDED],
  ['variant_bytes_to_variant', NO_OTHER],
  // A list goes through a function item by item.
  ['array_reduce', LIST_AGGREGATE],
  ['list_reduce', LIST_AGGREGATE],
  ['reduce', LIST_AGGREGATE],
  // A wait.
  ['pg_sleep', NO_OTHER],
  ['sleep_ms', NO_OTHER],
  // SQL, or the name of a function, in a text, where none of these would be seen.
  ['aggregate', NAMED_AGGREGATE],
  ['array_aggr', NAMED_AGGREGATE],
  ['array_aggregate', NAMED_AGGREGATE],
  ['combine_aggr', NO_OTHER],
  ['current_query', NO_OTHER],
  ['duckdb_format_sql', NO_OTHER],
  ['json_deserialize_sql', NO_OTHER],
  ['json_execute_serialized_sql', NO_OTHER],
  ['json_serialize_plan', NO_OTHER],
  ['json_serialize_sql', NO_OTHER],
  ['list_aggr', NAMED_AGGREGATE],
  ['list_aggregate', NAMED_AGGREGATE],
  ['query', NO_OTHER],
  ['to_aggregate_state', NO_OTHER],
]);

/** Ways to group in one statement. CUBE over seven columns has 128. */
const MAX_GROUPINGS = 64;

const words = (text: string): string[] => text.trim().split(/\s+/);

/** Their value is a number, a date, a truth value, or a short text of a fixed length. */
export const SCALARS: ReadonlySet<string> = new Set(
  words(`
    + - * / // % ** ^ @ & && | << >> ~ < <= = != >= > !__postfix ^@ ~~ !~~ ~~* !~~* ~~~ <@ @> <->
    like_escape not_like_escape ilike_escape not_ilike_escape
    abs acos acosh add asin asinh atan atan2 atanh bit_count bit_length bit_position cbrt ceil ceiling cos
    cosh cot degrees divide even exp factorial fdiv floor fmod gamma gcd greatest_common_divisor isfinite
    isinf isnan lcm least_common_multiple lgamma ln log log10 log2 mod multiply nextafter pi pow power
    radians random round round_even roundbankers sign signbit sin sinh sqrt subtract tan tanh trunc xor
    approx_count_distinct approx_quantile avg bit_and bit_or bit_xor bool_and bool_or corr count count_if
    count_star countif covar_pop covar_samp cume_dist dense_rank entropy favg fsum geomean geometric_mean
    kahan_sum kurtosis kurtosis_pop mad mean median ntile percent_rank product quantile_cont rank rank_dense
    regr_avgx regr_avgy regr_count regr_intercept regr_r2 regr_slope regr_sxx regr_sxy regr_syy row_number
    sem skewness stddev stddev_pop stddev_samp sum sum_no_overflow sumkahan var_pop var_samp variance wavg
    weighted_avg
    ascii char_length character_length chr contains damerau_levenshtein editdist3 ends_with hamming hash
    instr jaccard jaro_similarity jaro_winkler_similarity len length length_grapheme levenshtein md5
    md5_number mismatches octet_length ord position prefix regexp_full_match regexp_matches sha1 sha256
    starts_with strlen strpos suffix typeof unicode
    age century current_date current_localtime current_localtimestamp current_timestamp date_add date_diff
    date_part date_sub date_trunc datediff datepart datesub datetrunc day dayname dayofmonth dayofweek
    dayofyear days_in_month decade epoch epoch_ms epoch_ns epoch_us era get_current_timestamp hour isodow
    isoyear last_day make_date make_time make_timestamp microsecond millennium millisecond minute month
    monthname now quarter second strptime time_bucket to_days to_hours to_microseconds to_milliseconds
    to_minutes to_months to_seconds to_timestamp to_weeks to_years today try_strptime week weekday
    weekofyear year yearweek
    array_contains array_has array_has_all array_has_any array_indexof array_length array_position
    array_unique cardinality json_array_length json_contains json_exists json_type json_valid list_approx_count_distinct
    list_avg list_bool_and list_bool_or list_contains list_cosine_distance list_cosine_similarity list_count
    list_distance list_dot_product list_entropy list_has list_has_all list_has_any list_indexof
    list_inner_product list_kurtosis list_mad list_median list_position list_product list_sem list_skewness
    list_stddev_pop list_stddev_samp list_sum list_unique list_var_pop list_var_samp map_contains
    map_contains_value struct_contains struct_has struct_position
  `),
);

/** Their value is one of those they are given, or a part of it. */
export const PICKS: ReadonlySet<string> = new Set(
  words(`
    any_value arbitrary arg_max arg_max_null arg_max_nulls_last arg_min arg_min_null arg_min_nulls_last
    argmax argmin constant_or_null element_at first first_value greatest if lag last last_value lead least
    map_extract_value max max_by min min_by mode nth_value nullif quantile quantile_disc struct_extract
  `),
);

/** Their value is one item of a list. */
export const ITEMS: ReadonlySet<string> = new Set(
  words(`
    array_extract generate_subscripts list_any_value list_element list_extract list_first list_last list_max list_min list_mode unnest
  `),
);

/** Of {@link ITEMS}, those that make a row of each. */
export const UNNESTS: ReadonlySet<string> = new Set(words('generate_subscripts unnest'));

/** Their value is a list of items that were in the lists they are given. */
export const KEEPS: ReadonlySet<string> = new Set(
  words(`
    array_cat array_concat array_distinct array_intersect array_reverse array_reverse_sort array_slice array_sort
    array_where flatten list_cat list_concat list_distinct list_intersect list_reverse list_reverse_sort
    list_slice list_sort list_where
  `),
);

/** Of {@link PICKS}, those that copy a value before they return it. */
export const COPIED_PICKS: ReadonlySet<string> = new Set(
  words(`
    any_value arbitrary arg_max arg_max_null arg_max_nulls_last arg_min arg_min_null arg_min_nulls_last
    argmax argmin first greatest last least max max_by min min_by mode quantile quantile_disc
  `),
);

const COLLECTED: ReadonlySet<string> = new Set(
  words(`
    array_agg group_concat histogram histogram_exact json_group_array json_group_object
    json_group_structure list listagg map_agg string_agg variant_group_array
  `),
);

/** Whether the value of an aggregate holds a whole column. */
export const collects = (name: string): boolean => COLLECTED.has(name);

/** They write one item or field for each argument. */
export const LIST_PARTS: ReadonlySet<string> = new Set(
  words('array_value list_pack list_value row struct_pack'),
);

/** Of {@link LIST_PARTS}, those that make a list. */
export const LISTS: ReadonlySet<string> = new Set(words('array_value list_pack list_value'));

/** Of the functions that take a lambda, those that keep what it returns. */
export const CONVERTS: ReadonlySet<string> = new Set(
  words('apply array_apply array_transform list_apply list_transform'),
);

/** The other arguments can stand in the value once for each character or item of the first. */
export const MULTIPLIES: ReadonlySet<string> = new Set(
  words(`
    array_select array_to_string array_to_string_comma_default from_json from_json_strict json_extract
    json_extract_path json_extract_string json_transform json_transform_strict list_select list_string_agg
    regexp_extract regexp_replace replace
  `),
);

/** They make a list of parts of a text. */
export const SPLITS: ReadonlySet<string> = new Set(
  words(`
    regexp_extract_all regexp_split_to_array split str_split str_split_regex string_split string_split_regex string_to_array
  `),
);

/** Which argument says how many values they pick, where one is given. */
export const TOPS: ReadonlyMap<string, number> = new Map([
  ['max', 1],
  ['min', 1],
  ...words('arg_max arg_max_null arg_max_nulls_last arg_min arg_min_null arg_min_nulls_last').map(
    (name): [string, number] => [name, 2],
  ),
  ...words('argmax argmin max_by min_by').map((name): [string, number] => [name, 2]),
]);

/** How many times as long as its arguments the value can be, where that is more than once. A list takes room for each item. */
export const GROWTH: ReadonlyMap<string, number> = new Map([
  ...words(
    'array_to_json json_array json_object json_quote row_to_json strftime to_json url_encode',
  ).map((name): [string, number] => [name, 3]),
  ...words('bin to_base to_binary').map((name): [string, number] => [name, 8]),
  ...words('base64 hex to_base64 to_hex').map((name): [string, number] => [name, 2]),
  ['parse_path', 20],
  ...[...SPLITS].map((name): [string, number] => [name, 20]),
  ['translate', 4],
]);

/** Their value is a text, never a list. */
export const TEXTS: ReadonlySet<string> = new Set(
  words(`
    array_to_string concat concat_ws format group_concat lcase left lower lpad ltrim md5 printf regexp_extract
    regexp_replace repeat replace reverse listagg string_agg right rpad rtrim split_part strftime strip_accents substr substring to_base translate trim ucase upper ||
  `),
);

/** Which argument says how many characters of the first they keep. */
export const CUTS: ReadonlyMap<string, number> = new Map([
  ['left', 1],
  ['right', 1],
  ['substr', 2],
  ['substring', 2],
]);

export const TEXT_TYPES: ReadonlySet<string> = new Set(words('bpchar char string text varchar'));

/** Types whose text is short, in lower case. */
export const SCALAR_TYPES: ReadonlySet<string> = new Set([
  ...words(`
    bigint bool boolean date datetime dec decimal double float float4 float8 hugeint int int1 int2 int4 int8
    integer interval long logical numeric real short signed smallint time timestamp timestamptz tinyint ubigint
    uhugeint uinteger usmallint utinyint uuid
  `),
  'timestamp with time zone',
]);

/** What `json_serialize_sql` makes of a text: its statements, or none when it does not parse as SELECTs. */
const ParsedSql = z.object({ statements: z.array(z.unknown()).default([]) });

/**
 * Reads what `json_serialize_sql` returned for a caller's SQL. Returns its SELECT statements, which are none when
 * another kind is among them, and throws `denied_function` or `invalid_sql` for a call or grouping that is refused.
 */
export function readParsedSql(json: string): unknown[] {
  const { statements } = ParsedSql.parse(JSON.parse(json));
  let groupings = 0;
  for (const { node, place } of nodesOf(statements)) {
    if (typeof node.function_name === 'string') checkCall(node, node.function_name, place);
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
  return statements;
}

type Place = 'as a table' | 'in an expression';

function checkCall(call: Node, functionName: string, place: Place): void {
  const name = functionName.toLowerCase();
  const refusal = REFUSED.get(name);
  if (!refusal || (refusal.only ?? place) !== place || refusal.unless?.(argumentsOf(call))) return;
  throw deniedFunction(name, refusal);
}

function deniedFunction(name: string, { instead, only, unless }: Refusal): McpError {
  const place = `${only ? `${only} ` : ''}${unless ? 'with these arguments' : 'here'}`;
  return validationError(`The function ${name} is not available ${place}.`, {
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
