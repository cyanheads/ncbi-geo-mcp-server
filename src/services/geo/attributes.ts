/**
 * @fileoverview Sample attributes: naming each characteristic cell, giving every attribute a key across a sheet, and finding, matching, and counting by key. Pure functions.
 * @module services/geo/attributes
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { attributeColumns } from '@/services/canvas/sql-names.js';
import { tally } from '@/services/files/tally.js';
import {
  casedText,
  caselessText,
  looseFinder,
  looseText,
  normalized,
} from '@/services/ncbi/plain-text.js';
import type {
  AttributeKey,
  AttributeSummary,
  Channel,
  Sample,
  SampleSheet,
  Where,
} from '@/services/ncbi/types.js';
import { numericSpan } from './numeric-span.js';
import { CHANNELS, type SampleRecord } from './soft-parser.js';

/** One attribute of one sample. The value is empty when the submitter gave a name alone. */
export interface NamedValue {
  name: string;
  value: string;
}

/**
 * A characteristic cell as a name and a value, split at its first colon that a space or the end follows. A cell
 * without one, or with nothing before it, is a value named `unnamed`: `genotype:wt`.
 */
export function readCharacteristic(cell: string): NamedValue {
  const parts = /^(.*?):(?:\s(.*))?$/s.exec(cell);
  if (!parts) return { name: 'unnamed', value: cell };
  const [, name = '', value = ''] = parts;
  return { name: name.trim() || 'unnamed', value };
}

/** Text as names are compared: letter case, spacing, and the Unicode form of accents set aside. */
export function fold(text: string): string {
  return normalized(text, 'NFC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Text copied out of Markdown, where a backslash before a sign is not part of the text. */
function unescaped(text: string): string {
  return text.replace(/\\(?=[!-/:-@[-`{-~])/g, '');
}

/** The forms a key is looked up by, the closest to what was typed first, so that a key stands before one like it. */
const KEY_FORMS: readonly ((text: string) => string)[] = [
  fold,
  caselessText,
  looseText,
  (text) => caselessText(unescaped(text)),
  (text) => looseText(unescaped(text)),
];

/** One attribute while a sheet is read: a name in one place, and the nth time a sample repeats it. */
interface Entry {
  channel?: 1 | 2;
  kind: AttributeKey['kind'];
  occurrence: number;
  /** How often each spelling of the name occurs, shared by the name's occurrences. */
  spellings: Map<string, number>;
  values: Map<SampleRecord, string>;
}

/** The names of one kind in one channel, in the order they first appear. A repeat follows the occurrence before it. */
function collect(
  place: Pick<Entry, 'kind' | 'channel'>,
  records: readonly SampleRecord[],
  cellsOf: (record: SampleRecord) => readonly NamedValue[],
): Entry[] {
  const names = new Map<string, Map<number, Entry>>();
  for (const record of records) {
    const seen = new Map<string, number>();
    for (const { name, value } of cellsOf(record)) {
      const form = fold(name);
      // A blank cell keeps its place, so the cells after it line up with those of the other samples.
      const occurrence = (seen.get(form) ?? 0) + 1;
      seen.set(form, occurrence);
      if (value.trim() === '') continue;

      const repeats = names.get(form) ?? new Map<number, Entry>();
      names.set(form, repeats);
      const [known] = repeats.values();
      const spellings = known?.spellings ?? new Map<string, number>();
      spellings.set(name, (spellings.get(name) ?? 0) + 1);
      const entry = repeats.get(occurrence) ?? {
        ...place,
        occurrence,
        spellings,
        values: new Map(),
      };
      repeats.set(occurrence, entry);
      entry.values.set(record, value);
    }
  }
  // Counted from 1 again, for a name whose first cell is blank in every sample.
  return [...names.values()].flatMap((repeats) =>
    [...repeats.values()]
      .sort((a, b) => a.occurrence - b.occurrence)
      .map((entry, index) => ({ ...entry, occurrence: index + 1 })),
  );
}

const CHANNEL_FIELDS = [
  'source',
  'organism',
  'label',
  'molecule',
] as const satisfies (keyof Channel)[];

/** The record's own fields that can serve as attributes: only those that separate samples. */
function fieldEntries(records: readonly SampleRecord[]): Entry[] {
  const entry = (
    name: string,
    place: Pick<Entry, 'channel'>,
    read: (record: SampleRecord) => string | undefined,
  ): Entry[] => {
    const values = new Map<SampleRecord, string>();
    for (const record of records) {
      const value = read(record);
      if (value !== undefined) values.set(record, value);
    }
    if (!varies(new Set(values.values()).size, values.size, records.length)) return [];
    const spellings = new Map([[name, values.size]]);
    return [{ kind: 'field', ...place, occurrence: 1, spellings, values }];
  };
  return [
    ...CHANNELS.flatMap((channel) =>
      CHANNEL_FIELDS.flatMap((field) =>
        entry(field, { channel }, ({ channels }) => channels[channel - 1]?.[field]),
      ),
    ),
    ...entry('platform', {}, ({ platform }) => platform),
  ];
}

/** An attribute separates samples when they have different values, or when only some of them have it. */
function varies(distinct: number, samplesWith: number, samples: number): boolean {
  return distinct > 1 || (samplesWith > 0 && samplesWith < samples);
}

/** The most common spelling, the earliest of equals. */
function mainSpelling(spellings: ReadonlyMap<string, number>): string {
  const [main] = [...spellings].reduce((most, next) => (next[1] > most[1] ? next : most));
  return main;
}

/** The keys an entry can have, the best first. */
function* keyChoices(
  { kind, channel, occurrence }: Entry,
  name: string,
  twoChannel: boolean,
): Generator<string> {
  const prefix = twoChannel && channel ? `ch${channel}:` : '';
  const base = kind === 'curated' ? `curated:${name}` : `${prefix}${name}`;
  if (occurrence === 1) yield base;
  if (kind === 'field') yield `${prefix}field:${name}`;
  for (let number = Math.max(occurrence, 2); ; number++) yield `${base} [${number}]`;
}

/** Gives each entry a key of its own. Lookups fold keys, so no two may be the same once folded. */
function withKeys(entries: readonly Entry[], twoChannel: boolean) {
  const holders = new Map<string, Entry>();
  const named = entries.map((entry) => ({ entry, name: mainSpelling(entry.spellings) }));
  const pick = ({ entry, name }: (typeof named)[number]): string => {
    const isFree = (key: string) => (holders.get(fold(key)) ?? entry) === entry;
    // The choices never end, so one is always found.
    const key = keyChoices(entry, name, twoChannel).find(isFree) as string;
    holders.set(fold(key), entry);
    return key;
  };
  // First occurrences go first, so that a name the submitter ended in `[2]` keeps it.
  for (const item of named) if (item.entry.occurrence === 1) pick(item);
  return named.map((item) => ({ ...item, key: pick(item) }));
}

/**
 * Names the attributes of a whole sheet and gives each sample its values. Every sample's `attributes` has a value
 * under the key of each listed attribute it has, those of kind `field` and `curated` included. `curated` is by GSM.
 */
export function keyAttributes(
  records: readonly SampleRecord[],
  curated: ReadonlyMap<string, readonly NamedValue[]>,
): Pick<SampleSheet, 'attributes' | 'samples' | 'twoChannel'> {
  const twoChannel = records.some(({ channels }) => channels.length > 1);
  const keyed = withKeys(
    [
      ...CHANNELS.flatMap((channel) =>
        collect({ kind: 'characteristic', channel }, records, ({ characteristics }) =>
          characteristics
            .filter((cell) => cell.channel === channel)
            .map(({ text }) => readCharacteristic(text)),
        ),
      ),
      ...fieldEntries(records),
      ...collect({ kind: 'curated' }, records, ({ gsm }) => curated.get(gsm) ?? []),
    ],
    twoChannel,
  );

  const attributes = keyed.map(({ key, name, entry }): Omit<AttributeKey, 'column'> => {
    const { kind, channel, occurrence } = entry;
    const spellings = [...entry.spellings.keys()].filter((spelling) => spelling !== name);
    return {
      key,
      name,
      kind,
      ...(twoChannel && channel && { channel }),
      occurrence,
      ...(spellings.length > 0 && { spellings }),
    };
  });
  const columns = attributeColumns(attributes);

  const samples = records.map((record): Sample => {
    const { characteristics: _, ...rest } = record;
    // Keys are submitter text: `__proto__` and `constructor` have to be ordinary ones.
    const values: Record<string, string> = Object.create(null);
    for (const { key, entry } of keyed) {
      const value = entry.values.get(record);
      if (value !== undefined) values[key] = value;
    }
    return { ...rest, attributes: values };
  });

  return {
    twoChannel,
    samples,
    // `attributeColumns` returns one column for each attribute it is given.
    attributes: attributes.map((key, index) => ({ ...key, column: columns[index] as string })),
  };
}

/**
 * The attribute a caller means by `asked`: a key as listed, or in a two-channel sheet a key without its channel
 * when one channel alone has it. Case, spacing, accents, typographic quotes and dashes, and Markdown's backslashes
 * matter only between keys that differ in nothing else. Throws `unknown_attribute` or `ambiguous_attribute`, with the
 * keys to choose from in the message.
 */
export function findAttribute<T extends AttributeKey>(attributes: readonly T[], asked: string): T {
  for (const form of KEY_FORMS) {
    const wanted = form(asked);
    const listed = attributes.filter(({ key }) => form(key) === wanted);
    const matches =
      listed.length > 0
        ? listed
        : attributes.filter(
            ({ key, channel }) => channel && form(key.slice('ch1:'.length)) === wanted,
          );
    const [match, ...others] = matches;
    if (match && others.length === 0) return match;
    if (match) {
      const choices = matches.map(({ key }) => `"${key}"`).join(' and ');
      throw validationError(`"${asked}" can mean ${choices}.`, { reason: 'ambiguous_attribute' });
    }
  }
  const keys = attributes.map(({ key }) => `"${key}"`).join(', ');
  throw validationError(
    keys
      ? `These samples have no attribute "${asked}". Their attributes are ${keys}.`
      : `These samples have no attribute "${asked}", and no others.`,
    { reason: 'unknown_attribute' },
  );
}

/**
 * The attributes a caller names, in that order and each once, or all of them without a list. Throws as
 * {@link findAttribute} does.
 */
export function chooseAttributes<T extends AttributeKey>(
  attributes: readonly T[],
  asked: readonly string[] | undefined,
): T[] {
  return asked
    ? [...new Set(asked.map((name) => findAttribute(attributes, name)))]
    : [...attributes];
}

/** The samples of a sheet that pass every filter given, in sheet order. Throws as {@link findAttribute} does. */
export function selectSamples(
  { attributes, samples }: SampleSheet,
  selection: { where?: Where[]; contains?: string; samples?: string[] },
): Sample[] {
  const filters = (selection.where ?? []).map(({ attribute, values }) => {
    const { key } = findAttribute(attributes, attribute);
    // Decide against the whole sheet. Filtering out gg by another key must never select Gg in its place.
    const present = new Set<string>();
    for (const sample of samples) {
      const value = sample.attributes[key];
      if (value !== undefined) present.add(casedText(value));
    }
    const forms = values.flatMap((value) => [value, unescaped(value)]).map(casedText);
    const wanted = new Set(forms.map(looseText));
    const exact = new Set(forms.filter((form) => present.has(form)));
    const byCase = new Set(Array.from(exact, caselessText));
    for (const form of forms) {
      if (!exact.has(form)) byCase.delete(caselessText(form));
    }
    return (sample: Sample) => {
      const value = sample.attributes[key];
      if (value === undefined || !wanted.has(looseText(value))) return false;
      // An accent difference still matches. Only spellings otherwise identical compete on case.
      return !byCase.has(caselessText(value)) || exact.has(casedText(value));
    };
  });
  if (selection.contains !== undefined) {
    const hasText = looseFinder(selection.contains);
    filters.push(({ title, channels, description }) =>
      [title, ...channels.map(({ source }) => source ?? ''), ...description].some(hasText),
    );
  }
  if (selection.samples) {
    const wanted = new Set(selection.samples.map((gsm) => gsm.trim().toUpperCase()));
    filters.push(({ gsm }) => wanted.has(gsm));
  }
  return samples.filter((sample) => filters.every((passes) => passes(sample)));
}

/**
 * How each attribute of the sheet is spread over `samples`, with at most `valueLimit` values each, the most common
 * first, and the span of its numbers over all of `samples`. Values that differ only in case or spacing are counted
 * apart, as the submitter wrote them.
 */
export function summarizeAttributes(
  { attributes }: SampleSheet,
  samples: readonly Sample[],
  valueLimit: number,
): AttributeSummary[] {
  return attributes.map((attribute) => {
    const present = samples.flatMap((sample) => sample.attributes[attribute.key] ?? []);
    const counts = tally(present);
    const values = [...counts]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, valueLimit);
    const numeric = numericSpan(counts);
    return {
      ...attribute,
      samplesWith: present.length,
      varies: varies(counts.size, present.length, samples.length),
      distinct: counts.size,
      ...(numeric && { numeric }),
      values,
      valuesOmitted: counts.size - values.length,
    };
  });
}
