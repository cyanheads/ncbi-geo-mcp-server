/**
 * @fileoverview Input fields several tools share, and the reading of blank values as unset.
 * @module mcp-server/tools/inputs
 */

import { z } from '@cyanheads/mcp-ts-core';
import { CanvasIdSchema } from '@cyanheads/mcp-ts-core/canvas';
import type { Where } from '@/services/ncbi/types.js';

const isBlank = (text: string) => text.trim() === '';

/**
 * An optional string or list with its blanks read as unset: `undefined` for a blank string, and for a list with
 * nothing left once its blank members are dropped. What remains is returned as given, since row IDs, sheet
 * names, and column names can carry spaces that count.
 */
export function clean(value: string | undefined): string | undefined;
export function clean(values: readonly string[] | undefined): string[] | undefined;
export function clean(
  value: string | readonly string[] | undefined,
): string | string[] | undefined {
  if (value === undefined) return;
  if (typeof value === 'string') return isBlank(value) ? undefined : value;
  const members = value.filter((member) => !isBlank(member));
  return members.length > 0 ? members : undefined;
}

/** The zero-based start of a page. */
export const offsetInput = z
  .number()
  .int()
  .min(0)
  .default(0)
  .describe('Items to skip. Pass nextOffset from the previous page.');

/** The canvas a dataframe tool works on. */
export const requiredCanvasIdInput = CanvasIdSchema.describe(
  'The canvasId a call with stage returned: 10 characters. Not a table name.',
);

/** Adds a stage to an earlier canvas. A blank is unset, so read it through {@link clean}. */
export const canvasIdInput = z
  .union([z.literal(''), CanvasIdSchema])
  .optional()
  .describe(
    'staged.canvasId from an earlier call, to add these tables to that canvas. Omit for a new one.',
  );

/** An attribute filter of the two search tools. Entries are ANDed; members of a list are ORed. */
export interface AttributeFilter {
  names: string[];
  values: string[];
}

/** The `attributes` input of the search tools; read it through {@link cleanAttributes}. */
export const attributesInput = z
  .array(
    z
      .object({
        names: z
          .array(z.string())
          .describe('Attribute names as submitters may have written them. Any one matches.'),
        values: z
          .array(z.string())
          .default([])
          .describe(
            'Values to match whole. Any one matches. Empty matches any value. There are no ranges or wildcards: for ages over 60 list 61, 62, 63, and so on, each also as submitters write it with a unit, such as 61 years.',
          ),
      })
      .describe('One attribute to match.'),
  )
  .optional()
  .describe(
    'Sample attributes to match; every entry must hold. Example: [{"names": ["Sex", "gender"], "values": ["female", "F"]}]',
  );

/** The `where` input of the sample-sheet tools; read it through {@link cleanWhere}. */
export const whereInput = z
  .array(
    z
      .object({
        attribute: z
          .string()
          .describe(
            'An attribute key, from attributes[] in ncbigeo_get_study or ncbigeo_get_samples.',
          ),
        values: z
          .array(z.string())
          .describe(
            'Match any whole value. When values differ only in case, prefer the spelling requested (gg, Gg, GG). Otherwise ignore case. Latin accents are optional.',
          ),
      })
      .describe('One attribute to match.'),
  )
  .optional()
  .describe(
    'Keep samples with these attribute values; every entry must hold. Example: [{"attribute": "fibrosis stage", "values": ["3", "4"]}]',
  );

/**
 * Attribute filters without their blank members, and without entries that are blank throughout. An entry with
 * values and no name stays, for the search to refuse: dropping it would widen the results unsaid.
 */
export function cleanAttributes(filters: readonly AttributeFilter[] = []): AttributeFilter[] {
  return filters
    .map(({ names, values }) => ({ names: clean(names) ?? [], values: clean(values) ?? [] }))
    .filter(({ names, values }) => names.length + values.length > 0);
}

/**
 * `where` entries without their blank values, and without entries that are blank throughout. An entry with an
 * attribute and no value stays and matches no sample, so the no-match notice lists the attribute's values.
 */
export function cleanWhere(where: readonly Where[] = []): Where[] {
  return where
    .map(({ attribute, values }) => ({ attribute, values: clean(values) ?? [] }))
    .filter(({ attribute, values }) => !isBlank(attribute) || values.length > 0);
}
