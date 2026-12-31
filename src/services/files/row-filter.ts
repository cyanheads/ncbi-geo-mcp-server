/**
 * @fileoverview Which rows of a submitter's table a selection keeps, for the rows shown and the rows staged alike, and which microRNAs a row names.
 * @module services/files/row-filter
 */

import {
  accessionQuery,
  type MicroRnaName,
  type MicroRnaQuery,
  mentionsMicroRna,
  readMicroRnaName,
  readMicroRnaRowId,
  readMicroRnaSymbol,
} from '@/services/genes/microrna-names.js';
import { identifierFamily, systematicKey } from '@/services/genes/systematic-ids.js';
import { looseFinder } from '@/services/ncbi/plain-text.js';
import type { TableColumn, TableSelection } from '@/services/ncbi/types.js';
import { type Cell, parseNumber } from './cells.js';

/** What parts several identifiers in one cell. */
const SEPARATOR = /\/{2,3}|[;,|]/;

/** One of the wanted identifiers in a row, and the place of the column that holds it. */
export interface FoundToken {
  position: number;
  token: string;
}

const MICRORNA = 'mirna:';
const OF_GENE_ROW = 'of-gene-row:';

/** What a microRNA is looked for by. It is the same for every way to write one, and no other identifier's. */
export function microRnaToken({ accession, name }: MicroRnaQuery): string {
  return `${MICRORNA}${accession ?? name.key}`;
}

/** A gene's identifier, in lower case, to look for only in rows that name no microRNA. */
export const geneRowToken = (identifier: string) => `${OF_GENE_ROW}${identifier}`;

/** A microRNA that a row names, by one name or accession. */
export interface FoundMicroRna extends FoundToken {
  /** Absent for an accession. */
  name?: MicroRnaName;
  /** As the row has it, with `*` for a strand written `-star`. */
  text: string;
}

/**
 * Finds the microRNAs a row's text cells name, whatever their columns are called: no other identifier is written like
 * their names, and many files have them beside a column of row numbers or probes.
 */
export function microRnaFinder(
  columns: readonly TableColumn[],
): (cells: readonly Cell[]) => FoundMicroRna[] {
  const places = columns.flatMap(({ type }, position) => (type === 'text' ? [position] : []));
  return (cells) =>
    places.flatMap((position) =>
      microRnasIn(String(cells[position] ?? '').trim()).map((query) => ({
        position,
        token: microRnaToken(query),
        text: query.accession ?? query.name.text,
        ...(query.name && { name: query.name }),
      })),
    );
}

/** The names of microRNAs that a row has as symbols of their genes, `let-7` or `lin-4`, which find rows as genes do. */
export function microRnaSymbolFinder(
  columns: readonly TableColumn[],
): (cells: readonly Cell[]) => MicroRnaName[] {
  const places = columns.flatMap(({ type }, position) => (type === 'text' ? [position] : []));
  return (cells) =>
    places.flatMap((position) => readMicroRnaSymbol(String(cells[position] ?? '').trim()) ?? []);
}

/** The names and accessions in a cell, which can have other things beside them. */
function microRnasIn(cell: string): MicroRnaQuery[] {
  if (!mentionsMicroRna(cell)) return [];
  const whole = readMicroRnaRowId(cell);
  const read = whole
    ? [whole]
    : cell.split(SEPARATOR).flatMap((part) => {
        const text = part.trim();
        // `mir-21` alone can be a gene's symbol, which a caller can mean as well.
        const name = readMicroRnaName(text);
        return readMicroRnaRowId(text) ?? (name ? { names: [name], accessions: [] } : []);
      });
  return read.flatMap(({ names, accessions }): MicroRnaQuery[] => [
    ...names.map((name) => ({ name })),
    ...accessions.map(accessionQuery),
  ]);
}

const lower = (cell: Cell | undefined) => String(cell ?? '').toLowerCase();

/**
 * Finds the wanted identifiers a row's identifier cells hold whole, ignoring case and an Ensembl version. `wanted`
 * is in lower case. A token of digits is a Gene ID, compared only with columns of Gene IDs, since row numbers look
 * the same. Tokens of {@link microRnaToken} are looked for in every text cell, and those of {@link geneRowToken} as
 * identifiers.
 */
export function tokenFinder(
  columns: readonly TableColumn[],
  wanted: ReadonlySet<string>,
  families?: Set<string>,
): (cells: readonly Cell[]) => FoundToken[] {
  const identifiers = columns.flatMap(({ role, idType, name }, position) =>
    role === 'identifier'
      ? [
          {
            position,
            holdsGeneIds: idType === 'gene_id',
            holdsSymbols:
              idType === 'symbol' || /^(?:gene(?:[ _]?name)?|(?:gene[ _]?)?symbol)s?$/i.test(name),
          },
        ]
      : [],
  );
  const findGenes = (cells: readonly Cell[], ofGeneRow = false): FoundToken[] =>
    identifiers.flatMap(({ position, holdsGeneIds, holdsSymbols }) =>
      lower(cells[position])
        .split(SEPARATOR)
        .flatMap((part) => {
          const id = part.trim();
          if (!id) return [];
          if (/^\d+$/.test(id)) {
            if (!holdsGeneIds) return [];
            families?.add('gene_id');
            return [id];
          }
          const family = identifierFamily(id);
          if (family) families?.add(family);
          else if (holdsSymbols && parseNumber(id) === undefined) families?.add('symbol');
          const key = family && systematicKey(id);
          return key && key !== id ? [id, key] : [id];
        })
        .map((identifier) => (ofGeneRow ? geneRowToken(identifier) : identifier))
        .filter((token) => wanted.has(token))
        .map((token) => ({ position, token })),
    );
  const needsMicroRnas = [...wanted].some(
    (token) => token.startsWith(MICRORNA) || token.startsWith(OF_GENE_ROW),
  );
  if (!needsMicroRnas) return (cells) => findGenes(cells);
  const findMicroRnas = microRnaFinder(columns);
  return (cells) => {
    const microRnas = findMicroRnas(cells);
    return [
      ...findGenes(cells),
      ...(microRnas.length === 0 ? findGenes(cells, true) : []),
      ...microRnas.filter(({ token }) => wanted.has(token)),
    ];
  };
}

/**
 * Whether a row of a file is selected: `tokens` finds it when any identifier cell holds one of them whole, and
 * `contains` when any cell has the text, both ignoring case, and `contains` accents, curly quotes, and other pasted
 * characters too. With both, a row has to pass both.
 */
export function rowFilter(
  columns: readonly TableColumn[],
  { tokens, contains }: TableSelection,
): (cells: readonly Cell[]) => boolean {
  const find = tokens && tokenFinder(columns, tokens);
  const hasText = contains === undefined ? undefined : looseFinder(contains);
  return (cells) =>
    (!find || find(cells).length > 0) &&
    (!hasText || cells.some((cell) => hasText(String(cell ?? ''))));
}
