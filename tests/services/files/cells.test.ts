/**
 * @fileoverview Tests for what a cell of a table holds: a number, no value, an infinite value, or text.
 * @module tests/services/files/cells.test
 */

import { describe, expect, it } from 'vitest';
import { isBlank, isInfinite, parseNumber, readNumber } from '@/services/files/cells.js';

describe('a number', () => {
  it.each([
    ['0', 0],
    ['0.00', 0],
    ['-3.5', -3.5],
    ['+4', 4],
    ['.5', 0.5],
    ['5.', 5],
    ['1.e3', 1000],
    ['2.70e+09', 2_700_000_000],
    ['1E-5', 0.00001],
    [' 7 ', 7],
    ['007', 7],
  ])('is read from %j', (text, value) => {
    expect(parseNumber(text)).toBe(value);
    expect(readNumber(text)).toBe(value);
  });

  it('comes from a workbook as it is', () => {
    expect(readNumber(42430)).toBe(42430);
    expect(readNumber(0)).toBe(0);
  });
});

describe('a cell without a value', () => {
  it.each(['', '  ', 'NA', 'na', 'NaN', 'N/A', 'null', 'NULL', '-', '--', '.', ' NA '])(
    'is %j, which is never 0',
    (text) => {
      expect(parseNumber(text)).toBeNull();
      expect(readNumber(text)).toBeNull();
      expect(isInfinite(text)).toBe(false);
    },
  );

  it('is a cell that is not there', () => {
    expect(readNumber(null)).toBeNull();
    expect(readNumber(undefined)).toBeNull();
    expect(readNumber(Number.NaN)).toBeNull();
  });
});

describe('text', () => {
  it.each([
    'TP53',
    'Undetermined',
    '0x1F',
    '0b1',
    '1,5',
    '1,234',
    '1 000',
    '1_000',
    '1e',
    'e5',
    '5%',
    '<0.001',
    '1.2.3',
    '---',
    'none',
    '2-Sep',
    '\u22125',
  ])('is %j', (text) => {
    expect(parseNumber(text)).toBeUndefined();
    expect(readNumber(text)).toBeUndefined();
  });
});

describe('an infinite value', () => {
  it.each(['Inf', '-Inf', '+inf', 'INFINITY', '-Infinity', ' inf ', '1e999', '-1e999'])(
    'is %j, and has no number',
    (text) => {
      expect(isInfinite(text)).toBe(true);
      expect(readNumber(text)).toBeNull();
    },
  );

  it('comes from a workbook too', () => {
    expect(isInfinite(Number.NEGATIVE_INFINITY)).toBe(true);
    expect(readNumber(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it.each(['info', 'Infected', 'NA', '', '1e30', 5, Number.NaN, null, undefined])(
    'is not %j',
    (cell) => {
      expect(isInfinite(cell)).toBe(false);
    },
  );
});

describe('an integer too long for a double', () => {
  it.each(['12345678901234567891', '-9007199254740993', '+9007199254740993', ' 9007199254740993 '])(
    'is text in a submitter table, where it can be an identifier: %s',
    (text) => {
      expect(readNumber(text)).toBeUndefined();
    },
  );

  it('is the nearest number in a matrix', () => {
    expect(parseNumber('9007199254740993')).toBe(9_007_199_254_740_992);
  });

  it('is a number when a double holds it exactly, however long', () => {
    expect(readNumber('9007199254740992')).toBe(9_007_199_254_740_992);
    expect(readNumber('100000000000000000000')).toBe(1e20);
  });

  it('does not make a long fraction text', () => {
    expect(readNumber('0.12345678901234567890')).toBe(0.123_456_789_012_345_68);
  });
});

describe('a blank cell', () => {
  it.each([null, undefined, '', '   ', '\t'])('is %j', (cell) => {
    expect(isBlank(cell)).toBe(true);
  });

  it.each(['NA', '-', '.', '0', 0])('is not %j, which the submitter wrote', (cell) => {
    expect(isBlank(cell)).toBe(false);
  });
});
