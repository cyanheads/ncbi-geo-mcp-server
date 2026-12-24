/**
 * @fileoverview Rows of a delimited text file: its encoding, line endings, delimiter, quotes, and the comment lines before its table.
 * @module services/files/text-table
 */

import { parse } from 'csv-parse/sync';
import { isBlank } from './cells.js';
import { LEADING_ROWS, type SourceRow } from './table-shape.js';

export type TextEncoding = 'utf-8' | 'windows-1252' | 'utf-16le' | 'utf-16be';

/** A file's rows before anything is known about its header. */
export interface RowSource {
  /** The last comment line before the table, split like a row. */
  comment?: SourceRow;
  /** Absent for a workbook, and for text in one column. */
  delimiter?: string;
  /** The first rows after the comment lines, or from the header row the caller named. */
  leading: SourceRow[];
  /** Every row from the first of {@link RowSource.leading}, in batches. Each call starts over. */
  rows(): AsyncGenerator<SourceRow[]>;
  /** The filled lines before `line` as text, without those of `header`. */
  textBefore(line: number, header: SourceRow | undefined): string[];
}

/** The encoding the first bytes of a text file give it; `undefined` when they are not text. */
export function textEncoding(head: Uint8Array): TextEncoding | undefined {
  if (head[0] === 0xff && head[1] === 0xfe) return 'utf-16le';
  if (head[0] === 0xfe && head[1] === 0xff) return 'utf-16be';
  return head.includes(0) ? undefined : 'utf-8';
}

/** A comment line: `# Program:featureCounts`, `!Series_title`, with or without a quote before it. */
export function startsComment(text: string): boolean {
  return /^\s*"?[#!]/.test(text);
}

/**
 * Lines without their endings, in batches. A file without a line feed ends its lines with a carriage return, as
 * old Mac programs write them. Throws a `TypeError` where the text is not valid UTF-8.
 */
async function* lineBatches(
  chunks: AsyncIterable<Uint8Array>,
  encoding: TextEncoding,
): AsyncGenerator<string[]> {
  const decoder = new TextDecoder(encoding, { fatal: encoding === 'utf-8' });
  let ending: '\n' | '\r' | undefined;
  let rest = '';
  /** Whether `rest` ends in a carriage return that a line feed can still follow, before `ending` is known. */
  let endsOpen = false;
  const split = (chunk: string) => {
    let text = chunk;
    if (ending === undefined) {
      if (chunk.includes('\n')) ending = '\n';
      else if ((endsOpen && chunk !== '') || chunk.slice(0, -1).includes('\r')) ending = '\r';
      if (ending === undefined) {
        rest += chunk;
        if (chunk !== '') endsOpen = chunk.endsWith('\r');
        return [];
      }
      text = rest + chunk;
      rest = '';
    }
    const lines = text.split(ending);
    lines[0] = rest + (lines[0] ?? '');
    rest = lines.pop() ?? '';
    return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  };
  for await (const chunk of chunks) {
    const lines = split(decoder.decode(chunk, { stream: true }));
    if (lines.length > 0) yield lines;
  }
  const lines = split(decoder.decode());
  yield rest === '' ? lines : [...lines, rest.endsWith('\r') ? rest.slice(0, -1) : rest];
}

/** Lines one quoted cell can span. A quote still open after them is a character of its cell, not a quote. */
const MAX_QUOTED_LINES = 100;

/** Quoted lines given to the parser at once. */
const QUOTED_BATCH = 500;

/** Stands in for the delimiter of a file with one column, where no character parts cells. */
const NO_DELIMITER = String.fromCodePoint(0);

/** A quote closes a cell only before a space: `"g1"\t5` is one cell of a file that no space parts. */
const SPACE_ALIGNED_CELL = /"(?:[^"]|"")*"(?= |$)|[^ ]+/g;

function splitPlain(text: string, delimiter: string | undefined): string[] {
  if (delimiter === undefined) return [text];
  if (delimiter !== ' ') return text.split(delimiter);
  // Cells aligned with spaces are parted by a run of them.
  return (text.match(SPACE_ALIGNED_CELL) ?? []).map((cell) =>
    /^".*"$/.test(cell) ? cell.slice(1, -1).replaceAll('""', '"') : cell,
  );
}

/** The records in lines that hold quotes; `undefined` when a quoted cell is still open at the end. */
function parseQuoted(lines: readonly string[], delimiter: string | undefined) {
  if (delimiter === ' ') return lines.map((line) => splitPlain(line, delimiter));
  try {
    return parse(lines.join('\n'), {
      delimiter: delimiter ?? NO_DELIMITER,
      record_delimiter: '\n',
      relax_column_count: true,
      relax_quotes: true,
      skip_empty_lines: true,
    });
  } catch {
    return;
  }
}

function hasOpenQuote(text: string): boolean {
  let isOpen = false;
  for (let at = text.indexOf('"'); at >= 0; at = text.indexOf('"', at + 1)) isOpen = !isOpen;
  return isOpen;
}

/** Whether a cell holds lines of the table itself, which two stray quotes far apart make of what is between them. */
function holdsRows(cell: string, delimiter: string | undefined, width: number): boolean {
  if (delimiter === undefined || !cell.includes('\n')) return false;
  if (delimiter === '\t') return cell.includes(delimiter);
  return cell.split('\n').some((line) => splitPlain(line, delimiter).length >= width);
}

/**
 * Splits whole lines into rows, the first of them at `line`. `taken` is how many lines that used: fewer than given
 * when a quoted cell can go on in lines still to come.
 */
function splitRows(
  lines: readonly string[],
  line: number,
  delimiter: string | undefined,
  isEnd: boolean,
): { rows: SourceRow[]; taken: number } {
  const rows: SourceRow[] = [];
  const add = (at: number, cells: string[]) => {
    if (!cells.every(isBlank)) rows.push({ line: line + at, cells });
  };
  let at = 0;
  while (at < lines.length) {
    const text = lines[at] ?? '';
    if (!text.includes('"')) {
      add(at++, splitPlain(text, delimiter));
      continue;
    }

    // Lines that each close their own quotes go to the parser together.
    let end = at;
    while (end < lines.length && end - at < QUOTED_BATCH) {
      const next = lines[end] ?? '';
      if (!next.includes('"') || hasOpenQuote(next)) break;
      end++;
    }
    if (end > at) {
      const records = parseQuoted(lines.slice(at, end), delimiter);
      const isWhole = records?.length === end - at;
      for (; at < end; at++) {
        const own = isWhole ? records[at - end + records.length] : undefined;
        const alone = own ?? parseQuoted([lines[at] ?? ''], delimiter)?.[0];
        add(at, alone ?? splitPlain(lines[at] ?? '', delimiter));
      }
      continue;
    }

    let isOpen = true;
    for (end = at + 1; isOpen && end < lines.length && end - at < MAX_QUOTED_LINES; end++) {
      if (hasOpenQuote(lines[end] ?? '')) isOpen = false;
    }
    if (isOpen && !isEnd && end - at < MAX_QUOTED_LINES) break;
    const records = isOpen ? undefined : parseQuoted(lines.slice(at, end), delimiter);
    if (
      records?.every((cells) => !cells.some((cell) => holdsRows(cell, delimiter, cells.length)))
    ) {
      let start = at;
      for (const cells of records) {
        add(start, cells);
        start += cells.join('').split('\n').length;
      }
      at = end;
    } else {
      add(at++, parseQuoted([text], delimiter)?.[0] ?? splitPlain(text, delimiter));
    }
  }
  return { rows, taken: at };
}

/** In the order that settles ties. */
const DELIMITERS = ['\t', ',', ';', ' '];

/**
 * The delimiter that gives the most lines the same number of cells above one; `undefined` for one column. A line
 * that is alone in having one cell less counts too, since R writes its header so. One cell alone does not count, as
 * it is what a header parted by `;` looks like over decimal commas.
 */
function findDelimiter(lines: readonly string[]): string | undefined {
  let best: string | undefined;
  let steadiest = 0;
  for (const delimiter of DELIMITERS) {
    const { rows } = splitRows(lines, 1, delimiter, true);
    const counts = new Map<number, number>();
    for (const { cells } of rows) counts.set(cells.length, (counts.get(cells.length) ?? 0) + 1);
    let steady = 0;
    for (const [width, count] of counts) {
      const hasShortHeader = width > 2 && counts.get(width - 1) === 1;
      if (width > 1) steady = Math.max(steady, count + (hasShortHeader ? 1 : 0));
    }
    const steadiness = steady / Math.max(1, rows.length);
    if (steadiness > steadiest) {
      best = delimiter;
      steadiest = steadiness;
    }
  }
  return best;
}

/**
 * Reads a text file up to its first rows. `chunks` gives its bytes again on each call. A `headerRow` keeps every
 * line from that one on, comments included. Throws a `TypeError` where the text is not valid UTF-8, here or while
 * the rows are read.
 */
export async function openText(
  chunks: () => AsyncIterable<Uint8Array>,
  encoding: TextEncoding,
  headerRow?: number,
): Promise<RowSource> {
  let head: string[] = [];
  /** How many lines come before the first row. */
  let before = headerRow === undefined ? 0 : Math.max(0, headerRow - 1);
  let commentAt: number | undefined;
  let hasRows = false;
  for await (const lines of lineBatches(chunks(), encoding)) {
    head = head.concat(lines);
    if (headerRow === undefined) {
      while (before < head.length) {
        const text = head[before] ?? '';
        if (startsComment(text)) commentAt = before;
        else if (text.trim() !== '') break;
        before++;
      }
    }
    hasRows = before < head.length;
    if (head.length >= before + LEADING_ROWS) break;
  }
  if (!hasRows && headerRow === undefined) {
    before = 0;
    commentAt = undefined;
  }

  const sample = head.slice(before, before + LEADING_ROWS);
  const delimiter = findDelimiter(sample);
  const { rows: leading } = splitRows(sample, before + 1, delimiter, true);
  const comment =
    commentAt === undefined
      ? undefined
      : splitRows([head[commentAt] ?? ''], commentAt + 1, delimiter, true).rows[0];

  return {
    ...(delimiter !== undefined && { delimiter }),
    ...(comment && { comment }),
    leading,

    async *rows() {
      let skipped = 0;
      let line = before + 1;
      let pending: string[] = [];
      for await (const lines of lineBatches(chunks(), encoding)) {
        const own = lines.slice(Math.max(0, before - skipped));
        skipped += lines.length - own.length;
        pending = pending.length > 0 ? pending.concat(own) : own;
        const { rows, taken } = splitRows(pending, line, delimiter, false);
        if (rows.length > 0) yield rows;
        pending = pending.slice(taken);
        line += taken;
      }
      yield splitRows(pending, line, delimiter, true).rows;
    },

    textBefore(line, header) {
      const headerEnd = header && header.line + header.cells.join('').split('\n').length;
      return head.slice(0, line - 1).filter((text, index) => {
        const isHeader = header && index + 1 >= header.line && index + 1 < (headerEnd ?? 0);
        return !isHeader && text.trim() !== '';
      });
    },
  };
}
