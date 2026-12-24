/**
 * @fileoverview Tests for input fields several tools share, and for blanks, which some clients send for every field left empty.
 * @module tests/tools/inputs.test
 */

import { describe, expect, it } from 'vitest';
import {
  attributesInput,
  canvasIdInput,
  clean,
  cleanAttributes,
  cleanWhere,
  offsetInput,
  whereInput,
} from '@/mcp-server/tools/inputs.js';

const NO_BREAK_SPACE = String.fromCodePoint(0xa0);

describe('clean', () => {
  it.each(['', ' ', '\t\n', NO_BREAK_SPACE])('reads the blank %j as unset', (blank) => {
    expect(clean(blank)).toBeUndefined();
    expect(clean([blank, blank])).toBeUndefined();
    expect(clean([blank, 'TP53', blank])).toEqual(['TP53']);
  });

  it('keeps unset as unset', () => {
    expect(clean(undefined)).toBeUndefined();
    expect(clean([])).toBeUndefined();
  });

  it('gives back everything else as it was, spaces and order included', () => {
    expect(clean(' Sheet 1 ')).toBe(' Sheet 1 ');
    expect(clean('0')).toBe('0');
    expect(clean([' b', 'a', 'a', '‘x’–y'])).toEqual([' b', 'a', 'a', '‘x’–y']);
  });

  it('does not change the list it is given', () => {
    const given = ['a', ''];
    clean(given);
    expect(given).toEqual(['a', '']);
  });
});

describe('cleanAttributes', () => {
  it('drops blank members, and entries that are blank throughout', () => {
    const filters = attributesInput.parse([
      { names: ['Sex', '', 'gender'], values: ['female', ' '] },
      { names: [''], values: [''] },
      { names: [], values: [] },
      { names: ['age'] },
    ]);
    expect(cleanAttributes(filters)).toEqual([
      { names: ['Sex', 'gender'], values: ['female'] },
      { names: ['age'], values: [] },
    ]);
  });

  it('keeps an entry with values and no name, since dropping it would widen the search', () => {
    expect(cleanAttributes([{ names: [' '], values: ['female'] }])).toEqual([
      { names: [], values: ['female'] },
    ]);
  });

  it('reads nothing as no filters', () => {
    expect(cleanAttributes(attributesInput.parse(undefined))).toEqual([]);
    expect(cleanAttributes([])).toEqual([]);
  });
});

describe('cleanWhere', () => {
  it('drops blank values, and entries that are blank throughout', () => {
    const where = whereInput.parse([
      { attribute: 'fibrosis stage', values: ['3', '', '4'] },
      { attribute: '', values: ['', ' '] },
    ]);
    expect(cleanWhere(where)).toEqual([{ attribute: 'fibrosis stage', values: ['3', '4'] }]);
    expect(cleanWhere(whereInput.parse(undefined))).toEqual([]);
  });

  it('keeps an entry that lacks one half, since dropping it would keep every sample', () => {
    const half = [
      { attribute: 'group', values: [' '] },
      { attribute: '', values: ['drug'] },
    ];
    expect(cleanWhere(half)).toEqual([
      { attribute: 'group', values: [] },
      { attribute: '', values: ['drug'] },
    ]);
  });
});

describe('offsetInput', () => {
  it('starts at 0 and takes whole numbers alone', () => {
    expect(offsetInput.parse(undefined)).toBe(0);
    expect(offsetInput.parse(250)).toBe(250);
    for (const value of [-1, 0.5, '10', null])
      expect(offsetInput.safeParse(value).success).toBe(false);
  });
});

describe('canvasIdInput', () => {
  it('takes an ID, a blank that reads as unset, and nothing', () => {
    expect(canvasIdInput.parse('abcDEF_-12')).toBe('abcDEF_-12');
    expect(clean(canvasIdInput.parse(''))).toBeUndefined();
    expect(canvasIdInput.parse(undefined)).toBeUndefined();
  });

  it.each(['x', 'gse1_samples; DROP', '../abcdefghi', 'abcdefghij '])('rejects %j', (value) => {
    expect(canvasIdInput.safeParse(value).success).toBe(false);
  });
});
