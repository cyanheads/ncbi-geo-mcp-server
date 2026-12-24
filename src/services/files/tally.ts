/**
 * @fileoverview How often each value occurs.
 * @module services/files/tally
 */

/** The count of each value, in the order the values first appear. */
export function tally<T>(values: Iterable<T>): Map<T, number> {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

/** The most frequent value and how often it occurs. Of equally frequent ones, the first. */
export function mostCommon<T>(values: Iterable<T>): { value: T | undefined; count: number } {
  let best: { value: T | undefined; count: number } = { value: undefined, count: 0 };
  for (const [value, count] of tally(values)) if (count > best.count) best = { value, count };
  return best;
}
