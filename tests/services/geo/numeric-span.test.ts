/**
 * @fileoverview Which attributes are numbers throughout, and what they span.
 * @module tests/services/geo/numeric-span.test
 */

import { describe, expect, it } from 'vitest';
import { tally } from '@/services/files/tally.js';
import { numericSpan } from '@/services/geo/numeric-span.js';

const spanOf = (...values: string[]) => numericSpan(tally(values));
const char = String.fromCodePoint;

describe('numericSpan', () => {
  it('runs from the lowest number to the highest, by size and not as text', () => {
    // `nft` of GSE1297.
    expect(spanOf('21', '65.8', '9.5', '0', '100')).toEqual({ min: 0, max: 100, missing: 0 });
    expect(spanOf('-0.27', '+0.3', '.5', '1e-3', ' 0.4 ')).toEqual({
      min: -0.27,
      max: 0.5,
      missing: 0,
    });
    expect(spanOf('6', '6')).toEqual({ min: 6, max: 6, missing: 0 });
  });

  it('counts the samples whose value says that there is none', () => {
    expect(spanOf('60', 'NA', '89', 'NA', '--', 'n/a')).toEqual({ min: 60, max: 89, missing: 4 });
  });

  it.each([
    // GSE131279, GSE191117, GSE26242, GSE45330, GSE147584, GSE282122, GSE334029, GSE353540
    '?',
    'no data',
    'Unknown',
    'Missing',
    '#N/A!',
    '#N/A',
    'not available',
    'not applicable',
    'Not  Collected',
  ])('takes %s for no value', (word) => {
    expect(spanOf('5.4', word, '12')).toEqual({ min: 5.4, max: 12, missing: 1 });
  });

  it.each([
    ['nothing', []],
    ['words for no value alone', ['NA', 'unknown', '--']],
    ['text', ['drug', 'vehicle']],
    ['a grade with a letter', ['1', '2A', '3']],
    ['a unit without a space', ['65y', '70y']],
    ['a dipstick reading', ['1+', '2+']],
    ['a bound', ['12', '>90']],
    ['a range', ['30-40', '35']],
    ['a fraction', ['1/2', '1']],
    ['a date', ['2012-11-20', '2012-11-15']],
    ['a decimal comma', ['1,5', '2']],
    ['thousands with commas', ['105,517,453', '84,219,591']],
    ['a value past every number', ['1', 'Inf']],
    // Not detected, or not determined.
    ['ND', ['1.5', 'ND']],
    ['none, which can be zero', ['1', 'none']],
    // GSE25005 has the genotypes 000, 220, and 221.
    ['a code with zeros before it', ['000', '220', '221']],
    ['an ID longer than a number keeps', ['12345678901234567', '12345678901234569']],
  ])('is not there for %s', (_what, values) => {
    expect(spanOf(...values)).toBeUndefined();
  });

  it('takes a zero, a decimal below one, and a long exact ID for numbers', () => {
    expect(spanOf('0', '0.05', '-0.5', '0.5')).toEqual({ min: -0.5, max: 0.5, missing: 0 });
    expect(spanOf('203081450114', '204361730135')).toMatchObject({ min: 203081450114 });
  });
});

describe('a unit', () => {
  it('is named when every number has it', () => {
    expect(spanOf('65 years', '101 years')).toEqual({
      min: 65,
      max: 101,
      missing: 0,
      unit: 'years',
    });
    expect(spanOf('0 mg/kg/day', '500 mg/kg/day')).toMatchObject({ unit: 'mg/kg/day' });
    expect(spanOf('37 °C', '39.5 °C')).toMatchObject({ max: 39.5, unit: '°C' });
    expect(spanOf('5 %', '10 %')).toMatchObject({ unit: '%' });
  });

  it('does not have to stand beside a word for no value', () => {
    expect(spanOf('2 µM', 'N/A', '3 µM')).toEqual({ min: 2, max: 3, missing: 1, unit: 'µM' });
  });

  it.each([
    ['one and more', ['1 year', '2 years', '3 years'], 'years'],
    ['one and more', ['1 day', '1 day', '4 days'], 'day'],
    ['letter case', ['7 Weeks', '8 weeks', '9 weeks'], 'weeks'],
    ['letter case', ['50 kg', '60 Kg', '70 kg'], 'kg'],
    ['the micro sign and the Greek letter', [`1 ${char(0xb5)}M`, `2 ${char(0x3bc)}M`], 'µM'],
    ['a plain u', ['1 uM', '10 µM', '20 µM'], 'µM'],
    ['a plain u', ['1 ug/ml', '10 µg/ml', '20 µg/ml'], 'µg/ml'],
  ])('is one unit whatever its %s: %j', (_what, values, unit) => {
    expect(spanOf(...values)?.unit).toBe(unit);
  });

  it.each([
    ['two units', ['3 months', '1 year']],
    ['two scales of one', ['1 mM', '10 uM']],
    ['units and U', ['1 U', '10 µ']],
    ['a number without it', ['65 years', '70']],
    ['a zero without it', ['0', '10 uM']],
    ['more than one word', ['8 weeks old', '9 weeks old']],
    // `her2 (ihc)` of GSE241785.
    ['a remark in parentheses', ['0 (Negative)', '1 (Negative)']],
    ['two numbers', ['10 20', '11 21']],
    ['no value with a unit', ['NA years', '5 years']],
    ['a code before it', ['007 A', '12 A']],
  ])('gives no span for %s', (_what, values) => {
    expect(spanOf(...values)).toBeUndefined();
  });

  it('is as the submitter wrote it, the most common spelling over the samples', () => {
    expect(spanOf('1 Years', '2 years', '2 years')?.unit).toBe('years');
    expect(spanOf('1 Years', '1 Years', '2 years')?.unit).toBe('Years');
  });
});
