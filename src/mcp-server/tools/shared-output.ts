/**
 * @fileoverview Output schemas and `content[]` renderers for the parts several tools return. Renderers take what the schema parsed and return a block of Markdown, empty when there is nothing to show; join blocks with {@link blocks}.
 * @module mcp-server/tools/shared-output
 */

import { z } from '@cyanheads/mcp-ts-core';
import { markdown, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import type { Gap, ProcessingNote, RemoteFile, Staged } from '@/services/ncbi/types.js';
import { cell, inline } from './submitter-text.js';

/** Joins Markdown blocks with a blank line, leaving out the empty ones. */
export function blocks(...parts: string[]): string {
  return parts.filter(Boolean).join('\n\n');
}

/** A table cell: a value to encode, nothing, or Markdown that is encoded already. */
export type Cell = string | number | boolean | undefined | { markdown: string };

export function renderCell(value: Cell): string {
  if (typeof value === 'object') return value.markdown;
  return value === undefined ? '' : cell(String(value));
}

/** A table, with every header and value encoded here. Empty when there are no rows. */
export function table(headers: readonly Cell[], rows: readonly (readonly Cell[])[]): string {
  return markdown()
    .table(
      headers.map(renderCell),
      rows.map((row) => row.map(renderCell)),
    )
    .build();
}

/** A link for a table cell or a line of text. A URL that is not `http(s)` is written out after its label. */
export function link(label: string, url: string): { markdown: string } {
  // `[](<url>)`, or the bare URL as text. The label is encoded here, since it has to stay on one line.
  const target = markdownLink('', url);
  const markdown = target.startsWith('[](')
    ? `[${cell(label)}]${target.slice(2).replaceAll('|', '\\|')}`
    : `${cell(label)} (${target})`;
  return { markdown };
}

/** A value the caller copies into another call, such as a canvas ID. One line, not from a submitter. */
export function code(value: string): string {
  return markdown().inlineCode(value).build();
}

/** Whether a code span gives back the same text: it cannot be empty, holds one line, and drops spaces at its ends. */
const fitsCode = (text: string) => text !== '' && !/[\r\n]/.test(text) && text.trim() === text;

/** Submitter text the caller copies into another call, such as an attribute key: as code, which needs no escapes. */
export function copyable(text: string): string {
  return fitsCode(text) ? code(text) : inline(text);
}

/**
 * {@link copyable} for a table cell, where a pipe ends the cell even in a code span. A backslash before a pipe would
 * undo the pipe's own, so such text is written with escapes instead.
 */
export function codeCell(text: string): Cell {
  return fitsCode(text) && !text.includes('\\|')
    ? { markdown: code(text).replaceAll('|', '\\|') }
    : text;
}

// --- Pages

/** `offset` and `nextOffset`, at the root of every paged output beside its own total. */
export const pageFields = {
  offset: z.number().int().describe('Items skipped before this page.'),
  nextOffset: z
    .number()
    .int()
    .optional()
    .describe('The offset of the next page. Absent on the last page.'),
};

/** The `nextOffset` of a page, as a field to spread: `{}` on the last page. */
export function nextOffset(offset: number, shown: number, total: number): { nextOffset?: number } {
  const next = offset + shown;
  return next < total ? { nextOffset: next } : {};
}

/** One line on where a page stands. `what` names the items in the plural, such as `samples`. */
export function renderPage(
  what: string,
  page: { total: number; shown: number; offset: number; nextOffset?: number | undefined },
): string {
  const next = page.nextOffset === undefined ? '' : ` Next page: offset ${page.nextOffset}.`;
  return `Showing ${page.shown} of ${page.total} ${what}, from offset ${page.offset}.${next}`;
}

// --- Gaps

export const gapsField = z
  .array(
    z
      .object({
        part: z.string().describe('The part that is missing.'),
        reason: z.string().describe('Why it could not be read.'),
      })
      .describe('One missing part.'),
  )
  .describe('Parts of this answer that could not be read. Empty when it is complete.');

export function renderGaps(gaps: readonly Gap[]): string {
  if (gaps.length === 0) return '';
  const items = gaps.map(({ part, reason }) => `- ${inline(part)}: ${inline(reason)}`);
  return `**Missing from this answer**\n\n${items.join('\n')}`;
}

// --- Staged tables

export const stagedField = z
  .object({
    canvasId: z
      .string()
      .describe('Pass as canvas_id to the dataframe tools and to later staging calls.'),
    tables: z
      .array(
        z
          .object({
            name: z.string().describe('Name to use in SQL.'),
            kind: z.enum(['table', 'view']).describe('A stored table, or a view over one.'),
            rows: z.number().int().describe('Row count.'),
            description: z.string().describe('What one row holds.'),
          })
          .describe('One table.'),
      )
      .describe('Tables this call staged.'),
    replaced: z
      .array(z.string())
      .describe('Tables of the same name from an earlier call that these replaced.'),
    expiresAt: z.string().describe('When the canvas expires unless it is used again, in UTC.'),
    next: z.string().describe('The next call to make.'),
  })
  .describe('SQL tables staged on a canvas.');

export function renderStaged(staged: Staged | undefined): string {
  if (!staged) return '';
  const { canvasId, tables, replaced, expiresAt, next } = staged;
  const rows = tables.map(({ name, kind, rows, description }) => [name, kind, rows, description]);
  return blocks(
    `**Staged on canvas** ${code(canvasId)}, which expires ${inline(expiresAt)} unless it is used again.`,
    table(['Table', 'Kind', 'Rows', 'Description'], rows),
    replaced.length > 0 ? `Replaced: ${replaced.map(code).join(', ')}` : '',
    inline(next),
  );
}

// --- Processing notes

export const dataProcessingField = z
  .array(
    z
      .object({
        lines: z.array(z.string()).describe("The note's lines, as the submitter wrote them."),
        sampleCount: z.number().int().describe('Samples that carry this note.'),
      })
      .describe('One distinct note.'),
  )
  .describe("The submitter's data processing notes, the most common first.");

export function renderDataProcessing(notes: readonly ProcessingNote[]): string {
  const rendered = notes.map(({ lines, sampleCount }) =>
    blocks(
      `**Data processing**, ${sampleCount} ${sampleCount === 1 ? 'sample' : 'samples'}`,
      lines.map((line) => `> - ${inline(line).replaceAll('\n', '\n>   ')}`).join('\n'),
    ),
  );
  return blocks(...rendered);
}

// --- Attribute summaries

/** `AttributeSummary` as the study tool returns it. */
export const attributeSummaryField = z
  .object({
    key: z.string().describe('Name to use in where and group_by.'),
    name: z.string().describe("The submitter's most common spelling."),
    kind: z
      .enum(['characteristic', 'field', 'curated'])
      .describe(
        'characteristic: written by the submitter. field: a standard sample field. curated: a grouping by GEO staff.',
      ),
    channel: z
      .union([z.literal(1), z.literal(2)])
      .optional()
      .describe('Array channel, in a two-channel study.'),
    spellings: z.array(z.string()).optional().describe('Other spellings of the name.'),
    samplesWith: z.number().int().describe('Samples that have a value.'),
    varies: z
      .boolean()
      .describe('Whether it separates the samples: two values, or some without one.'),
    distinct: z.number().int().describe('Number of distinct values.'),
    numeric: z
      .object({
        min: z.number().describe('Lowest number.'),
        max: z.number().describe('Highest number.'),
        unit: z
          .string()
          .optional()
          .describe('The unit every number is written with, such as years.'),
        missing: z
          .number()
          .int()
          .describe(
            'Samples of samplesWith whose value says that there is none, such as NA or unknown.',
          ),
      })
      .optional()
      .describe(
        'What the values span, over all samples of samplesWith and not only the values listed. Present when every value is a number, alone or each with the same unit, or says that there is none. Codes and IDs written as numbers have a span too.',
      ),
    values: z
      .array(
        z
          .object({
            value: z.string().describe('Value as written.'),
            count: z.number().int().describe('Samples with it.'),
          })
          .describe('One value.'),
      )
      .describe('Values, the most common first.'),
    valuesOmitted: z.number().int().describe('Distinct values left out by value_limit.'),
  })
  .describe('One sample attribute.');

/** The same, with the SQL column, as the sample-sheet tool returns it. */
export const attributeSummaryWithColumnField = attributeSummaryField
  .extend({ column: z.string().describe("The attribute's column in the staged samples table.") })
  .describe('One sample attribute.');

type AttributeSummaryOutput = z.infer<typeof attributeSummaryField> & {
  column?: string | undefined;
};

function spanFacts({
  min,
  max,
  unit,
  missing,
}: NonNullable<AttributeSummaryOutput['numeric']>): string[] {
  return [
    `numbers from ${min} to ${max}${unit === undefined ? '' : ` ${inline(unit)}`}`,
    `samples marked as having no value: ${missing}`,
  ];
}

export function renderAttributes(attributes: readonly AttributeSummaryOutput[]): string {
  if (attributes.length === 0) return '';
  const items = attributes.map((attribute) => {
    const facts = [
      `name ${inline(attribute.name)}`,
      attribute.kind,
      ...(attribute.channel ? [`channel ${attribute.channel}`] : []),
      `samples with a value: ${attribute.samplesWith}`,
      `varies: ${attribute.varies}`,
      `distinct values: ${attribute.distinct}`,
      `values left out: ${attribute.valuesOmitted}`,
      ...(attribute.numeric ? spanFacts(attribute.numeric) : []),
      ...(attribute.column ? [`column ${code(attribute.column)}`] : []),
    ];
    return [
      // Commas, since a semicolon after a value ending in `&amp` would complete an entity.
      `- ${copyable(attribute.key)} (${facts.join(', ')})`,
      ...(attribute.spellings ?? []).map((name) => `  - also written ${indented(inline(name))}`),
      ...attribute.values.map(({ value, count }) => `  - ${indented(copyable(value))}: ${count}`),
    ].join('\n');
  });
  return `**Sample attributes**\n\n${items.join('\n')}`;
}

/** Markdown inside a nested list item, its later lines indented to stay there. */
export function indented(rendered: string): string {
  return rendered.replaceAll('\n', '\n    ');
}

// --- Files

/** `RemoteFile`. A tool that says more about a file extends it. */
export const remoteFileField = z
  .object({
    name: z.string().describe('File name.'),
    type: z
      .string()
      .describe('Upper-cased extension without the compression suffix, such as CSV or H5AD.'),
    level: z
      .enum(['study', 'sample'])
      .describe('Whether it belongs to the study or to one sample.'),
    origin: z.enum(['submitter', 'ncbi']).describe('Who made it.'),
    gsm: z.string().optional().describe('The sample it belongs to.'),
    sizeBytes: z.number().optional().describe('Size in bytes, as stored.'),
    sizeIsRounded: z
      .boolean()
      .optional()
      .describe('true when sizeBytes comes from a listing that rounds sizes.'),
    date: z.string().optional().describe('Date of the file, YYYY-MM-DD.'),
    url: z.string().optional().describe('Download URL. Absent for a file only its archive holds.'),
    inArchive: z.string().optional().describe('The archive that holds a file with no URL.'),
  })
  .describe('One file.');

/** A table of files, with a tool's own columns after the shared ones. */
export function renderFiles<F extends RemoteFileOutput>(
  files: readonly F[],
  extraColumns: readonly { header: string; value: (file: F) => Cell }[] = [],
): string {
  const headers = ['File', 'Type', 'Level', 'Origin', 'Sample', 'Bytes', 'Date', 'In archive'];
  const rows = files.map((file): Cell[] => [
    file.url ? link(file.name, file.url) : file.name,
    file.type,
    file.level,
    file.origin,
    file.gsm,
    file.sizeIsRounded ? `${file.sizeBytes} (rounded)` : file.sizeBytes,
    file.date,
    file.inArchive,
    ...extraColumns.map(({ value }) => value(file)),
  ]);
  return table([...headers, ...extraColumns.map(({ header }) => header)], rows);
}

type RemoteFileOutput = z.infer<typeof remoteFileField>;

export const fileTypeTotalsField = z
  .array(
    z
      .object({
        type: z.string().describe('File type.'),
        count: z.number().int().describe('Files of the type.'),
        totalBytes: z
          .number()
          .optional()
          .describe('Their sizes added up. Absent when any size is unknown.'),
      })
      .describe('One type.'),
  )
  .describe('Files counted by type.');

export type FileTypeTotal = z.infer<typeof fileTypeTotalsField>[number];

/** Counts files by type, the most files first. */
export function totalFileTypes(
  files: readonly Pick<RemoteFile, 'type' | 'sizeBytes'>[],
): FileTypeTotal[] {
  return Array.from(
    Map.groupBy(files, ({ type }) => type),
    ([type, group]): FileTypeTotal => {
      const known = group.flatMap(({ sizeBytes }) => sizeBytes ?? []);
      const totalBytes = known.reduce((sum, size) => sum + size, 0);
      return { type, count: group.length, ...(known.length === group.length && { totalBytes }) };
    },
  ).sort((a, b) => b.count - a.count || (a.type < b.type ? -1 : 1));
}

export function renderFileTypeTotals(totals: readonly FileTypeTotal[]): string {
  return table(
    ['Type', 'Files', 'Bytes'],
    totals.map(({ type, count, totalBytes }) => [type, count, totalBytes]),
  );
}
