/**
 * @fileoverview Reads DuckDB's parse of a caller's SQL: names, arguments, constants, and the tables it names.
 * @module services/canvas/sql-tree
 */

export type Node = Readonly<Record<string, unknown>>;

export const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null;
export const nameOf = (value: unknown): string =>
  typeof value === 'string' ? value.toLowerCase() : '';
export const lastOf = (value: unknown): unknown =>
  Array.isArray(value) ? value.at(-1) : undefined;
export const isEmpty = (list: unknown): boolean => !Array.isArray(list) || list.length === 0;

export const argumentsOf = ({ arguments: given }: Node): Node[] =>
  (Array.isArray(given) ? given : []).map(({ expression }: Node) => expression).filter(isNode);

/** Characters in the names of a call's arguments, which are the fields of a struct. */
export const argumentNames = ({ arguments: given }: Node): number =>
  (Array.isArray(given) ? given : []).reduce(
    (sum: number, argument: Node) => sum + nameOf(argument.name).length,
    0,
  );

/** The queries of a WITH, in order. */
export const entriesOf = (map: unknown): { key: unknown; value: Node }[] =>
  (isNode(map) && Array.isArray(map.map) ? map.map : []).filter(
    (entry) => isNode(entry) && isNode(entry.value),
  );

/** `*`, which keeps the names of all columns. */
export const isPlainStar = ({
  alias,
  class: kind,
  columns,
  rename_list,
  replace_list,
}: Node): boolean =>
  kind === 'STAR' && !alias && !columns && [rename_list, replace_list].every(isEmpty);

/** The number a constant holds, and `NaN` for anything else. */
export const numberIn = (node: unknown): number =>
  isNode(node) && node.class === 'CONSTANT' && isNode(node.literal)
    ? Number(node.literal.text)
    : Number.NaN;

/** The characters in a part of the parse tree: at least those of the name DuckDB makes of it. */
export function textIn(tree: unknown): number {
  const left: unknown[] = [tree];
  let chars = 0;
  while (left.length > 0) {
    const value = left.pop();
    if (typeof value === 'string') chars += value.length + 2;
    else if (isNode(value)) for (const child of Object.values(value)) left.push(child);
  }
  return chars;
}

/** The rows that LIMIT leaves, when a constant says how many. */
export function limitOf({ modifiers }: Node): number {
  return (Array.isArray(modifiers) ? modifiers : [])
    .filter((modifier: Node) => modifier.limit_type === 'ROW_COUNT')
    .map(({ limit }: Node) => numberIn(limit))
    .filter((limit) => limit >= 0)
    .reduce((least, limit) => Math.min(least, limit), Number.POSITIVE_INFINITY);
}

/** Names of the tables a statement reads, in lower case. Names that a WITH sets are among them. */
export function tablesIn(statements: readonly unknown[]): string[] {
  const names = new Set<string>();
  const left: unknown[] = [...statements];
  while (left.length > 0) {
    const value = left.pop();
    if (!isNode(value)) continue;
    if (value.type === 'BASE_TABLE') names.add(nameOf(value.table_name));
    for (const child of Object.values(value)) left.push(child);
  }
  return [...names];
}
