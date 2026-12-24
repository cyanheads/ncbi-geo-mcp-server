/**
 * @fileoverview The columns of a submitter's table, or of several stacked ones, as a caller sees and selects them.
 * @module mcp-server/tools/file-columns
 */

import { joinExamples, joinNoted } from '@/services/files/column-profile.js';
import { type SharedColumn, sharedColumns } from '@/services/files/stack.js';
import { placeOfName } from '@/services/ncbi/plain-text.js';
import type { OpenTable, TableColumn } from '@/services/ncbi/types.js';

/** A column, over every row of every file it is in. */
export interface FileColumn extends SharedColumn {
  /** Of an identifier column, from every file. Absent when it has none. */
  examples?: string[];
  /** The kind of identifier in an identifier column. Absent where the files disagree. */
  idType?: TableColumn['idType'];
  missing: number;
  textCells?: TableColumn['textCells'];
}

/** The first `max` column names, quoted for a message, and how many more there are. */
export function quotedNames(columns: readonly { name: string }[], max: number): string {
  const names = columns.slice(0, max).map(({ name }) => `"${name}"`);
  const more = columns.length - names.length;
  return `${names.join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
}

/** The columns of tables that stack, by place. */
export function fileColumns(tables: readonly OpenTable[]): FileColumn[] {
  return sharedColumns(tables).map((column) => {
    const own = tables.flatMap(({ columns }) => columns[column.position] ?? []);
    const textCells = joinNoted(own.flatMap((each) => each.textCells ?? []));
    const [idType, ...others] = new Set(own.map((each) => each.idType));
    const examples = joinExamples(own.map((each) => each.examples ?? []));
    return {
      ...column,
      missing: own.reduce((sum, { missing }) => sum + missing, 0),
      ...(idType && others.length === 0 && { idType }),
      ...(column.role === 'identifier' && examples.length > 0 && { examples }),
      ...(textCells && { textCells }),
    };
  });
}

/** Columns this server puts before those of stacked files. */
export const STACK_COLUMNS: readonly string[] = ['file', 'gsm'];

/** The columns named in `asked`, in that order, and the names no column has. */
export function selectColumns(
  columns: readonly FileColumn[],
  asked: readonly string[],
  isStacked: boolean,
): { selected: FileColumn[]; unknown: string[] } {
  const names = columns.map(({ name }) => name);
  const selected = new Set<FileColumn>();
  const unknown: string[] = [];
  for (const name of asked) {
    const place = placeOfName(names, name);
    const column = place === undefined ? undefined : columns[place];
    if (column) selected.add(column);
    else if (!(isStacked && STACK_COLUMNS.includes(name))) unknown.push(name);
  }
  return { selected: [...selected], unknown };
}

/** The sums of one file of a stack, by the names the stack gives its columns. */
export function sumsOf(
  { columns }: OpenTable,
  shown: readonly FileColumn[],
): { column: string; sum: number }[] {
  return shown.flatMap(({ name, position }) => {
    const sum = columns[position]?.sum;
    return sum === undefined ? [] : [{ column: name, sum }];
  });
}

/** What one file of a stack calls the columns whose name differs from file to file. */
export function ownHeadersOf(
  { columns }: OpenTable,
  shown: readonly FileColumn[],
): { column: string; header: string }[] {
  return shown.flatMap(({ name, position, header }) => {
    const own = columns[position]?.name;
    return header !== undefined || own === undefined ? [] : [{ column: name, header: own }];
  });
}
