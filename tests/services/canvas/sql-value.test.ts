/**
 * @fileoverview Tests for a cell on its way into a DuckDB column.
 * @module tests/services/canvas/sql-value.test
 */

import { describe, expect, it } from 'vitest';
import { sqlValue } from '@/services/canvas/sql-value.js';

describe('sqlValue', () => {
  it.each([
    ['1.5', 1.5],
    [' 2e3 ', 2000],
    ['0', 0],
    [7, 7],
    ['NA', null],
    ['', null],
    ['-', null],
    ['Inf', null],
    [Number.NEGATIVE_INFINITY, null],
    [Number.NaN, null],
    [null, null],
    [undefined, null],
  ])('puts %j into a number column as %j', (cell, value) => {
    expect(sqlValue(cell, 'number')).toBe(value);
  });

  it.each(['high', '1,5', '0x1F', '12345678901234567891'])(
    'refuses %j in a number column, where DuckDB would store another value',
    (cell) => {
      expect(() => sqlValue(cell, 'number')).toThrow('holds a cell of text');
    },
  );

  it.each([
    ['1.50', '1.50'],
    ['NA', 'NA'],
    [' x ', ' x '],
    ['', ''],
    [7, 7],
    [null, null],
    [undefined, null],
  ])('puts %j into a text column as %j, unchanged', (cell, value) => {
    expect(sqlValue(cell, 'text')).toBe(value);
  });
});
