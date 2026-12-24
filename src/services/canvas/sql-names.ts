/**
 * @fileoverview Names of staged tables and their columns: valid on the canvas, usable unquoted in DuckDB, and the same every time a stage is repeated.
 * @module services/canvas/sql-names
 */

import { createHash } from 'node:crypto';
import { freeNames } from '@/services/files/free-name.js';
import type { AttributeKey, MatrixRef } from '@/services/ncbi/types.js';

/**
 * Words DuckDB 2.0 does not take as an unquoted column or table name in a query (its reserved words and most of
 * its type and function words), plus `recursive`, which only the canvas refuses.
 */
const RESERVED_WORDS: ReadonlySet<string> = new Set(
  `all analyse analyze and anti any array as asc asof asymmetric at authorization binary both by case cast check
  collate collation column concurrently constraint create cross default deferrable desc describe distinct do else
  end except false fetch for foreign freeze from full glob group having ilike in initially inner intersect into is
  isnull join lambda lateral leading left like limit natural not notnull null offset on only or order outer overlaps
  pivot pivot_longer pivot_wider placing positional primary qualify recursive references returning right select semi
  show similar some summarize symmetric table tablesample then to trailing true union unique unpack unpivot using
  variadic verbose when where window with`.split(/\s+/),
);

/** Lower case, with each run of other characters as one `_` and none at the ends. Empty when nothing is left. */
function clean(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

/** `name` cut to `length`, without the `_` a cut can leave at the end. */
function cut(name: string, length: number): string {
  return name.slice(0, length).replace(/_$/, '');
}

/** Hands out names, adding `_2`, `_3` to one that is taken. The canvas compares names without case. */
function uniqueNames(taken: Iterable<string>): (name: string) => string {
  const used = new Set(Array.from(taken, (name) => name.toLowerCase()));
  const freeName = freeNames((name) => used.has(name));
  return (name) => {
    const unique = freeName(name);
    used.add(unique);
    return unique;
  };
}

/** Columns every samples table has, in order; the `_ch2` set only when the sheet is two-channel. */
export function fixedSampleColumns(twoChannel: boolean): string[] {
  const channel = (n: 1 | 2) => [
    `source_ch${n}`,
    `organism_ch${n}`,
    `label_ch${n}`,
    `molecule_ch${n}`,
  ];
  return [
    'gsm',
    'title',
    'platform',
    'studies',
    ...channel(1),
    ...(twoChannel ? channel(2) : []),
    'description',
  ];
}

/**
 * The samples-table column of each attribute, in the order given: `ch1_months_before_relapse_censor_2`,
 * `curated_disease_state`. Pass a sheet's whole list, since a repeated name depends on the ones before it. An
 * attribute of kind `field` maps to the fixed column that already holds it, such as `source_ch1`.
 */
export function attributeColumns(
  attributes: readonly Pick<AttributeKey, 'kind' | 'name' | 'channel'>[],
): string[] {
  const unique = uniqueNames([]);
  return attributes.map(({ kind, name, channel = 1 }) => {
    if (kind === 'field') return name === 'platform' ? name : `${name}_ch${channel}`;
    const prefix = kind === 'curated' ? 'curated' : `ch${channel}`;
    return unique(`${prefix}_${cut(clean(name), 50) || 'attribute'}`);
  });
}

/**
 * The column of each header of a submitter's table, in the order given. `taken` holds columns placed before
 * them, such as `file` and `gsm` in a stacked table.
 */
export function fileColumns(headers: readonly string[], taken: Iterable<string> = []): string[] {
  const unique = uniqueNames(taken);
  return headers.map((header) => {
    const name = cut(clean(header), 55) || 'unnamed';
    return unique(/^\d/.test(name) || RESERVED_WORDS.has(name) ? `c_${name}` : name);
  });
}

/** What a load was narrowed to: `undefined` entries are left out, and neither order nor repeats in a list matter. */
export type Selection = Readonly<Record<string, string | number | Iterable<string> | undefined>>;

/** The whole hash of a selection, for telling two selections apart; `undefined` when nothing is selected. */
export function selectionDigest(selection: Selection): string | undefined {
  const entries = Object.entries(selection)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, typeof value === 'object' ? [...new Set(value)].sort() : value])
    .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1));
  if (entries.length === 0) return;
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

/** Six characters naming a selection, for the end of a table name; `undefined` when nothing is selected. */
export function selectionHash(selection: Selection): string | undefined {
  return selectionDigest(selection)?.slice(0, 6);
}

function named(...parts: (string | undefined)[]): string {
  return parts.filter((part) => part !== undefined).join('_');
}

/** `gse164073_samples`; with a hash, `gse164073_samples_1a2b3c`, or `samples_1a2b3c` for a GSM list without a study. */
export function samplesTable(study: string | undefined, hash?: string): string {
  return named(study?.toLowerCase(), 'samples', hash);
}

/** `gse164073_totals`; with a hash when it holds some of the study's samples. */
export function totalsTable(study: string, hash?: string): string {
  return named(study.toLowerCase(), 'totals', hash);
}

/** The wide table of a matrix and the long view over it: `gse164073_tpm_wide` and `gse164073_tpm`, or `gse31210_gpl570`. */
export function matrixTables(
  ref: Pick<MatrixRef, 'study' | 'platform' | 'valueType'>,
  hash?: string,
): { view: string; wide: string } {
  const kind = ref.valueType === 'submitter' ? (ref.platform ?? 'matrix') : ref.valueType;
  const view = named(ref.study.toLowerCase(), kind.toLowerCase(), hash);
  return { view, wide: named(view, 'wide') };
}

/** The names {@link samplesTable}, {@link totalsTable}, and {@link matrixTables} give whole loads. */
const STUDY_TABLE = /^gse\d+_(?:samples|totals|(?:tpm|fpkm|raw_count|matrix|gpl\d+)(?:_wide)?)$/;

/**
 * The table of one submitter file or of several stacked ones, and the table that describes its columns:
 * `gse249301_countmatrix` and `gse249301_countmatrix_columns`. A hash of the selection, and of the file names
 * where the base does not carry them whole, keeps every load that differs under a name of its own. A file such
 * as `GSE1_TPM.txt.gz`, whose name is that of one of the study's own tables, always gets the hash, so each name
 * means the same thing whichever is staged first.
 */
export function fileTables(
  fileNames: readonly string[],
  study: string | undefined,
  selection: Selection,
): { table: string; columns: string } {
  const [first = ''] = fileNames;
  const stacked = fileNames.length > 1;
  const whole = stacked
    ? named(study?.toLowerCase(), 'files')
    : clean(first.replace(/\.(?:gz|bz2)$/i, '').replace(/\.[a-z0-9]+$/i, ''));
  const base = cut(whole, 48);
  const files = stacked || base !== whole || STUDY_TABLE.test(base) ? fileNames : undefined;
  const table = named(base, selectionHash({ ...selection, files }));
  return { table, columns: named(table, 'columns') };
}
