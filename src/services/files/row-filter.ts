/**
 * @fileoverview Which rows of a submitter's table a selection keeps, for the rows shown and the rows staged alike.
 * @module services/files/row-filter
 */

import { looseText } from '@/services/ncbi/plain-text.js';
import type { TableColumn, TableSelection } from '@/services/ncbi/types.js';
import type { Cell } from './cells.js';

/** What parts several identifiers in one cell. */
const SEPARATOR = /\/{2,3}|[;,|]/;

/** An Ensembl ID with its version, in lower case. */
const ENSEMBL_VERSION = /^(ens[a-z]*\d+)\.\d+$/;

/** One of the wanted identifiers in a row, and the place of the column that holds it. */
export interface FoundToken {
  position: number;
  token: string;
}

const lower = (cell: Cell | undefined) => String(cell ?? '').toLowerCase();

/**
 * Finds the wanted identifiers a row's identifier cells hold whole, ignoring case and an Ensembl version. `wanted`
 * is in lower case. A token of digits is a Gene ID, compared only with columns of Gene IDs, since row numbers look
 * the same.
 */
export function tokenFinder(
  columns: readonly TableColumn[],
  wanted: ReadonlySet<string>,
): (cells: readonly Cell[]) => FoundToken[] {
  const identifiers = columns.flatMap(({ role, idType }, position) =>
    role === 'identifier' ? [{ position, holdsGeneIds: idType === 'gene_id' }] : [],
  );
  return (cells) =>
    identifiers.flatMap(({ position, holdsGeneIds }) =>
      lower(cells[position])
        .split(SEPARATOR)
        .map((part) => part.trim().replace(ENSEMBL_VERSION, '$1'))
        .filter((token) => wanted.has(token) && (holdsGeneIds || !/^\d+$/.test(token)))
        .map((token) => ({ position, token })),
    );
}

/**
 * Whether a row of a file is selected: `tokens` finds it when any identifier cell holds one of them whole, and
 * `contains` when any cell has the text, both ignoring case, and `contains` curly quotes and other pasted characters
 * too. With both, a row has to pass both.
 */
export function rowFilter(
  columns: readonly TableColumn[],
  { tokens, contains }: TableSelection,
): (cells: readonly Cell[]) => boolean {
  const find = tokens && tokenFinder(columns, tokens);
  const text = contains === undefined ? undefined : looseText(contains);
  return (cells) =>
    (!find || find(cells).length > 0) &&
    (text === undefined || cells.some((cell) => looseText(String(cell ?? '')).includes(text)));
}
