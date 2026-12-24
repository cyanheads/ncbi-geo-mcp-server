/**
 * @fileoverview A sample sheet as a DuckDB table: one row per sample, one text column per attribute.
 * @module services/canvas/sample-sheet-stage
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { Sample, SampleSheet } from '@/services/ncbi/types.js';
import { commonValue } from './common-value.js';
import { fixedSampleColumns, samplesTable, selectionHash } from './sql-names.js';
import { emptyRow, type Row, type Stage, schemaOf, sourceTool } from './stage-writer.js';

/** `selected` is `undefined` for the whole sheet; any list, a complete one included, gets a name of its own. */
export function sampleSheetStage(
  sheet: SampleSheet,
  selected: readonly Sample[] | undefined,
  ctx: Context,
): Stage {
  const study = commonValue(sheet.studies);
  const platform = commonValue(sheet.platforms);
  const sourceDate = commonValue(sheet.sources.map(({ fileDate }) => fileDate));
  // Attributes of kind `field` are the fixed columns.
  const attributes = sheet.attributes.filter(({ kind }) => kind !== 'field');

  const rows = (selected ?? sheet.samples).map((sample): Row => {
    const row = emptyRow();
    row.gsm = sample.gsm;
    row.title = sample.title;
    row.platform = sample.platform;
    row.studies = sample.studies.join(' ');
    row.description = sample.description.join('\n') || null;
    for (const { channel, source, organism, label, molecule } of sample.channels) {
      row[`source_ch${channel}`] = source ?? null;
      row[`organism_ch${channel}`] = organism ?? null;
      row[`label_ch${channel}`] = label ?? null;
      row[`molecule_ch${channel}`] = molecule ?? null;
    }
    for (const { key, column } of attributes) row[column] = sample.attributes[key] ?? null;
    return row;
  });

  const isWholeStudy = !selected && study !== undefined;
  const which = selected ? 'selected sample' : 'sample';
  return {
    origin: `samples ${sheet.studies.toSorted().join(' ')}`,
    selection: {
      samples: isWholeStudy ? undefined : (selected ?? sheet.samples).map(({ gsm }) => gsm),
    },
    parts: (selection) => [
      {
        name: samplesTable(study, selectionHash(selection)),
        description: `One row per ${which}${study ? ` of ${study}` : ''}. Attribute columns are text as the submitter wrote it, letter case and accents included. TRY_CAST(column AS DOUBLE) gives a number, or NULL for a value such as 56 years.`,
        schema: schemaOf('VARCHAR', [
          ...fixedSampleColumns(sheet.twoChannel),
          ...attributes.map(({ column }) => column),
        ]),
        rows,
        source: {
          ...sourceTool(ctx),
          labels: attributes.map(({ column, name }) => [column, name]),
          ...(study && { study }),
          ...(platform && { platform }),
          ...(sourceDate && { sourceDate }),
          ...(selected && { narrowedBy: `${rows.length} selected samples` }),
        },
      },
    ],
  };
}
