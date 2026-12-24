/**
 * @fileoverview Count inputs (`limit`, `value_limit`, `column_limit`) that serve a value over their cap at the cap, or reject it, as `NCBIGEO_CLAMP_LIMITS` says.
 * @module mcp-server/tools/count-limit
 */

import { z } from '@cyanheads/mcp-ts-core';
import { getToolSwitches } from '@/config/server-config.js';
import type { Notices } from './notices.js';

export interface CountLimit {
  /** The value to use for a requested one. Adds a notice naming both when the cap applies. */
  apply(requested: number, notices: Notices): number;
  /** The input field. */
  schema: z.ZodDefault<z.ZodNumber>;
}

/**
 * Builds one count input. `field` is its name in the tool's input; `description` says what is counted. Called
 * while the tool module loads, which is when the switch is read.
 */
export function countLimit(options: {
  field: string;
  default: number;
  cap: number;
  description: string;
}): CountLimit {
  const { field, default: fallback, cap, description } = options;
  const schema = getToolSwitches().clampLimits
    ? // `.int()` would advertise the largest safe integer as the maximum, and reject anything over it.
      z
        .number()
        .min(1)
        .refine(Number.isInteger, 'Expected a whole number.')
        .meta({ type: 'integer' })
        .default(fallback)
        .describe(`${description} A larger value returns at most ${cap} and says so.`)
    : z.number().int().min(1).max(cap).default(fallback).describe(description);
  return {
    schema,
    apply(requested, notices) {
      if (requested <= cap) return requested;
      notices.add(`${field} was ${requested} and ${cap} was used, the most one call returns.`);
      return cap;
    },
  };
}
