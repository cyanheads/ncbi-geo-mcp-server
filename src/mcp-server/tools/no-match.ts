/**
 * @fileoverview The notice for a sample selection that nothing passes: which filter is to blame, and the values it could have had.
 * @module mcp-server/tools/no-match
 */

import { findAttribute } from '@/services/geo/attributes.js';
import type { SampleSheet, Where } from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';

/** Values named in the notice; the sample-sheet tool lists the rest. */
const NAMED_VALUES = 20;

/** Names each `where` entry that no sample of the sheet passes, or says that only the combination has none. */
export function noMatchNotice(sheet: SampleSheet, where: readonly Where[]): string {
  const { sheets } = getServices();
  const unmatched = where.filter((entry) => sheets.select(sheet, { where: [entry] }).length === 0);
  if (unmatched.length === 0) {
    return 'Each filter matches some samples, but no sample passes all of them.';
  }
  const summaries = sheets.summarize(sheet, sheet.samples, NAMED_VALUES);
  return unmatched
    .map(({ attribute, values }) => {
      const { key } = findAttribute(sheet.attributes, attribute);
      const { values: known = [], valuesOmitted = 0 } =
        summaries.find((summary) => summary.key === key) ?? {};
      const list = known.map(({ value }) => `"${value}"`).join(', ');
      const more = valuesOmitted > 0 ? `, and ${valuesOmitted} more` : '';
      const problem =
        values.length > 0
          ? `No sample has ${key} = ${values.join(' or ')}.`
          : `where names ${key} without a value.`;
      return `${problem} Its values are ${list}${more}.`;
    })
    .join(' ');
}
