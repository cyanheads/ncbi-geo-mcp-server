/**
 * @fileoverview How large a caller's SELECT is once every alias, subquery, and star stands written out where it is used, and how much text and how many list items it builds from one row. Works on DuckDB's own parse, and errs upwards.
 * @module services/canvas/sql-size
 */

import { type McpError, validationError } from '@cyanheads/mcp-ts-core/errors';
import {
  CONVERTS,
  COPIED_PICKS,
  COPIES,
  CUTS,
  collects,
  GROWTH,
  ITEMS,
  KEEPS,
  LIST_PARTS,
  LISTS,
  MULTIPLIES,
  PAIRS,
  PATTERNS,
  PICKS,
  SCALAR_TYPES,
  SCALARS,
  SPLITS,
  TEXT_TYPES,
  TEXTS,
  TOPS,
  UNNESTS,
} from './sql-functions.js';
import {
  added,
  beside,
  builds,
  type Cell,
  type Cost,
  cellOf,
  copied,
  enclosing,
  endless,
  itemOf,
  keepLarger,
  larger,
  largestOf,
  NO_CELL,
  NO_COST,
  NOTHING,
  type Part,
  repeated,
  SCALAR_CHARS,
  shortened,
  times,
  together,
  unnamed,
  valueCost,
  wholeRow,
  widest,
  withCost,
} from './sql-part.js';
import {
  argumentNames,
  argumentsOf,
  entriesOf,
  isEmpty,
  isNode,
  isPlainStar,
  lastOf,
  limitOf,
  type Node,
  nameOf,
  numberIn,
  textIn,
} from './sql-tree.js';

/** What the canvas knows about a staged table. */
export interface TableSize {
  columnCount: number;
  /** The longest text in a column that `texts` leaves out. */
  otherChars: number;
  rowCount: number;
  /** Columns of text, and the length of the longest in each. */
  texts: [column: string, chars: number][];
}

/** Columns that {@link TableSize.texts} names at most: those with the longest texts. */
const MAX_NAMED_TEXTS = 200;

/** `longest` has the length of the longest text of each text column. */
export function sizeOfTable(
  columnCount: number,
  rowCount: number,
  longest: ReadonlyMap<string, number>,
): TableSize {
  const texts = [...longest].sort(([, a], [, b]) => b - a);
  const otherChars = texts[MAX_NAMED_TEXTS]?.[1] ?? 0;
  return { columnCount, otherChars, rowCount, texts: texts.slice(0, MAX_NAMED_TEXTS) };
}

/** A list made of a text can have an item for every second character, and each takes {@link SCALAR_CHARS}. */
const NESTING = 10;

/** The shortest field in the structure that `json_transform` takes, such as `"a":"INT",`. */
const JSON_FIELD_CHARS = 8;

/** The longest name a staged column has, about. */
const NAME_CHARS = 50;

/** A whole column in one value is taken as this long, unless the table has so few rows that it is shorter. */
const COLLECTED_CHARS = 12_500;

/** A table the canvas has no record of, which DuckDB will not find either. */
const UNKNOWN_TABLE: TableSize = {
  columnCount: 100,
  otherChars: 250,
  rowCount: Number.POSITIVE_INFINITY,
  texts: [],
};

const LIMITS: Cost = {
  columns: 100_000,
  expressions: 50_000,
  names: 10_000_000,
  sources: 500,
  text: 100_000,
  // A sum of 500 columns comes to 84 million.
  work: 100_000_000,
};

/** The lengths of two texts that a function compares character by character, multiplied. */
const MAX_PAIR = 2_000_000;

/** Columns one PIVOT makes: the values of its keys multiplied, for each aggregate. */
const MAX_PIVOT_COLUMNS = 10_000;

/** Columns of a table function or SUMMARIZE, at most. */
const FUNCTION_COLUMNS = 15;

/** Expressions that SUMMARIZE writes for one column. */
const SUMMARY_EXPRESSIONS = 20;

/** Parts of the parse tree to read. The recursive side of a WITH is read twice. */
const MAX_STEPS = 2_000_000;

/** Counted repetitions in a pattern, such as `{3}`, multiplied. */
const MAX_REPEATS = 100;

interface Scope {
  cells: ReadonlyMap<string, Cell>;
  /** For a name that is not in `cells`. */
  other: Cell;
  source: Part;
}

/** The queries a WITH has named, by name in lower case. */
type Named = ReadonlyMap<string, Part>;

/** Throws `invalid_sql` for a statement over a limit. `tables` are those the statement names, in lower case. */
export function checkSqlSize(
  statements: readonly unknown[],
  tables: ReadonlyMap<string, TableSize>,
): void {
  const { cost } = new SqlSize(tables).of(statements, scopeOf(NOTHING), new Map());
  // Written so that a sum which is no number, such as nothing taken endless times, is over the limit too.
  const isOver = (measure: keyof Cost) => !(cost[measure] <= LIMITS[measure]);
  if (isOver('text')) {
    throw tooLarge(
      `This SQL builds texts or lists of more than ${count(LIMITS.text)} characters from one row.`,
      'Work on rows with GROUP BY and window functions, use string_agg or list last, and cut long texts first, as in left(description, 200).',
    );
  }
  for (const [measure, what] of [
    ['columns', 'columns'],
    ['expressions', 'expressions'],
    ['sources', 'SELECTs and tables'],
  ] as const) {
    if (isOver(measure)) {
      throw tooLarge(
        `Written out in full, this SQL has more than ${count(LIMITS[measure])} ${what}.`,
        'Name the columns you need in place of *, and use an earlier column or subquery fewer times.',
      );
    }
  }
  if (isOver('names')) {
    throw tooLarge(
      'The column names of this SQL are too long.',
      'Give columns short names, and use \\1 in the name after COLUMNS only once.',
    );
  }
  if (isOver('work')) {
    throw tooLarge(
      'This SQL has too many expressions inside one another.',
      'Split long sums over several columns, or read the values as rows and use sum with GROUP BY.',
    );
  }
}

class SqlSize {
  private readonly tables: ReadonlyMap<string, TableSize>;
  private steps = 0;

  constructor(tables: ReadonlyMap<string, TableSize>) {
    this.tables = tables;
  }

  /** Any part of the parse tree. */
  of(value: unknown, scope: Scope, named: Named): Part {
    if (++this.steps > MAX_STEPS) throw tooLarge('This SQL is too long.', 'Split it in two.');
    if (Array.isArray(value)) return together(value.map((item) => this.of(item, scope, named)));
    if (!isNode(value)) return NOTHING;
    if (typeof value.type === 'string' && value.type.endsWith('_NODE')) {
      return this.ofQuery(value, scope, named);
    }
    if (value.class === undefined) return this.ofRows(value, scope, named);
    return this.ofExpression(value, scope, named);
  }

  /** What a FROM names, and every object that only holds others. */
  private ofRows(node: Node, scope: Scope, named: Named): Part {
    switch (node.type) {
      case 'BASE_TABLE': {
        const name = nameOf(node.table_name);
        return aliased(named.get(name) ?? this.ofTable(name), node);
      }
      case 'JOIN': {
        const { left, right, ...condition } = node;
        const sides = [left, right].map((side) => this.of(side, scope, named));
        const rowCount = sides.reduce((product, side) => product * (side.rowCount + 1), 1);
        const rows = { ...repeated(beside(sides)), rowCount };
        return withCost(
          rows,
          valueCost(this.of(Object.values(condition), scopeOf(rows, scope), named)),
        );
      }
      case 'PIVOT': {
        const { source, ...rest } = node;
        const rows = this.of(source, scope, named);
        const values = this.of(Object.values(rest), scopeOf(rows, scope), named);
        const added = pivotColumns(node);
        return aliased(
          withCost(
            {
              ...rows,
              cell: larger(rows.cell, values.cell),
              columnCount: rows.columnCount + added.count,
              names: rows.names + added.names,
              rowCount: rows.rowCount * (added.isUnpivot ? rows.columnCount : 1),
            },
            valueCost(values),
          ),
          node,
        );
      }
      case 'TABLE_FUNCTION': {
        const { cell, cost } = this.of(node.function, scope, named);
        const columnCount = Math.max(FUNCTION_COLUMNS, cell.fields);
        const names = columnCount * NAME_CHARS + Math.min(cell.width, LIMITS.text);
        const rowCount = Number.POSITIVE_INFINITY;
        return aliased({ ...NOTHING, cell, columnCount, cost, names, rowCount }, node);
      }
      case 'EXPRESSION_LIST': {
        const lists = Array.isArray(node.values) ? node.values.filter(Array.isArray) : [];
        const each = lists.flat().map((value) => this.of(value, scope, named));
        const values = together(each);
        const columnCount = lists[0]?.length ?? 0;
        const cell = { ...largestOf(each), expressions: 1, work: 1 };
        const names = columnCount * NAME_CHARS;
        const rows = { ...NOTHING, cell, columnCount, names, rowCount: lists.length };
        return aliased(withCost(rows, valueCost(values)), node);
      }
      case 'SHOW_REF': {
        // SUMMARIZE and DESCRIBE, whose rows are the columns of what they read.
        const { cell, columnCount, cost } = this.of(node.query, scope, named);
        const expressions = columnCount * SUMMARY_EXPRESSIONS;
        const names = FUNCTION_COLUMNS * NAME_CHARS;
        const rowCount = columnCount;
        const rows = { ...NOTHING, cell, columnCount: FUNCTION_COLUMNS, cost, names, rowCount };
        return aliased(withCost(rows, { ...NO_COST, expressions }), node);
      }
      default:
        return aliased(this.of(Object.values(node), scope, named), node);
    }
  }

  private ofTable(name: string): Part {
    const { columnCount, otherChars, rowCount, texts } = this.tables.get(name) ?? UNKNOWN_TABLE;
    const cellWith = (chars: number) => cellOf(Math.max(chars, SCALAR_CHARS));
    return {
      ...NOTHING,
      cell: cellWith(otherChars),
      cells: new Map(texts.map(([column, chars]) => [column.toLowerCase(), cellWith(chars)])),
      columnCount,
      rowCount,
      cost: { ...NO_COST, sources: 1 },
      names: columnCount * NAME_CHARS,
    };
  }

  private ofQuery(query: Node, outer: Scope, before: Named): Part {
    const named = new Map(before);
    const { cte_map, from_table, select_list, ...clauses } = query;
    for (const { key, value } of entriesOf(cte_map)) {
      const rows = this.of(value.query_node, outer, named);
      const isRenamed = Array.isArray(value.aliases) && value.aliases.length > 0;
      named.set(nameOf(key), isRenamed ? unnamed(rows) : rows);
    }
    if (query.type === 'RECURSIVE_CTE_NODE') return this.ofRecursion(query, outer, named);
    // The names of a set operation are those of its first side, and its values come from all.
    if (!Array.isArray(select_list)) {
      const { children, ...order } = clauses;
      const sides = Array.isArray(children) ? children : [];
      const parts = sides.map((side) => this.of(side, outer, named));
      const rowCount = parts.reduce((sum, part) => sum + part.rowCount, 0);
      const rows = { ...beside(parts), rowCount };
      const cost = valueCost(this.of(Object.values(order), scopeOf(rows, outer), named));
      return unnamed(withCost(rows, cost));
    }

    const source = this.of(from_table, outer, named);
    const inner = scopeOf(source, outer);
    /** A name can also be an alias set earlier in the list. */
    const visible = new Map(inner.cells);
    const scope: Scope = { ...inner, cells: visible };
    const cells = new Map<string, Cell>();
    let rest = NO_CELL;
    const items = select_list.filter(isNode).map((item) => {
      const part = this.of(item, scope, named);
      const alias = nameOf(item.alias);
      const name = alias || nameOf(lastOf(item.column_names));
      if (name) keepLarger(cells, name, part.cell);
      if (alias) keepLarger(visible, alias, part.cell);
      if (isPlainStar(item)) {
        for (const [each, cell] of source.cells) if (!cell.isRow) keepLarger(cells, each, cell);
        rest = larger(rest, source.cell);
      } else if (!name || part.isPerColumn || part.unnested > 0) {
        rest = larger(rest, part.cell);
      }
      return part;
    });
    const others = this.of(Object.values(clauses), scope, named);

    const copiesOf = ({ cell, isPerColumn, unnested }: Part) =>
      Math.max(isPerColumn ? source.columnCount : 1, unnested > 0 ? cell.fields : 1, 1);
    const columnCount = items.reduce((sum, item) => sum + copiesOf(item), 0);
    const names = select_list
      .filter(isNode)
      .reduce((sum, item, index) => sum + namesOf(item, items[index] ?? NOTHING, source), 0);
    const costs = items.map((item) => times(valueCost(item), copiesOf(item)));
    const unnested = items.reduce((most, item) => Math.max(most, item.unnested), 0);
    const rows: Part = {
      ...NOTHING,
      cell: rest,
      cells,
      columnCount,
      cost: [source.cost, ...costs, times(valueCost(others), copiesOf(others))].reduce(added, {
        ...NO_COST,
        columns: columnCount,
        names,
        sources: 1,
      }),
      names,
      rowCount: Math.min(source.rowCount * Math.max(unnested, 1), limitOf(query)),
    };
    return unnested > 0 ? repeated(rows) : rows;
  }

  /** The recursive side reads its own rows. When it makes them longer, no length can be given. */
  private ofRecursion(query: Node, outer: Scope, before: Named): Part {
    const first = unnamed(this.of(query.left, outer, before));
    const recur = (rows: Part) =>
      this.of(query.right, outer, new Map(before).set(nameOf(query.cte_name), rows));
    const start = {
      ...first,
      rowCount: Number.POSITIVE_INFINITY,
      cell: larger(first.cell, cellOf(SCALAR_CHARS)),
    };
    const next = recur(start);
    const grows = widest(next).width > start.cell.width;
    const right = grows ? recur({ ...start, cell: endless(start.cell) }) : next;
    return { ...unnamed(beside([first, right])), rowCount: Number.POSITIVE_INFINITY };
  }

  private ofExpression(node: Node, scope: Scope, named: Named): Part {
    switch (node.class) {
      case 'COLUMN_REF':
        return { ...NOTHING, cell: columnNamed(node.column_names, scope) };
      case 'POSITIONAL_REFERENCE':
        return { ...NOTHING, cell: largestIn(scope) };
      case 'CONSTANT': {
        const text = isNode(node.literal) ? String(node.literal.text ?? '') : '';
        return { ...NOTHING, cell: { ...cellOf(text.length), repeats: repeatsIn(text) } };
      }
      case 'STAR': {
        const inside = this.of(Object.values(node), scope, named);
        return { ...enclosing(inside, largestIn(scope)), isPerColumn: true };
      }
      case 'SUBQUERY': {
        // It gives one value to each row of the query around it.
        const inside = this.of(Object.values(node), scope, named);
        const cell = widest(repeated(inside));
        const isValue = node.subquery_type === 'SCALAR';
        return { ...NOTHING, cost: inside.cost, cell: isValue ? cell : cellOf(SCALAR_CHARS) };
      }
      case 'CAST':
        return this.ofCast(node, scope, named);
      case 'FUNCTION':
      case 'WINDOW':
        return this.ofCall(node, scope, named);
      case 'CASE': {
        const checks = Array.isArray(node.case_checks) ? node.case_checks.filter(isNode) : [];
        const results = [node.else_expr, ...checks.map(({ then_expr }) => then_expr)];
        const [values, conditions] = [results, checks.map(({ when_expr }) => when_expr)].map(
          (nodes) => nodes.map((each) => this.of(each, scope, named)),
        ) as [Part[], Part[]];
        return enclosing(together([...values, ...conditions]), largestOf(values));
      }
      case 'COMPARISON':
      case 'CONJUNCTION':
        return enclosing(this.of(Object.values(node), scope, named), cellOf(SCALAR_CHARS));
      default: {
        // COALESCE, IN, IS NULL, an element or slice of a list: one of the values inside, or a truth value.
        const { child, children, ...others } = node;
        const nodes = [child, ...(Array.isArray(children) ? children : [])].filter(isNode);
        const values = nodes.map((each) => this.of(each, scope, named));
        const inside = together([...values, this.of(Object.values(others), scope, named)]);
        const [first = NOTHING] = values;
        if (node.type === 'ARRAY_EXTRACT') return enclosing(inside, itemOf(first.cell));
        if (node.type === 'ARRAY_SLICE') return builds(inside, sliced(first.cell, nodes));
        return enclosing(inside, largestOf(values));
      }
    }
  }

  private ofCast(node: Node, scope: Scope, named: Named): Part {
    const inside = this.of(Object.values(node), scope, named);
    const type = isNode(node.type_expr) ? nameOf(node.type_expr.type_name) : '';
    if (SCALAR_TYPES.has(type)) return enclosing(inside, cellOf(SCALAR_CHARS));
    const isNested = !TEXT_TYPES.has(type);
    const width = inside.cell.width * (isNested ? NESTING : 1);
    const fields = Math.max(inside.cell.fields, textIn(node.type_expr) / 4);
    return builds(inside, { ...inside.cell, fields: isNested ? fields : 0, isNested, width });
  }

  private ofCall(node: Node, scope: Scope, named: Named): Part {
    const { arguments: _given, ...others } = node;
    const name = nameOf(node.function_name);
    const nodes = argumentsOf(node);
    if (nodes[1]?.class === 'LAMBDA') return this.ofItems(name, nodes, scope, named);
    const parts = nodes.map((each) => this.of(each, scope, named));
    const rest = this.of(Object.values(others), scope, named);
    const inside = copied(together([...parts, rest]), COPIES.get(name) ?? 1);
    const cells = parts.map(({ cell }) => cell);
    const [first = NO_CELL, second = NO_CELL] = cells;
    const all = together(parts).cell;
    const isNested = !TEXTS.has(name);
    const made: Cell = { ...all, fields: isNested ? all.fields : 0, isNested, item: null };

    if (collects(name)) {
      const whole = scope.source.rowCount * (all.width + SCALAR_CHARS);
      const isCollected = !(whole <= COLLECTED_CHARS);
      const width = isCollected ? COLLECTED_CHARS + all.width : whole;
      const cell = { ...made, isCollected, item: isNested ? all : null, width };
      if (node.class !== 'WINDOW') return enclosing(inside, cell);
      // A window has such a value on each row.
      return isCollected ? enclosing(inside, endless(cell)) : builds(inside, cell);
    }
    if (PAIRS.has(name) && first.width * second.width > MAX_PAIR) throw longPair(name, cells);
    if (PATTERNS.has(name) && second.repeats > MAX_REPEATS) throw longPattern(name);
    if (name === '+' && all.isNested) return builds(inside, made);
    if (SCALARS.has(name)) return enclosing(inside, cellOf(SCALAR_CHARS));
    if (ITEMS.has(name)) {
      const item = enclosing(inside, itemOf(first));
      const unnested = Math.max(1, first.width / SCALAR_CHARS);
      return UNNESTS.has(name) ? { ...item, unnested } : item;
    }
    if (PICKS.has(name)) {
      const value = severalPicked(name, nodes, cells) ?? cells.reduce(larger, NO_CELL);
      // An aggregate keeps a copy of each value it picks on its way, which counts when the values are whole columns.
      const isCopied = COPIED_PICKS.has(name) && !Number.isFinite(value.width);
      return (isCopied ? builds : enclosing)(inside, value);
    }
    if (LIST_PARTS.has(name)) {
      const names = argumentNames(node);
      const width = cells.reduce((sum, cell) => sum + Math.max(cell.width, SCALAR_CHARS), names);
      const fields = cells.reduce((sum, cell) => sum + Math.max(cell.fields, 1), 0);
      const item = LISTS.has(name) ? largestOf(parts) : null;
      // A list of constants is made once, not for each row.
      const isConstant = nodes.every(({ class: kind }) => kind === 'CONSTANT');
      return (isConstant ? enclosing : builds)(inside, { ...made, fields, item, width });
    }
    if (MULTIPLIES.has(name)) {
      const by = cells.slice(1).reduce((product, { width }) => product * Math.max(width, 1), 1);
      const fields = isNested ? all.fields + by / JSON_FIELD_CHARS : 0;
      return builds(inside, {
        ...made,
        fields,
        width: first.width * (isNested ? max(by, NESTING) : by),
      });
    }
    const grown = all.width * (GROWTH.get(name) ?? 1) + argumentNames(node);
    const fields = isNested ? made.fields + nodes.length : 0;
    // A part of a text that was split can be all of it.
    const item = KEEPS.has(name) ? largestOf(parts).item : SPLITS.has(name) ? first : null;
    return builds(inside, { ...made, fields, item, width: Math.min(grown, cutAt(name, nodes)) });
  }

  /** A function that goes through a list with a lambda. The list is taken as many short items, and as one long item. */
  private ofItems(name: string, nodes: readonly Node[], scope: Scope, named: Named): Part {
    const [list = {}, lambda = {}, ...others] = nodes;
    const given = this.of(list, scope, named);
    const rest = this.of(others, scope, named);
    const { width } = given.cell;
    const count = Math.max(1, width / SCALAR_CHARS);
    const [first, ...second] = [
      { count, item: cellOf(SCALAR_CHARS) },
      { count: 1, item: { ...itemOf(given.cell), width } },
    ].map(({ count, item }) => {
      const body = this.of(lambda.expr, withItems(scope, lambda.lhs, item), named);
      const each = Math.max(body.cell.width, SCALAR_CHARS);
      return { body, text: body.cost.text * count, width: count * each };
    });
    const bodies = [first, ...second].filter((each) => each !== undefined);
    const largest = bodies.reduce((a, b) => (b.text + b.width > a.text + a.width ? b : a));
    const isKept = !CONVERTS.has(name);
    const item = isKept
      ? given.cell.item
      : { ...largest.body.cell, isCollected: given.cell.isCollected };
    const value = { ...given.cell, isNested: true, item, width: isKept ? width : largest.width };
    const inside = together([given, largest.body, rest]);
    return builds(withCost(inside, { ...NO_COST, text: largest.text }), value);
  }
}

const max = (a: number, b: number) => Math.max(a, b);
const count = (value: number) => value.toLocaleString('en-US');

/** New column names say nothing about what is behind them. The alias of the rows can stand for a whole row. */
function aliased(rows: Part, { alias, column_name_alias, table_name }: Node): Part {
  const { cell, cells: known, ...other } = isEmpty(column_name_alias) ? rows : unnamed(rows);
  const cells = new Map(known);
  const names = rows.names + textIn(column_name_alias);
  const name = nameOf(alias) || nameOf(table_name);
  if (name && !cells.has(name)) cells.set(name, wholeRow({ ...other, cell, cells, names }));
  return { ...other, cell, cells, names };
}

/** The characters in the names that one item of a SELECT list gives its columns. */
function namesOf(item: Node, { cell, isPerColumn, unnested }: Part, source: Part): number {
  const alias = typeof item.alias === 'string' ? item.alias : '';
  if (unnested > 0 && cell.fields > 0) {
    return Math.min(cell.width, LIMITS.text) + cell.fields * (alias.length + 1);
  }
  if (!isPerColumn) return alias.length || textIn(item);
  if (!alias) return source.names + textIn(item);
  // `\1` in the name stands for a part of the column's own name, and `\0` for all of it.
  const parts = alias.match(/\\\d/g)?.length ?? 0;
  return source.columnCount * alias.length + parts * source.names;
}

/** The columns a PIVOT adds, and the characters in their names. An UNPIVOT adds two. */
function pivotColumns({ aggregates, pivots }: Node): {
  count: number;
  isUnpivot: boolean;
  names: number;
} {
  const keys = (Array.isArray(pivots) ? pivots : []).map(({ entries }: Node) =>
    Array.isArray(entries) ? entries : [],
  );
  const values = Array.isArray(aggregates) ? aggregates : [];
  if (values.length === 0) return { count: 2, isUnpivot: true, names: 2 * NAME_CHARS };
  const columns = keys.reduce((product, { length }) => product * length, values.length);
  if (columns > MAX_PIVOT_COLUMNS) {
    throw tooLarge(
      `This PIVOT makes ${count(columns)} columns, and one can make ${count(MAX_PIVOT_COLUMNS)}.`,
      'Pivot on fewer values, or read the values as rows with GROUP BY.',
    );
  }
  const longest = [...keys, values].map((each) => each.map(textIn).reduce(max, 0));
  const names = columns * longest.reduce((sum, chars) => sum + chars, 0);
  return { count: columns, isUnpivot: false, names };
}

function scopeOf(source: Part, outer?: Scope): Scope {
  const cells = outer ? new Map([...outer.cells, ...source.cells]) : source.cells;
  const other = source.cell.expressions > 0 ? source.cell : (outer?.other ?? cellOf(SCALAR_CHARS));
  return { cells, other, source };
}

/** The scope of a lambda, whose parameters are items of a list. */
function withItems(scope: Scope, parameters: unknown, item: Cell): Scope {
  const cells = new Map(scope.cells);
  const left: unknown[] = [parameters];
  while (left.length > 0) {
    const value = left.pop();
    if (!isNode(value)) continue;
    if (value.class === 'COLUMN_REF') cells.set(nameOf(lastOf(value.column_names)), item);
    else for (const child of Object.values(value)) left.push(child);
  }
  return { ...scope, cells };
}

/** The column a reference names, or the field of a struct column. */
function columnNamed(path: unknown, { cells, other }: Scope): Cell {
  const [first, ...rest] = Array.isArray(path) ? path : [];
  const cell = cells.get(nameOf(first));
  if (rest.length === 0) return cell ?? other;
  const field = cells.get(nameOf(rest.at(-1)));
  if (field && !field.isRow) return field;
  return cell && !cell.isRow ? cell : other;
}

const largestIn = ({ other, source }: Scope): Cell => larger(other, widest(source));

/** The characters that a call such as `left(title, 200)` keeps, when a constant says how many. */
function cutAt(name: string, nodes: readonly Node[]): number {
  const place = CUTS.get(name);
  const chars = place === undefined ? Number.NaN : numberIn(nodes[place]);
  return chars >= 0 ? Math.max(chars, SCALAR_CHARS) : Number.POSITIVE_INFINITY;
}

/** `list[1:5]`, or all of the list when its bounds are not two constants from 0 up. */
function sliced(cell: Cell, [, from, to]: readonly unknown[]): Cell {
  // DuckDB's parser puts an empty list where `list[:5]` has no start.
  const isOpen =
    isNode(from) && from.function_name === 'list_value' && argumentsOf(from).length === 0;
  const [first, last] = [isOpen ? 1 : numberIn(from), numberIn(to)];
  return first >= 0 && last >= 0 ? shortened(cell, Math.max(last - first + 1, 0)) : cell;
}

/** The list that `max(value, 3)` and `arg_max(id, value, 3)` make. */
function severalPicked(name: string, nodes: readonly Node[], cells: readonly Cell[]): Cell | null {
  const place = TOPS.get(name);
  const [item = NO_CELL] = cells;
  if (place === undefined || nodes.length <= place) return null;
  const list = { ...item, isCollected: true, isNested: true, item, width: COLLECTED_CHARS };
  return shortened(list, numberIn(nodes[place]));
}

/** The counted repetitions in the constant of a pattern, multiplied: 6 for `(a{2}){1,3}`. */
function repeatsIn(text: string): number {
  if (!/[{}]/.test(text)) return 1;
  let repeats = 1;
  const rest = text.replace(/\{(\d{1,9})(?:,(\d{0,9}))?\}/g, (_, from: string, to?: string) => {
    repeats *= Math.max(Number(from), Number(to || 0), 1);
    return '';
  });
  // Half of a pair, whose other half another constant can bring.
  return /[{}]/.test(rest) ? Number.POSITIVE_INFINITY : repeats;
}

function tooLarge(message: string, hint: string): McpError {
  return validationError(message, { reason: 'invalid_sql', recovery: { hint } });
}

function longPair(name: string, [first, second]: readonly Cell[]): McpError {
  const longest = [first, second].map((cell) =>
    Number.isFinite(cell?.width) ? count(cell?.width ?? 0) : 'any number of',
  );
  return tooLarge(
    `The operator or function ${name} compares texts of up to ${longest.join(' and ')} characters here, and those two numbers multiplied can be ${count(MAX_PAIR)} at most.`,
    'Cut the texts first, as in left(title, 200). To look for one text inside another, use contains(a, b).',
  );
}

function longPattern(name: string): McpError {
  return tooLarge(
    `The pattern given to ${name} repeats more than ${MAX_REPEATS} times with counts such as {3}, or is put together from parts with a brace.`,
    'Use + or * in place of a large count, and write a counted repetition whole in one text.',
  );
}
