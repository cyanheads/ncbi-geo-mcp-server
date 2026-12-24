/**
 * @fileoverview Tests for the in-process cache: age, count, weight, and which entry goes first.
 * @module tests/services/ncbi/expiring-cache.test
 */

import { describe, expect, it } from 'vitest';
import { ExpiringCache } from '@/services/ncbi/expiring-cache.js';
import { useFakeClock } from '../../helpers/fake-clock.js';

const clock = useFakeClock();

const held = (cache: ExpiringCache<number>, keys: string) =>
  [...keys].filter((key) => cache.get(key) !== undefined).join('');

describe('ExpiringCache', () => {
  it('keeps a value until its age is up, however often it is read', async () => {
    const cache = new ExpiringCache<number>({ maxAgeMs: 1000, maxEntries: 5 });
    cache.set('a', 1);
    await clock.advance(999);
    expect(cache.get('a')).toBe(1);
    await clock.advance(1);
    expect(cache.get('a')).toBeUndefined();
  });

  it('starts the age again when a value is set again', async () => {
    const cache = new ExpiringCache<number>({ maxAgeMs: 1000, maxEntries: 5 });
    cache.set('a', 1);
    await clock.advance(600);
    cache.set('a', 2);
    await clock.advance(600);
    expect(cache.get('a')).toBe(2);
  });

  it('drops the entry that was used longest ago', () => {
    const cache = new ExpiringCache<number>({ maxAgeMs: 1000, maxEntries: 3 });
    for (const key of 'abc') cache.set(key, 1);
    cache.get('a');
    cache.set('d', 1);
    expect(held(cache, 'abcd')).toBe('acd');
  });

  it('drops as many entries as a heavy one needs', () => {
    const cache = new ExpiringCache<number>({
      maxAgeMs: 1000,
      maxEntries: 10,
      weight: { max: 10, weigh: (value) => value },
    });
    cache.set('a', 4);
    cache.set('b', 4);
    cache.set('c', 2);
    cache.set('d', 7);
    expect(held(cache, 'abcd')).toBe('cd');
  });

  it('does not keep a value over the whole weight, nor drop the others for it', () => {
    const cache = new ExpiringCache<number>({
      maxAgeMs: 1000,
      maxEntries: 10,
      weight: { max: 10, weigh: (value) => value },
    });
    cache.set('a', 4);
    cache.set('b', 11);
    expect(held(cache, 'ab')).toBe('a');
  });

  it('counts the weight of a replaced value once', () => {
    const cache = new ExpiringCache<number>({
      maxAgeMs: 1000,
      maxEntries: 10,
      weight: { max: 10, weigh: (value) => value },
    });
    for (let turn = 0; turn < 5; turn++) cache.set('a', 6);
    cache.set('b', 4);
    expect(held(cache, 'ab')).toBe('ab');
  });

  it('counts the weight of a value that has been read', () => {
    const cache = new ExpiringCache<number>({
      maxAgeMs: 1000,
      maxEntries: 10,
      weight: { max: 10, weigh: (value) => value },
    });
    cache.set('a', 6);
    cache.get('a');
    cache.set('b', 6);
    expect(held(cache, 'ab')).toBe('b');
  });

  it('holds keys that are names of object members', () => {
    const cache = new ExpiringCache<number>({ maxAgeMs: 1000, maxEntries: 5 });
    expect(cache.get('__proto__')).toBeUndefined();
    cache.set('constructor', 1);
    expect(cache.get('constructor')).toBe(1);
  });
});
