/**
 * @fileoverview The value a list agrees on.
 * @module services/canvas/common-value
 */

/** The one value every entry has. `undefined` when they differ or there are none. */
export function commonValue<T>(values: Iterable<T>): T | undefined {
  const [value, ...others] = new Set(values);
  return others.length === 0 ? value : undefined;
}
