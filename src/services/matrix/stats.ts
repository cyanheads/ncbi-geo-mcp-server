/**
 * @fileoverview Descriptive statistics of a gene's values, as published.
 * @module services/matrix/stats
 */

import type { Stats } from '@/services/ncbi/types.js';

/**
 * Statistics of the measured values; `null` counts as missing. `sd` is the sample standard deviation (n − 1), absent
 * for a single value. Every figure but the two counts is absent when nothing was measured.
 */
export function describeValues(values: Iterable<number | null>): Stats {
  const measured: number[] = [];
  let missing = 0;
  for (const value of values) {
    if (value === null) missing++;
    else measured.push(value);
  }

  const sorted = Float64Array.from(measured).sort();
  const n = sorted.length;
  const min = sorted[0];
  const max = sorted[n - 1];
  if (min === undefined || max === undefined) return { n, missing };

  // Two passes: squaring distances from the mean keeps the digits that subtracting large sums of squares loses.
  // The second pass also sums the distances, which corrects the rounding of the first mean.
  const roughMean = sorted.reduce((sum, value) => sum + value, 0) / n;
  let distance = 0;
  let squared = 0;
  for (const value of sorted) {
    const fromMean = value - roughMean;
    distance += fromMean;
    squared += fromMean * fromMean;
  }
  const squaredFromMean = Math.max(0, squared - (distance * distance) / n);

  // One value for an odd count, two for an even one.
  const middle = sorted.subarray((n - 1) >> 1, (n >> 1) + 1);

  return {
    n,
    missing,
    mean: roughMean + distance / n,
    median: middle.reduce((sum, value) => sum + value / middle.length, 0),
    ...(n > 1 && { sd: Math.sqrt(squaredFromMean / (n - 1)) }),
    min,
    max,
  };
}
