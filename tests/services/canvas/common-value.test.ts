/**
 * @fileoverview Tests for the value a list agrees on.
 * @module tests/services/canvas/common-value.test
 */

import { expect, it } from 'vitest';
import { commonValue } from '@/services/canvas/common-value.js';

it('gives the one value of a list, and none when entries differ, lack it, or there are none', () => {
  expect(commonValue(['GSE1', 'GSE1'])).toBe('GSE1');
  expect(commonValue(['GSE1', 'GSE2'])).toBeUndefined();
  expect(commonValue(['GSE1', undefined])).toBeUndefined();
  expect(commonValue([])).toBeUndefined();
});
