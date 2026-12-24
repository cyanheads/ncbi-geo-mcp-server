/**
 * @fileoverview Tests for reading GEO's date spellings.
 * @module tests/services/ncbi/dates.test
 */

import { describe, expect, it } from 'vitest';
import { isoDate } from '@/services/ncbi/dates.js';

describe('isoDate', () => {
  it.each([
    ['the record viewer', 'scheduled to be released on Jun 17, 2029.', '2029-06-17'],
    ['SOFT text', 'Public on May 01 2007', '2007-05-01'],
    ['SOFT text with a one-digit day', 'Jul 1 2004', '2004-07-01'],
    ['E-utilities', '2024/07/22', '2024-07-22'],
    ['filelist.txt', '12/24/2014 05:49:17', '2014-12-24'],
    ['a directory page', '2024-07-21 23:03', '2024-07-21'],
    ['Last-Modified', 'Sat, 03 Oct 2026 20:36:00 GMT', '2026-10-03'],
    ['a month written out', 'September 9, 2020', '2020-09-09'],
  ])('reads the date of %s', (_source, text, expected) => {
    expect(isoDate(text)).toBe(expected);
  });

  it.each([
    ['no date', 'released soon'],
    ['an empty string', ''],
    ['a day its month does not have', '2023/02/29'],
    ['a month that does not exist', '2023-13-01'],
    ['a word in the place of a month', 'Foo 12 2020'],
    ['a year alone', '2020'],
  ])('gives nothing for %s', (_case, text) => {
    expect(isoDate(text)).toBeUndefined();
  });

  it('reads the 29th of February in a leap year', () => {
    expect(isoDate('Feb 29 2024')).toBe('2024-02-29');
  });
});
