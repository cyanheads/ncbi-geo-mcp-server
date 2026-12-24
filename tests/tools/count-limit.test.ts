/**
 * @fileoverview Tests for count inputs: served at their cap with a notice, or rejected over it, as the deployment chooses.
 * @module tests/tools/count-limit.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import { Notices } from '@/mcp-server/tools/notices.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

/** The input of a tool that loads while `NCBIGEO_CLAMP_LIMITS` is `clamp`. */
function limitWith(clamp: string | undefined) {
  vi.stubEnv('NCBIGEO_CLAMP_LIMITS', clamp);
  return countLimit({
    field: 'value_limit',
    default: 20,
    cap: 1000,
    description: 'Values per attribute.',
  });
}

/** What `apply` gives, and the notice the call would write. */
function applied(requested: number, clamp?: string) {
  const notices = new Notices();
  const value = limitWith(clamp).apply(requested, notices);
  const notice = vi.fn();
  notices.write({ enrich: { notice } });
  return { value, notice: notice.mock.calls[0]?.[0] };
}

describe.each([
  ['by default', undefined],
  ['with NCBIGEO_CLAMP_LIMITS=true', 'true'],
])('%s', (_when, clamp) => {
  it('takes any whole number from 1, and says in its description what a larger one gives', () => {
    const { schema } = limitWith(clamp);
    for (const value of [1, 1000, 1001, 1_000_000_000, 1e20])
      expect(schema.parse(value)).toBe(value);
    expect(schema.parse(undefined)).toBe(20);
    expect(schema.description).toBe(
      'Values per attribute. A larger value returns at most 1000 and says so.',
    );
  });

  it('advertises an integer with a minimum and no maximum', () => {
    const advertised = z.toJSONSchema(z.object({ value_limit: limitWith(clamp).schema }), {
      io: 'input',
    });
    expect(advertised.properties?.value_limit).toMatchObject({
      type: 'integer',
      minimum: 1,
      default: 20,
    });
    expect(advertised.properties?.value_limit).not.toHaveProperty('maximum');
  });
});

describe('with NCBIGEO_CLAMP_LIMITS=false', () => {
  it('takes numbers up to the cap, and rejects one over it', () => {
    const { schema } = limitWith('false');
    expect(schema.parse(1000)).toBe(1000);
    expect(schema.parse(undefined)).toBe(20);
    expect(schema.safeParse(1001).success).toBe(false);
    expect(schema.description).toBe('Values per attribute.');
    const advertised = z.toJSONSchema(z.object({ value_limit: schema }), { io: 'input' });
    expect(advertised.properties?.value_limit).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 1000,
    });
  });
});

it.each(['true', 'false'])('rejects what is no count, with NCBIGEO_CLAMP_LIMITS=%s', (clamp) => {
  const { schema } = limitWith(clamp);
  for (const value of [0, -1, 1.5, '5', null, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(schema.safeParse(value).success, String(value)).toBe(false);
  }
});

describe('apply', () => {
  it('uses the cap for a larger value, and names both in the notice', () => {
    expect(applied(5000)).toEqual({
      value: 1000,
      notice: 'value_limit was 5000 and 1000 was used, the most one call returns.',
    });
  });

  it('uses a value up to the cap as it is, without a notice', () => {
    expect(applied(1000)).toEqual({ value: 1000, notice: undefined });
    expect(applied(1)).toEqual({ value: 1, notice: undefined });
  });
});
