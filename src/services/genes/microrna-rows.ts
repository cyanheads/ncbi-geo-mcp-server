/**
 * @fileoverview Which microRNAs the rows of a platform's table measure, and the rows a microRNA has.
 * @module services/genes/microrna-rows
 */

import type { FeatureAnnotation, PlatformAnnotation } from '@/services/ncbi/types.js';
import {
  isMatureId,
  type MicroRnaCell,
  type MicroRnaName,
  type MicroRnaQuery,
  type MicroRnaRowId,
  matureOfStemLoop,
  mayNameMicroRna,
  nearMicroRnas,
  readMicroRnaCell,
  readMicroRnaName,
  readMicroRnaRowId,
  textsOf,
} from './microrna-names.js';

/** What a row's annotation says of microRNAs. */
export type RowMicroRnas = Pick<FeatureAnnotation, 'microRNAs' | 'mirbaseIds'>;

interface TableRow {
  /** By the place of their column. */
  cells: Map<number, MicroRnaCell>;
  id: MicroRnaRowId | undefined;
}

/**
 * Collects the microRNAs a platform's table names, whatever its columns are called: a cell counts when it holds names
 * or accessions of microRNAs and nothing else.
 */
export class MicroRnaColumns {
  readonly #rows = new Map<number, TableRow>();
  /** Tables repeat a row's names in several columns. */
  readonly #read = new Map<string, MicroRnaCell | undefined>();

  /** `row` is the place of the row in the table, and the first of `cells` its ID. */
  add(row: number, cells: readonly string[]): void {
    const id = readMicroRnaRowId(cells[0] ?? '');
    const named = new Map<number, MicroRnaCell>();
    for (let column = 1; column < cells.length; column++) {
      const text = cells[column] ?? '';
      // Tables of genes have a million cells, and nearly all end here.
      if (!mayNameMicroRna(text)) continue;
      if (!this.#read.has(text)) this.#read.set(text, readMicroRnaCell(text));
      const cell = this.#read.get(text);
      if (cell) named.set(column, cell);
    }
    if (id || named.size > 0) this.#rows.set(row, { id, cells: named });
  }

  /** What each row measures, by its place. */
  read(): Map<number, RowMicroRnas> {
    const ranked = this.#columnsByNames();
    const named = new Map<number, MicroRnaCell>();
    for (const [row, table] of this.#rows) named.set(row, namesOf(table, ranked));

    const isStemLoop = stemLoopsAmong(named.values());
    const found = new Map<number, RowMicroRnas>();
    for (const [row, { names, accessions }] of named) {
      const own = names.filter((name) => !isStemLoop(name, accessions));
      // A row whose names are left out, or that has none, is known by its accession.
      const matureIds = accessions.filter(isMatureId);
      const ids = matureIds.length > 0 ? matureIds : accessions;
      const shown = own.length > 0 ? own.map(({ text }) => text) : ids;
      if (shown.length === 0) continue;
      found.set(row, {
        microRNAs: [...new Set(shown)].map(copyOf),
        ...(accessions.length > 0 && { mirbaseIds: accessions.map(copyOf) }),
      });
    }
    return found;
  }

  /**
   * Places of the columns, those that name mature microRNAs in the most rows first, where a row counts once for each
   * column that has one of the names. On some arrays one column has the names that the probes were designed for, which
   * can be other microRNAs' by now, while several agree on what they measure.
   */
  #columnsByNames(): number[] {
    const counts = new Map<number, number>();
    for (const { cells } of this.#rows.values()) {
      const mature = Array.from(cells, ([column, { names }]): [number, Set<string>] => [
        column,
        new Set(names.flatMap(({ form, key }) => (form === 'stem_loop' ? [] : [key]))),
      ]);
      for (const [column, names] of mature) {
        const agreeing = mature.filter(([, others]) => !names.isDisjointFrom(others)).length;
        counts.set(column, (counts.get(column) ?? 0) + agreeing);
      }
    }
    return [...counts].sort(([a, one], [b, other]) => other - one || a - b).map(([place]) => place);
  }
}

/** A slice of a line would keep the whole line in memory. */
const copyOf = (text: string) => Buffer.from(text).toString();

/**
 * One row's names and accessions. The columns' names of mature microRNAs come first, then the row ID's, then those of
 * stem-loops. An ID that names the probe set decides alone.
 */
function namesOf({ id, cells }: TableRow, columns: readonly number[]): MicroRnaCell {
  const all = [...cells.values(), ...(id ? [id] : [])];
  const accessions = [...new Set(all.flatMap((cell) => cell.accessions))];
  if (id?.isProbeSet) return { names: id.names, accessions };

  const isMature = ({ form }: MicroRnaName) => form !== 'stem_loop';
  const inOrder = columns.map((column) => cells.get(column)?.names ?? []);
  const mature = byFirstOfSpecies(inOrder.map((names) => names.filter(isMature)));
  if (mature.length > 0) return { names: mature, accessions };
  const ofId = id?.names ?? [];
  if (ofId.some(isMature)) return { names: ofId.filter(isMature), accessions };
  return { names: byFirstOfSpecies([...inOrder, ofId]), accessions };
}

/** For each species the names of the first cell that has it. Arrays for several species give each a column. */
function byFirstOfSpecies(cells: readonly MicroRnaName[][]): MicroRnaName[] {
  const known = new Set<string>();
  return cells.flatMap((names) => {
    const added = names.filter(({ species }) => !known.has(species));
    for (const { species } of added) known.add(species);
    return added;
  });
}

/**
 * Tells names of stem-loops that read as those of mature microRNAs: `hsa-let-7b`, which no letter case tells apart.
 * It is the stem-loop's where the table also has `hsa-let-7b-5p`, since no release has both for the mature one, and
 * where another row has it with a mature microRNA's accession and this one with a stem-loop's.
 */
function stemLoopsAmong(
  rows: Iterable<MicroRnaCell>,
): (name: MicroRnaName, accessions: readonly string[]) => boolean {
  const geneOf = ({ species, number, letter }: MicroRnaName) => [species, number, letter].join('|');
  const withStrand = new Set<string>();
  const withMatureId = new Set<string>();
  for (const { names, accessions } of rows) {
    for (const name of names) {
      if (/[53]p$/.test(name.arm)) withStrand.add(geneOf(name));
      else if (accessions.some(isMatureId)) withMatureId.add(name.key);
    }
  }
  return (name, accessions) => {
    if (name.arm || name.number.startsWith('mir ') || accessions.some(isMatureId)) return false;
    return withStrand.has(geneOf(name)) || (accessions.length > 0 && withMatureId.has(name.key));
  };
}

/** The microRNAs of one table, for looking them up. */
interface MicroRnaIndex {
  byAccession: Map<string, IndexedRow[]>;
  byKey: Map<string, IndexedRow[]>;
  names: Map<string, MicroRnaName>;
  /** Rows that measure a mature microRNA, and those among them with its name, and with its accession. */
  rows: { all: number; named: number; withMatureId: number };
}

interface IndexedRow {
  featureId: string;
  names: MicroRnaName[];
}

const indexes = new WeakMap<PlatformAnnotation, MicroRnaIndex>();

function indexOf(annotation: PlatformAnnotation): MicroRnaIndex {
  const known = indexes.get(annotation);
  if (known) return known;
  const index: MicroRnaIndex = {
    byAccession: new Map(),
    byKey: new Map(),
    names: new Map(),
    rows: { all: 0, named: 0, withMatureId: 0 },
  };
  const add = (map: Map<string, IndexedRow[]>, key: string, row: IndexedRow) => {
    const rows = map.get(key);
    if (rows) rows.push(row);
    else map.set(key, [row]);
  };
  for (const { featureId, microRNAs = [], mirbaseIds = [] } of annotation.byFeature.values()) {
    const names = microRNAs.flatMap((text) => readMicroRnaName(text) ?? []);
    if (microRNAs.length === 0) continue;
    const isNamed = names.some(({ form }) => form !== 'stem_loop');
    const hasMatureId = mirbaseIds.some(isMatureId);
    if (isNamed || hasMatureId) index.rows.all++;
    if (isNamed) index.rows.named++;
    if (hasMatureId) index.rows.withMatureId++;
    const row = { featureId, names };
    for (const key of new Set(names.map((name) => name.key))) add(index.byKey, key, row);
    for (const name of names) if (!index.names.has(name.key)) index.names.set(name.key, name);
    for (const accession of mirbaseIds) add(index.byAccession, accession, row);
  }
  indexes.set(annotation, index);
  return index;
}

/**
 * Whether a microRNA without a row can be said to have none: most rows for microRNAs say what is asked for, a name or
 * a mature one's accession. Many tables have names alone, and a few almost only accessions. For the accession of a
 * stem-loop any row with one will do, since most arrays have few of those.
 */
export function tellsMicroRnas(
  annotation: PlatformAnnotation,
  { accession, isStemLoop }: MicroRnaQuery,
): boolean {
  const { byAccession, rows } = indexOf(annotation);
  if (isStemLoop) return byAccession.keys().some((id) => !isMatureId(id));
  return (accession ? rows.withMatureId : rows.named) * 2 > rows.all;
}

/** What a table has for one microRNA. */
export interface MicroRnaRows {
  featureIds: string[];
  /** For the name of a stem-loop that has rows, the table's names of its mature microRNAs. */
  matureNames?: string[];
  /** Names in the table that can mean the same microRNA. Empty when it has rows. */
  nearNames: string[];
}

/**
 * The rows a microRNA has by its whole name or its accession, in table order. The accession of a stem-loop has the
 * rows that measure the stem-loop itself; the mature microRNAs of other rows with it are near names.
 */
export function findMicroRna(
  annotation: PlatformAnnotation,
  { accession, name, isStemLoop }: MicroRnaQuery,
): MicroRnaRows {
  const index = indexOf(annotation);
  if (name) {
    const featureIds = (index.byKey.get(name.key) ?? []).map(({ featureId }) => featureId);
    if (featureIds.length > 0) {
      const matureNames = matureOfStemLoop(name, index.names.values());
      return { featureIds, nearNames: [], ...(matureNames.length > 0 && { matureNames }) };
    }
    return { featureIds, nearNames: textsOf(nearMicroRnas(name, index.names.values())) };
  }
  const rows = index.byAccession.get(accession) ?? [];
  const isMature = ({ names }: IndexedRow) => names.some(({ form }) => form !== 'stem_loop');
  const own = isStemLoop ? rows.filter((row) => !isMature(row)) : rows;
  const featureIds = own.map(({ featureId }) => featureId);
  if (featureIds.length > 0) return { featureIds, nearNames: [] };
  return { featureIds, nearNames: textsOf(rows.flatMap(({ names }) => names)) };
}
