/**
 * @fileoverview Tests for the statistics of a gene's values, against figures worked out by hand.
 * @module tests/services/matrix/stats.test
 */

import { describe, expect, it } from 'vitest';
import { describeValues } from '@/services/matrix/stats.js';

describe('describeValues', () => {
  it('gives the mean, median, and sample standard deviation', () => {
    // Squared distances from the mean of 5 add up to 32, over n - 1 = 7.
    const stats = describeValues([9, 2, 4, 5, 4, 7, 4, 5]);
    expect(stats).toMatchObject({ n: 8, missing: 0, mean: 5, median: 4.5, min: 2, max: 9 });
    expect(stats.sd).toBeCloseTo(2.13809, 5);
  });

  it('counts null as missing, never as zero', () => {
    expect(describeValues([null, 4, null, 6])).toMatchObject({ n: 2, missing: 2, mean: 5, min: 4 });
  });

  it('has no standard deviation for one value', () => {
    expect(describeValues([3.5])).toEqual({
      n: 1,
      missing: 0,
      mean: 3.5,
      median: 3.5,
      min: 3.5,
      max: 3.5,
    });
  });

  it('gives only the two counts when nothing was measured', () => {
    expect(describeValues([null, null])).toEqual({ n: 0, missing: 2 });
    expect(describeValues([])).toEqual({ n: 0, missing: 0 });
  });

  it('keeps the spread of large counts that lie close together', () => {
    const stats = describeValues([1_000_000_001, 1_000_000_002, 1_000_000_003]);
    expect(stats).toMatchObject({ mean: 1_000_000_002, median: 1_000_000_002, sd: 1 });
  });

  it('orders negative values by size, not as text', () => {
    expect(describeValues([10, -2, 9, -10, 1])).toMatchObject({ min: -10, median: 1, max: 10 });
  });
});
