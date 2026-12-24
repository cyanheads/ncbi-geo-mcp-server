/**
 * @fileoverview Several files as one table: which of them stack, and the columns they share.
 * @module services/files/stack
 */

import { looseText } from '@/services/ncbi/plain-text.js';
import type { OpenTable, TableColumn } from '@/services/ncbi/types.js';
import { mostCommon } from './tally.js';

/** A column of one file, or of several stacked ones. */
export interface SharedColumn {
  /** The submitter's header. Absent where it differs from file to file. */
  header?: string;
  /**
   * What a selection calls the column: its header, or `value`, `value_1`, `value_2` where that differs. A name
   * that a shared header has is passed over.
   */
  name: string;
  /** Its place in every file's rows. */
  position: number;
  /** The files' common role, or the column's type where they disagree. */
  role: TableColumn['role'];
  /** Over every row of the file. Absent for stacked files. */
  sum?: number;
  /** `number` only when it is one in every file. */
  type: TableColumn['type'];
}

/** The columns of files that have as many columns as each other, matched by place. */
export function sharedColumns(tables: readonly OpenTable[]): SharedColumn[] {
  const [first, ...others] = tables;
  if (!first) return [];
  const inOthers = (position: number) => others.map(({ columns }) => columns[position]);
  const differs = first.columns.map(({ name }, position) =>
    inOthers(position).some((other) => other?.name !== name),
  );
  const several = differs.filter(Boolean).length > 1;
  const shared = new Set(
    first.columns.flatMap(({ name }, position) => (differs[position] ? [] : looseText(name))),
  );
  let count = 0;
  const nextName = () => {
    let name = several ? `value_${++count}` : 'value';
    while (shared.has(name)) name = `value_${++count}`;
    return name;
  };
  return first.columns.map(({ name: header, role, sum, type: firstType }, position) => {
    const others = inOthers(position);
    const type = others.every((other) => other?.type === firstType) ? firstType : 'text';
    return {
      name: differs[position] ? nextName() : header,
      position,
      role: others.every((other) => other?.role === role) ? role : type,
      type,
      ...(!differs[position] && { header }),
      ...(others.length === 0 && sum !== undefined && { sum }),
    };
  });
}

/**
 * The files that make one table, and those whose columns differ. Files stack when they have as many columns as
 * each other and, at each place, either one name or a name per file, as when each is headed by its own sample. A
 * name that at least half the files have is the column's: a file with another one there holds something else.
 */
export function stackTables<T extends OpenTable>(
  tables: readonly T[],
): { stacked: T[]; differ: T[] } {
  const { value: width = 0 } = mostCommon(tables.map(({ columns }) => columns.length));
  let stacked = tables.filter(({ columns }) => columns.length === width);
  for (let position = 0; position < width; position++) {
    const nameOf = ({ columns }: T) => columns[position]?.name;
    const { value, count } = mostCommon(stacked.map(nameOf));
    if (count > 1 && count * 2 >= stacked.length) {
      stacked = stacked.filter((table) => nameOf(table) === value);
    }
  }
  return { stacked, differ: tables.filter((table) => !stacked.includes(table)) };
}
