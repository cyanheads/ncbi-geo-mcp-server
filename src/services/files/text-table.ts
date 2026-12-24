/**
 * @fileoverview Rows of a delimited text file: its encoding, line endings, delimiter, quotes, and the comment lines before its table.
 * @module services/files/text-table
 */

import { parse } from 'csv-parse/sync';
import { MAX_QUOTED_CHARACTERS, MAX_TABLE_COLUMNS } from '@/services/ncbi/limits.js';
import { withTurns } from '@/services/ncbi/read-body.js';
import { isBlank } from './cells.js';
import { fileFailure } from './file-errors.js';
import { LEADING_ROWS, readLeading } from './leading-rows.js';
import type { SourceRow } from './table-shape.js';
import { tally } from './tally.js';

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

/** Lines split into cells at once. */
const BATCH_LINES = 1_000;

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
    for (let at = 0; at < lines.length; at += BATCH_LINES) yield lines.slice(at, at + BATCH_LINES);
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

/**
 * Where the cell that opens with a quote at `from` ends; `undefined` when nothing closes it. A quote closes it only
 * before a space: `"g1"\t5` is one cell of a file that no space parts.
 */
function quotedEnd(text: string, from: number): number | undefined {
  let quote = text.indexOf('"', from + 1);
  while (quote >= 0 && text[quote + 1] === '"') quote = text.indexOf('"', quote + 2);
  const end = quote + 1;
  return quote >= 0 && (end === text.length || text[end] === ' ') ? end : undefined;
}

/** The cells of a line that a run of spaces parts. */
function splitAligned(text: string): string[] {
  const cells: string[] = [];
  let at = 0;
  while (at < text.length && cells.length <= MAX_TABLE_COLUMNS) {
    if (text[at] === ' ') {
      at++;
      continue;
    }
    const space = text.indexOf(' ', at);
    const end =
      (text[at] === '"' ? quotedEnd(text, at) : undefined) ?? (space < 0 ? text.length : space);
    const isQuoted = end - at > 1 && text[at] === '"' && text[end - 1] === '"';
    cells.push(isQuoted ? text.slice(at + 1, end - 1).replaceAll('""', '"') : text.slice(at, end));
    at = end;
  }
  return cells;
}

/** The cells of a line, up to one more than a table can have, which is enough to refuse it by. */
function splitPlain(text: string, delimiter: string | undefined): string[] {
  if (delimiter === undefined) return [text];
  return delimiter === ' ' ? splitAligned(text) : text.split(delimiter, MAX_TABLE_COLUMNS + 1);
}

/** A stretch in quotes, or one character that can part cells. */
const QUOTED_OR_DELIMITER = /"[^"]*"|[\t,; ]/g;

/** Whether one of `delimiters` parts a line into more cells than a table can have, those in quotes left out. */
function isTooWide(text: string, delimiters: readonly string[]): boolean {
  if (text.length <= MAX_TABLE_COLUMNS) return false;
  const counts = new Map(delimiters.map((delimiter) => [delimiter, 0]));
  for (const [part] of text.matchAll(QUOTED_OR_DELIMITER)) {
    const count = counts.get(part);
    if (count === undefined) continue;
    if (count + 1 >= MAX_TABLE_COLUMNS) return true;
    counts.set(part, count + 1);
  }
  return false;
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
 * when a quoted cell can go on in lines still to come. A line that one of `limiting` parts into too many cells for a
 * table never goes to the parser, which would read all of it. Fails with `too_large` on a longer line than the
 * parser is given.
 */
function splitRows(
  lines: readonly string[],
  line: number,
  delimiter: string | undefined,
  isEnd: boolean,
  limiting: readonly string[] = delimiter === undefined ? [] : [delimiter],
): { rows: SourceRow[]; taken: number } {
  const rows: SourceRow[] = [];
  const add = (at: number, cells: string[]) => {
    if (!cells.every(isBlank)) rows.push({ line: line + at, cells });
  };
  let at = 0;
  while (at < lines.length) {
    const text = lines[at] ?? '';
    if (text.length > MAX_QUOTED_CHARACTERS && text.includes('"')) {
      throw fileFailure(
        'too_large',
        `A line with quotes in it has more than ${MAX_QUOTED_CHARACTERS / 1_000_000} million characters, the most this server reads.`,
      );
    }
    if (!text.includes('"') || isTooWide(text, limiting)) {
      add(at++, splitPlain(text, delimiter));
      continue;
    }

    // Lines that each close their own quotes go to the parser together.
    let end = at;
    while (end < lines.length && end - at < QUOTED_BATCH) {
      const next = lines[end] ?? '';
      if (!next.includes('"') || next.length > MAX_QUOTED_CHARACTERS) break;
      if (hasOpenQuote(next) || isTooWide(next, limiting)) break;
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
    const quoted = lines.slice(at, end);
    const isShort = quoted.reduce((sum, each) => sum + each.length, 0) <= MAX_QUOTED_CHARACTERS;
    const canParse = !isOpen && isShort && !quoted.some((each) => isTooWide(each, limiting));
    const records = canParse ? parseQuoted(quoted, delimiter) : undefined;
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

/** Characters of the first lines that are split by each delimiter. The line that passes this is the last. */
const COMPARED_CHARACTERS = 2_000_000;

function linesToCompare(lines: readonly string[]): readonly string[] {
  let characters = 0;
  const last = lines.findIndex((line) => {
    characters += line.length;
    return characters > COMPARED_CHARACTERS;
  });
  return last < 0 ? lines : lines.slice(0, last + 1);
}

/**
 * The delimiter that gives the most lines the same number of cells above one; `undefined` for one column. A line
 * that is alone in having one cell less counts too, since R writes its header so. One cell alone does not count, as
 * it is what a header parted by `;` looks like over decimal commas.
 */
function findDelimiter(lines: readonly string[]): string | undefined {
  const compared = linesToCompare(lines);
  let best: string | undefined;
  let steadiest = 0;
  for (const delimiter of DELIMITERS) {
    const { rows } = splitRows(compared, 1, delimiter, true, DELIMITERS);
    const counts = tally(rows.map(({ cells }) => cells.length));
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
 * the rows are read, and `failed` when the table starts too far down.
 */
export async function openText(
  chunks: () => AsyncIterable<Uint8Array>,
  encoding: TextEncoding,
  headerRow?: number,
): Promise<RowSource> {
  const isFound = headerRow === undefined;
  const isBefore = (text: string, place: number) =>
    isFound ? startsComment(text) || text.trim() === '' : place < headerRow - 1;
  const { head, before: above } = await readLeading(
    lineBatches(chunks(), encoding),
    isBefore,
    (text) => text,
  );
  /** How many lines come before the first row. A file of comments alone has them for its rows. */
  const before = isFound && above === head.length ? 0 : above;
  const commentAt = isFound ? head.slice(0, before).findLastIndex(startsComment) : -1;

  const sample = head.slice(before, before + LEADING_ROWS);
  const delimiter = findDelimiter(sample);
  const { rows: leading } = splitRows(sample, before + 1, delimiter, true);
  const comment =
    commentAt < 0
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
      for await (const lines of withTurns(lineBatches(chunks(), encoding))) {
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
