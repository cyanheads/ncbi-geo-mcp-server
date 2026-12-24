/**
 * @fileoverview How many rows of a query to read, so that a result cut by the SQL's own LIMIT is told from a complete one.
 * @module mcp-server/tools/dataframe-page
 */

/**
 * One token of DuckDB's SQL: a space or comment (`gap`), a text, a quoted name, a word, a number, or a sign. A text or
 * comment that is never closed goes on to the end.
 */
const TOKEN =
  /(?<gap>\s+|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|[eE]'[^'\\]*(?:(?:''|\\[\s\S])[^'\\]*)*(?:'|$)|'[^']*(?:''[^']*)*(?:'|$)|"[^"]*(?:""[^"]*)*(?:"|$)|(\$\w*\$)[\s\S]*?(?:\2|$)|[\p{L}_][\p{L}\p{N}_$]*|\d[\w.]*|[\s\S]/gu;

/** Statements whose last LIMIT is that of the result. In `SUMMARIZE SELECT … LIMIT 5` it is not. */
const QUERY = /^(?:select|with|from)$/i;

/** A row count as DuckDB writes one: `1000` or `1_000`. */
const ROW_COUNT = /^\d[\d_]{0,14}$/;

interface Token {
  end: number;
  start: number;
  text: string;
}

export interface QueryPage {
  /** Whether a LIMIT in the SQL sets `rowLimit`, and not the caller's `limit`. */
  hasOwnLimit: boolean;
  /** The OFFSET at which the rows after this page start. */
  nextOffset: number;
  rowLimit: number;
  sql: string;
}

function readTokens(sql: string): Token[] {
  const tokens: Token[] = [];
  for (const { 0: text, index, groups } of sql.matchAll(TOKEN)) {
    if (groups?.gap === undefined) tokens.push({ text, start: index, end: index + text.length });
  }
  return tokens;
}

/** The tokens without the parentheses that hold them all, as in `(SELECT … LIMIT 5)`. */
function withoutOuterParentheses(tokens: readonly Token[]): Token[] {
  const closedBy = new Map<number, number>();
  const open: number[] = [];
  for (const [index, { text }] of tokens.entries()) {
    if (text === '(') open.push(index);
    const opened = text === ')' ? open.pop() : undefined;
    if (opened !== undefined) closedBy.set(opened, index);
  }
  let start = 0;
  let end = tokens.length;
  while (closedBy.get(start) === end - 1) {
    start++;
    end--;
  }
  return tokens.slice(start, end);
}

/** The statement without the LIMIT and OFFSET that end it, in either order, and their values. */
function splitPage(sql: string): { body: string; limit?: number; offset?: number } {
  let tokens = readTokens(sql);
  if (tokens.at(-1)?.text === ';') tokens.pop();
  tokens = withoutOuterParentheses(tokens);
  const first = tokens.find(({ text }) => text !== '(');
  if (!first || !QUERY.test(first.text)) return { body: sql };

  const values: { limit?: number; offset?: number } = {};
  for (;;) {
    const clause = tokens.at(-2)?.text.toLowerCase();
    const count = tokens.at(-1)?.text ?? '';
    const isPage = (clause === 'limit' || clause === 'offset') && ROW_COUNT.test(count);
    // DuckDB refuses the same clause twice.
    if (!isPage || values[clause] !== undefined) break;
    values[clause] = Number(count.replaceAll('_', ''));
    tokens = tokens.slice(0, -2);
  }
  return { body: sql.slice(tokens[0]?.start, tokens.at(-1)?.end), ...values };
}

/**
 * Plans the read of at most `limit` rows of `sql`. The canvas says whether rows are left beyond `rowLimit`, but
 * cannot look past a LIMIT in the statement: one that is no larger than `limit` becomes the row limit, and the
 * statement asks for one row more.
 */
export function planPage(sql: string, limit: number): QueryPage {
  const { body, limit: ownLimit, offset = 0 } = splitPage(sql);
  if (!ownLimit || ownLimit > limit) {
    return { sql, rowLimit: limit, nextOffset: offset + limit, hasOwnLimit: false };
  }
  return {
    sql: `${body} LIMIT ${ownLimit + 1} OFFSET ${offset}`,
    rowLimit: ownLimit,
    nextOffset: offset + ownLimit,
    hasOwnLimit: true,
  };
}
