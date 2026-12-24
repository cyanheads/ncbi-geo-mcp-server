/**
 * @fileoverview Groups of samples, from crossed attribute values or from the caller's own lists, with IDs that stay the same across the matrices of a study.
 * @module mcp-server/tools/sample-groups
 */

import { z } from '@cyanheads/mcp-ts-core';
import { tally } from '@/services/files/tally.js';
import { findAttribute } from '@/services/geo/attributes.js';
import { requireAccession } from '@/services/ncbi/accession.js';
import { looseCasedText, looseText } from '@/services/ncbi/plain-text.js';
import type { Sample, SampleSheet } from '@/services/ncbi/types.js';
import { clean } from './inputs.js';

/**
 * Attribute values as a list. Keys are submitter text, and an object schema drops one named `__proto__`.
 */
export const attributeValuesField = z.array(
  z
    .object({
      key: z.string().describe('Attribute key, as where and group_by take it.'),
      value: z.string().describe('Value as the submitter wrote it.'),
    })
    .describe('One attribute.'),
);

export type AttributeValue = z.infer<typeof attributeValuesField>[number];

/** The caller's own group, as the `groups` input gives it. */
export interface ListedGroup {
  name: string;
  samples: string[];
}

export interface SampleGroup {
  /** The values that define it; absent for a group the caller listed. */
  by?: AttributeValue[];
  gsms: ReadonlySet<string>;
  id: string;
  name: string;
}

/** The `groups` input without blank entries, its samples as accessions. Throws `invalid_accession`. */
export function readGroups(groups: readonly ListedGroup[] = []): ListedGroup[] {
  return groups
    .map(({ name, samples }) => ({
      name,
      samples: [...new Set(clean(samples)?.map((gsm) => requireAccession(gsm, 'GSM').id))],
    }))
    .filter(({ name, samples }) => clean(name) !== undefined || samples.length > 0);
}

/** What keeps the caller's groups from being used, as a sentence that names it. */
export function problemInGroups(groups: readonly ListedGroup[]): string | undefined {
  const unnamed = groups.find(({ name }) => clean(name) === undefined);
  if (unnamed) return `The group of ${unnamed.samples.join(', ')} has no name.`;
  const empty = groups.find(({ samples }) => samples.length === 0);
  if (empty) return `The group "${empty.name}" lists no samples.`;
  const all = groups.flatMap(({ samples }) => samples);
  const repeated = new Set(all.filter((gsm, place) => all.indexOf(gsm) !== place));
  return repeated.size > 0 ? `In more than one group: ${[...repeated].join(', ')}.` : undefined;
}

function withIds(groups: Omit<SampleGroup, 'id'>[]): SampleGroup[] {
  return groups.map((group, index) => ({ id: `g${index + 1}`, ...group }));
}

export function listedGroups(groups: readonly ListedGroup[]): SampleGroup[] {
  return withIds(groups.map(({ name, samples }) => ({ name, gsms: new Set(samples) })));
}

const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const NATURAL = new Intl.Collator('en', { numeric: true });

/** Numbers by size when every value is one; otherwise text, with the numbers in it by size: `6 h`, `24 h`. */
function orderOf(values: readonly string[]): (a: string, b: string) => number {
  if (values.every((value) => DECIMAL.test(value.trim()))) return (a, b) => Number(a) - Number(b);
  return NATURAL.compare;
}

/** Values of one attribute that are alike. */
export interface Spellings {
  key: string;
  values: string[];
}

/** The spellings of each value of an attribute, by {@link looseCasedText}, the most common first. */
function spellingsOf(key: string, samples: readonly Sample[]): Map<string, Spellings> {
  const counts = tally(samples.flatMap(({ attributes }) => attributes[key] ?? []));
  const alike = Map.groupBy(counts, ([value]) => looseCasedText(value));
  return new Map(
    [...alike].map(([form, spellings]) => {
      const values = spellings.sort(([, a], [, b]) => b - a).map(([value]) => value);
      return [form, { key, values }];
    }),
  );
}

/** The values of an attribute that a `where` cannot tell apart, since it ignores letter case. */
function casingsOf(key: string, spellings: ReadonlyMap<string, Spellings>): Spellings[] {
  const names = [...spellings.values()].flatMap(({ values }) => values.slice(0, 1));
  const alike = [...Map.groupBy(names, looseText).values()];
  return alike.filter((values) => values.length > 1).map((values) => ({ key, values }));
}

/**
 * One group for each combination of values the samples have, ordered by the values of the first key, then the
 * next. The spellings of a value count as one, named by the most common; `spellings` holds the values with more than
 * one. Values that differ in letter case are groups of their own, in `casings`: they can be a slip, `Kidney` and
 * `kidney`, or two genotypes, `Gg` and `gg`. A sample without one of the attributes is in no group. Throws
 * `unknown_attribute` and `ambiguous_attribute`.
 */
export function groupByAttributes(
  { attributes }: SampleSheet,
  samples: readonly Sample[],
  asked: readonly string[],
): { groups: SampleGroup[]; spellings: Spellings[]; casings: Spellings[] } {
  const keys = [...new Set(asked.map((name) => findAttribute(attributes, name).key))];
  const spellings = keys.map((key) => spellingsOf(key, samples));
  const groups = new Map<string, { gsms: Set<string>; values: string[] }>();
  for (const sample of samples) {
    const values = keys.flatMap((key, place) => {
      const value = sample.attributes[key];
      const known = value === undefined ? undefined : spellings[place]?.get(looseCasedText(value));
      return known?.values.slice(0, 1) ?? [];
    });
    if (values.length < keys.length) continue;
    const combination = JSON.stringify(values);
    const group = groups.get(combination) ?? { gsms: new Set(), values };
    groups.set(combination, group);
    group.gsms.add(sample.gsm);
  }

  const found = [...groups.values()];
  const orders = keys.map((_, place) => orderOf(found.map(({ values }) => values[place] ?? '')));
  const ordered = found.toSorted((a, b) => {
    for (const [place, order] of orders.entries()) {
      const [one = '', other = ''] = [a.values[place], b.values[place]];
      // Values that rank the same can still differ, as `1` and `1.0` do.
      const difference = order(one, other) || (one < other ? -1 : Number(one > other));
      if (difference !== 0) return difference;
    }
    return 0;
  });
  return {
    groups: withIds(
      ordered.map(({ gsms, values }) => ({
        name: values.join(' / '),
        by: keys.map((key, place) => ({ key, value: values[place] ?? '' })),
        gsms,
      })),
    ),
    spellings: spellings.flatMap((byForm) =>
      [...byForm.values()].filter(({ values }) => values.length > 1),
    ),
    casings: spellings.flatMap((byForm, place) => casingsOf(keys[place] ?? '', byForm)),
  };
}
