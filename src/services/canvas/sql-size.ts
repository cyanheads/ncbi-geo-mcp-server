/**
 * @fileoverview How much text and how many list items a caller's SELECT builds at once, and how many columns it names, held to a limit each before it runs. Works on DuckDB's own parse, and errs upwards.
 * @module services/canvas/sql-size
 */

import { type McpError, validationError } from '@cyanheads/mcp-ts-core/errors';
import {
  CONVERTS,
  COPIED_PICKS,
  CUTS,
  collects,
  GROWTH,
  ITEMS,
  KEEPS,
  LIST_PARTS,
  LISTS,
  MULTIPLIES,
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
  beside,
  builds,
  type Cell,
  cellOf,
  enclosing,
  itemOf,
  keepLarger,
  larger,
  largestOf,
  NO_CELL,
  NOTHING,
  type Part,
  repeated,
  SCALAR_CHARS,
  shortened,
  spread,
  together,
  unnamed,
  wholeRow,
  widest,
  withText,
} from './sql-part.js';
import {
  argumentNames,
  argumentsOf,
  constantText,
  entriesOf,
  isEmpty,
  isNode,
  isPlainStar,
  lastOf,
  limitOf,
  type Node,
  nameOf,
  numberIn,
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

/** A whole column in one value is taken as this long in the query that collects it, unless the table has so few rows that it is shorter. */
const COLLECTED_CHARS = 12_500;

/** A table the canvas has no record of, which DuckDB will not find either. */
const UNKNOWN_TABLE: TableSize = {
  columnCount: 100,
  otherChars: 250,
  rowCount: Number.POSITIVE_INFINITY,
  texts: [],
};

/** Rows DuckDB works on in one step. */
const STEP_ROWS = 2_048;

/** Characters of text and lists that one statement may build in a step: 100,000 for each row of a full one. */
const MAX_BUILT_CHARS = 100_000 * STEP_ROWS;

/** Columns in all SELECT lists together. */
const MAX_COLUMNS = 100_000;

/** Columns of a table function or SUMMARIZE, at most. */
const FUNCTION_COLUMNS = 15;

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
  const size = new SqlSize(tables);
  const { text } = size.of(statements, scopeOf(NOTHING), new Map());
  // Written so that a sum which is no number, such as nothing taken endless times, is over the limit too.
  if (!(size.built + text <= MAX_BUILT_CHARS)) {
    throw tooLarge(
      `This SQL builds texts or lists of more than ${count(MAX_BUILT_CHARS)} characters at once: DuckDB works on ${count(STEP_ROWS)} rows at a time.`,
      'Work on rows with GROUP BY and window functions, use string_agg or list last, and cut long texts first, as in left(description, 200).',
    );
  }
  if (size.columns > MAX_COLUMNS) {
    throw tooLarge(
      `Written out in full, this SQL has more than ${count(MAX_COLUMNS)} columns.`,
      'Name the columns you need in place of *.',
    );
  }
}

class SqlSize {
  /** Characters of text and lists that the queries read so far build in one step each. */
  built = 0;
  /** Columns in the SELECT lists read so far. */
  columns = 0;
  private readonly tables: ReadonlyMap<string, TableSize>;

  constructor(tables: ReadonlyMap<string, TableSize>) {
    this.tables = tables;
  }

  /** Any part of the parse tree. */
  of(value: unknown, scope: Scope, named: Named): Part {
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
        const rowCount = sides.reduce((product, side) => product * Math.max(side.rowCount, 1), 1);
        const rows = { ...repeated(beside(sides)), rowCount };
        const { text } = this.of(Object.values(condition), scopeOf(rows, scope), named);
        return withText(rows, text * stepOf(rows));
      }
      case 'PIVOT': {
        const { source, ...rest } = node;
        const rows = this.of(source, scope, named);
        const values = this.of(Object.values(rest), scopeOf(rows, scope), named);
        const isUnpivot = isEmpty(node.aggregates);
        const pivoted = {
          ...rows,
          cell: larger(rows.cell, values.cell),
          rowCount: rows.rowCount * (isUnpivot ? Math.max(rows.columnCount, 1) : 1),
        };
        return aliased(withText(pivoted, values.text * stepOf(rows)), node);
      }
      case 'TABLE_FUNCTION': {
        const { cell, text } = this.of(node.function, scope, named);
        const rowCount = Number.POSITIVE_INFINITY;
        return aliased({ ...NOTHING, cell, columnCount: FUNCTION_COLUMNS, rowCount, text }, node);
      }
      case 'EXPRESSION_LIST': {
        const lists = Array.isArray(node.values) ? node.values.filter(Array.isArray) : [];
        const each = lists.flat().map((value) => this.of(value, scope, named));
        const columnCount = lists[0]?.length ?? 0;
        const { text } = together(each);
        const cell = largestOf(each);
        return aliased({ ...NOTHING, cell, columnCount, rowCount: lists.length, text }, node);
      }
      case 'SHOW_REF': {
        // SUMMARIZE and DESCRIBE, whose rows are the columns of what they read.
        const { cell, columnCount: rowCount, text } = this.of(node.query, scope, named);
        return aliased({ ...NOTHING, cell, columnCount: FUNCTION_COLUMNS, rowCount, text }, node);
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
      this.built += this.of(Object.values(order), scopeOf(rows, outer), named).text * stepOf(rows);
      return unnamed(rows);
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

    const copiesOf = ({ isPerColumn }: Part) => (isPerColumn ? Math.max(source.columnCount, 1) : 1);
    const columnCount = items.reduce((sum, item) => sum + copiesOf(item), 0);
    const fromRow = [...items, others].reduce((sum, part) => sum + part.text * copiesOf(part), 0);
    this.columns += columnCount;
    this.built += source.text + fromRow * stepOf(source);

    // Without GROUP BY, an aggregate leaves one row.
    const isOneRow =
      isEmpty(query.group_expressions) &&
      query.aggregate_handling !== 'FORCE_AGGREGATES' &&
      select_list.some(
        (item: Node) => item.class === 'FUNCTION' && collects(nameOf(item.function_name)),
      );
    const unnested = items.reduce((most, item) => Math.max(most, item.unnested), 0);
    const rowCount = (isOneRow ? 1 : source.rowCount) * Math.max(unnested, 1);
    const rows: Part = {
      ...NOTHING,
      cell: rest,
      cells,
      columnCount,
      rowCount: Math.min(rowCount, limitOf(query)),
    };
    return unnested > 0 ? repeated(rows) : rows;
  }

  /** The recursive side reads its own rows, as many as it makes. */
  private ofRecursion(query: Node, outer: Scope, before: Named): Part {
    const rowCount = Number.POSITIVE_INFINITY;
    const first = unnamed(this.of(query.left, outer, before));
    const start = { ...first, cell: larger(first.cell, cellOf(SCALAR_CHARS)), rowCount };
    const next = this.of(query.right, outer, new Map(before).set(nameOf(query.cte_name), start));
    return { ...unnamed(beside([first, next])), rowCount };
  }

  private ofExpression(node: Node, scope: Scope, named: Named): Part {
    switch (node.class) {
      case 'COLUMN_REF':
        return { ...NOTHING, cell: columnNamed(node.column_names, scope) };
      case 'POSITIONAL_REFERENCE':
        return { ...NOTHING, cell: largestIn(scope) };
      case 'CONSTANT':
        return { ...NOTHING, cell: cellOf(constantText(node)?.length ?? 0) };
      case 'STAR': {
        const inside = this.of(Object.values(node), scope, named);
        return { ...enclosing(inside, largestIn(scope)), isPerColumn: true };
      }
      case 'SUBQUERY': {
        // It gives one value to each row of the query around it.
        const inside = this.of(Object.values(node), scope, named);
        const isValue = node.subquery_type === 'SCALAR';
        return {
          ...NOTHING,
          cell: isValue ? widest(repeated(inside)) : cellOf(SCALAR_CHARS),
          text: inside.text,
        };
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
    return builds(inside, { ...inside.cell, isNested, width });
  }

  private ofCall(node: Node, scope: Scope, named: Named): Part {
    const { arguments: _given, ...others } = node;
    const name = nameOf(node.function_name);
    const nodes = argumentsOf(node);
    if (nodes[1]?.class === 'LAMBDA') return this.ofItems(name, nodes, scope, named);
    const parts = nodes.map((each) => this.of(each, scope, named));
    const rest = this.of(Object.values(others), scope, named);
    const inside = together([...parts, rest]);
    const cells = parts.map(({ cell }) => cell);
    const [first = NO_CELL] = cells;
    const all = together(parts).cell;
    const isNested = !TEXTS.has(name);
    const made: Cell = { ...all, isNested, item: null };

    if (collects(name)) {
      const chars = scope.source.rowCount * (all.width + SCALAR_CHARS) + all.whole;
      const isShort = chars <= COLLECTED_CHARS;
      const width = isShort ? chars : COLLECTED_CHARS + all.width;
      const cell = { ...made, item: isNested ? all : null, whole: isShort ? 0 : chars, width };
      // A window has such a value on each row.
      return enclosing(inside, node.class === 'WINDOW' ? spread(cell) : cell);
    }
    if (name === '+' && all.isNested) return builds(inside, made);
    if (SCALARS.has(name)) return enclosing(inside, cellOf(SCALAR_CHARS));
    if (ITEMS.has(name)) {
      const item = enclosing(inside, itemOf(first));
      const unnested = Math.max(1, spread(first).width / SCALAR_CHARS);
      return UNNESTS.has(name) ? { ...item, unnested } : item;
    }
    if (PICKS.has(name)) {
      const value = severalPicked(name, nodes, cells) ?? cells.reduce(larger, NO_CELL);
      // An aggregate keeps a copy of each list it picks on its way.
      const isCopied = COPIED_PICKS.has(name) && value.isNested;
      return (isCopied ? builds : enclosing)(inside, value);
    }
    if (LIST_PARTS.has(name)) {
      const names = argumentNames(node);
      const width = cells.reduce((sum, cell) => sum + Math.max(cell.width, SCALAR_CHARS), names);
      const item = LISTS.has(name) ? largestOf(parts) : null;
      // A list of constants is made once, not for each row.
      const isConstant = nodes.every(({ class: kind }) => kind === 'CONSTANT');
      return (isConstant ? enclosing : builds)(inside, { ...made, item, width });
    }
    if (name === 'repeat') {
      const by = Math.max(numberIn(nodes[1]), 0);
      return builds(inside, { ...made, whole: first.whole * by, width: first.width * by });
    }
    if (MULTIPLIES.has(name)) {
      const by = cells.slice(1).reduce((product, { width }) => product * Math.max(width, 1), 1);
      const width = first.width * (isNested ? Math.max(by, NESTING) : by);
      return builds(inside, { ...made, whole: made.whole * by, width });
    }
    const grown = all.width * (GROWTH.get(name) ?? 1) + argumentNames(node);
    const cut = cutAt(name, nodes);
    // A part of a text that was split can be all of it.
    const item = KEEPS.has(name) ? largestOf(parts).item : SPLITS.has(name) ? first : null;
    return builds(inside, {
      ...made,
      item,
      whole: made.whole > cut ? 0 : made.whole,
      width: Math.min(grown, cut),
    });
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
      return { body, text: body.text * count, width: count * each };
    });
    const bodies = [first, ...second].filter((each) => each !== undefined);
    const largest = bodies.reduce((a, b) => (b.text + b.width > a.text + a.width ? b : a));
    const isKept = !CONVERTS.has(name);
    const growth = isKept ? 1 : largest.width / Math.max(width, 1);
    const value = {
      ...given.cell,
      isNested: true,
      item: isKept ? given.cell.item : largest.body.cell,
      whole: given.cell.whole * growth,
      width: isKept ? width : largest.width,
    };
    return builds(withText(together([given, largest.body, rest]), largest.text), value);
  }
}

const count = (value: number) => value.toLocaleString('en-US');

/** The rows of `source` that DuckDB works on in one step. */
const stepOf = ({ rowCount }: Part): number => Math.min(rowCount, STEP_ROWS);

/** New column names say nothing about what is behind them. The alias of the rows can stand for a whole row. */
function aliased(rows: Part, { alias, column_name_alias, table_name }: Node): Part {
  const { cell, cells: known, ...other } = isEmpty(column_name_alias) ? rows : unnamed(rows);
  const cells = new Map(known);
  const name = nameOf(alias) || nameOf(table_name);
  if (name && !cells.has(name)) cells.set(name, wholeRow({ ...other, cell, cells }));
  return { ...other, cell, cells };
}

function scopeOf(source: Part, outer?: Scope): Scope {
  const cells = outer ? new Map([...outer.cells, ...source.cells]) : source.cells;
  const other = source.cell.width > 0 ? source.cell : (outer?.other ?? cellOf(SCALAR_CHARS));
  return { cells, other, source };
}

/** The scope of a lambda, whose parameters are items of a list. All else is there again for each item. */
function withItems(scope: Scope, parameters: unknown, item: Cell): Scope {
  const cells = new Map(Array.from(scope.cells, ([name, cell]) => [name, spread(cell)]));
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
  const chars = COLLECTED_CHARS;
  return shortened(
    { ...item, isNested: true, item, whole: chars, width: chars },
    numberIn(nodes[place]),
  );
}

function tooLarge(message: string, hint: string): McpError {
  return validationError(message, { reason: 'invalid_sql', recovery: { hint } });
}
