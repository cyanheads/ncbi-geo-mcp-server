/**
 * @fileoverview The span of a sample attribute whose values are numbers, alone or each with the same unit. Pure functions.
 * @module services/geo/numeric-span
 */

import { isInfinite, readNumber } from '@/services/files/cells.js';
import { mostCommon } from '@/services/files/tally.js';
import { caselessText } from '@/services/ncbi/plain-text.js';
import type { NumericSpan } from '@/services/ncbi/types.js';

/**
 * Words submitters write for no value, beside the tokens {@link readNumber} knows. `ND` and `none` are not among
 * them: the first can mean that nothing was detected, the second zero.
 */
const NO_VALUE =
  /^(?:\?|#n\/a!?|missing|no data|unknown|not (?:applicable|available|collected|determined|known|provided|recorded|reported))$/;

/** `65 years`, `5 µg/ml`, `37 °C`: an amount, and a unit without parentheses. */
const AMOUNT_WITH_UNIT = /^(\S+)\s+([\p{L}µ°%][^\s()]*)$/u;

/** `000` and `0769` are codes, which a number would not give back as written. */
const ZERO_PADDED = /^[+-]?0\d/;

interface Measure {
  number: number;
  /** As written. Empty for a number alone. */
  unit: string;
}

/** The number a value gives, `null` when it says that there is none, and `undefined` when it is something else. */
function readMeasure(value: string): Measure | null | undefined {
  if (NO_VALUE.test(caselessText(value))) return null;
  const text = value.trim();
  const [, amount = text, unit = ''] = AMOUNT_WITH_UNIT.exec(text) ?? [];
  if (ZERO_PADDED.test(amount) || isInfinite(amount)) return;
  const number = readNumber(amount);
  if (typeof number === 'number') return { number, unit };
  return unit === '' ? number : undefined;
}

/** A unit as units are compared: letter case, a plural `s`, and `u` for `µ` set aside. */
function unitForm(unit: string): string {
  return caselessText(unit)
    .replace(/^u(?=(?:ci|g|l|m|mol|s)(?:\/|$))/, 'μ')
    .replace(/(?<=\p{L}{2})s$/u, '');
}

/**
 * What the values of an attribute span, by how many samples have each. `undefined` when one is neither a number
 * nor a word for no value, when some numbers have another unit or none, and when there is no number.
 */
export function numericSpan(counts: ReadonlyMap<string, number>): NumericSpan | undefined {
  let min = Infinity;
  let max = -Infinity;
  let missing = 0;
  const units: string[] = [];
  for (const [value, count] of counts) {
    const measure = readMeasure(value);
    if (measure === undefined) return;
    if (measure === null) {
      missing += count;
      continue;
    }
    min = Math.min(min, measure.number);
    max = Math.max(max, measure.number);
    for (let sample = 0; sample < count; sample++) units.push(measure.unit);
  }
  if (new Set([...new Set(units)].map(unitForm)).size !== 1) return;
  const { value: unit } = mostCommon(units);
  return { min, max, ...(unit && { unit }), missing };
}
