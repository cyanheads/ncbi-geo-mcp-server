/**
 * @fileoverview The `content[]` text of `ncbigeo_get_samples`: one table with a column for each attribute, and once for all what every row shares.
 * @module mcp-server/tools/sample-format
 */

import { fileLink } from './file-link.js';
import type { SampleRow, SamplesOutput } from './sample-rows.js';
import { renderRuns, runsCell } from './sample-runs.js';
import {
  blocks,
  type Cell,
  codeCell,
  renderAttributes,
  renderCell,
  renderDataProcessing,
  renderGaps,
  renderPage,
  renderStaged,
  table,
} from './shared-output.js';
import { cell, quoted } from './submitter-text.js';

/** One column of the sheet. `value` gives encoded Markdown for a table cell, and nothing where a sample has none. */
interface Column {
  header: Cell;
  value(row: SampleRow): string | undefined;
}

const CHANNELS = [1, 2] as const;
const CHANNEL_FIELDS = [
  { field: 'source', header: 'Source' },
  { field: 'organism', header: 'Organism' },
  { field: 'taxId', header: 'Taxonomy ID' },
  { field: 'label', header: 'Label' },
  { field: 'molecule', header: 'Molecule' },
] as const;
const LIBRARY_FIELDS = [
  { field: 'strategy', header: 'Library strategy' },
  { field: 'source', header: 'Library source' },
  { field: 'selection', header: 'Library selection' },
  { field: 'instrument', header: 'Instrument' },
] as const;

/** An empty list, in italics to set it apart from a value that reads `none`. */
const NONE = '_none_';

/** Several values in one cell, a line for each. */
const lines = (values: readonly string[]) => values.map(cell).join('<br>') || NONE;

const encoded = (value: string | number | undefined) =>
  value === undefined ? undefined : cell(String(value));

const list = (values: readonly string[]) => values.join(', ') || 'none';

export function renderSamples(output: SamplesOutput): string {
  const { studies, sampleCount, matched, twoChannel, samples, attributes } = output;
  const { dataProcessing, sources, unavailable, deferred, offset, nextOffset } = output;
  const { staged, gaps, dataNotice } = output;
  const read = sources
    .map(
      ({ study, from, fileDate }) => `${from} of ${study}${fileDate ? ` dated ${fileDate}` : ''}`,
    )
    .join(', ');
  return blocks(
    dataNotice,
    [
      `- Studies: ${list(studies)}`,
      `- Samples read: ${sampleCount}. Matched: ${matched}.`,
      `- Two channels: ${twoChannel}`,
      `- Read from: ${read || 'nothing'}`,
      `- Unavailable samples: ${unavailable.length}. Deferred samples: ${list(deferred)}.`,
    ].join('\n'),
    renderPage('matched samples', { total: matched, shown: samples.length, offset, nextOffset }),
    renderRows(output),
    renderRuns(samples),
    renderProtocols(samples),
    ...(dataProcessing ?? []).map((note, place) =>
      blocks(`Data processing note ${place + 1}`, renderDataProcessing([note])),
    ),
    dataProcessing?.length === 0 ? 'Data processing: the submitter gave no notes.' : '',
    renderAttributes(attributes),
    unavailable.length > 0 ? '**Unavailable samples**' : '',
    table(
      ['Sample', 'State', 'Date'],
      unavailable.map(({ gsm, state, date }) => [gsm, state, date]),
    ),
    renderStaged(staged),
    renderGaps(gaps),
  );
}

/** The page of the sheet. A column with the same value in every row is one line above the table. */
function renderRows(output: SamplesOutput): string {
  const { samples } = output;
  if (samples.length === 0) return '';
  const used = columnsOf(output)
    .map(({ header, value }) => ({ header, cells: samples.map(value) }))
    .filter(({ cells }) => cells.some((text) => text !== undefined));
  const isShared = ({ cells }: (typeof used)[number]) => cells.every((text) => text === cells[0]);
  const shared = used.filter(isShared);
  const own = used.filter((column) => !isShared(column));
  return blocks(
    shared.length > 0
      ? `**Same in every sample shown**\n\n${shared.map(({ header, cells: [text] }) => `- ${renderCell(header)}: ${text}`).join('\n')}`
      : '',
    table(
      ['Sample', 'Title', ...own.map(({ header }) => header)],
      samples.map(({ gsm, title }, place) => [
        gsm,
        title,
        ...own.map(({ cells }) => {
          const markdown = cells[place];
          return markdown === undefined ? undefined : { markdown };
        }),
      ]),
    ),
    own.some(({ cells }) => cells.includes(undefined))
      ? 'An empty cell means that the record gives no value.'
      : '',
  );
}

function columnsOf({ attributes, dataProcessing = [], samples, twoChannel }: SamplesOutput) {
  const keys = new Set([
    ...attributes.map(({ key }) => key),
    ...samples.flatMap((row) => row.attributes.map(({ key }) => key)),
  ]);
  // A field that varies is an attribute too, and one column is enough for it.
  const fields = new Set(
    attributes
      .filter(({ kind }) => kind === 'field')
      .map(({ name, channel = 1 }) => `${name} ${channel}`),
  );
  const isNew = (field: string, channel = 1) => !fields.has(`${field} ${channel}`);

  const byKey = new Map(
    samples.map((row) => [row, new Map(row.attributes.map(({ key, value }) => [key, value]))]),
  );
  const notes = new Map(
    dataProcessing.map((note, place) => [note.lines.join('\n'), `note ${place + 1}`]),
  );

  const columns: Column[] = [
    ...[...keys].map(
      (key): Column => ({
        header: codeCell(key),
        value: (row) => encoded(byKey.get(row)?.get(key)),
      }),
    ),
    ...CHANNELS.flatMap((number) =>
      CHANNEL_FIELDS.filter(({ field }) => isNew(field, number)).map(
        ({ field, header }): Column => ({
          header: twoChannel ? `${header}, channel ${number}` : header,
          value: ({ channels }) =>
            encoded(channels.find(({ channel }) => channel === number)?.[field]),
        }),
      ),
    ),
    ...LIBRARY_FIELDS.map(
      ({ field, header }): Column => ({
        header,
        value: ({ library }) => encoded(library?.[field]),
      }),
    ),
    ...(isNew('platform')
      ? [{ header: 'Platform', value: ({ platform }: SampleRow) => cell(platform) }]
      : []),
    { header: 'Studies', value: ({ studies }) => encoded(studies.join(', ') || undefined) },
    { header: 'Description', value: ({ description }) => lines(description) },
    {
      header: 'Data processing',
      value: ({ processing }) =>
        processing && (notes.get(processing.join('\n')) ?? lines(processing)),
    },
    {
      header: 'Files',
      value: ({ files }) => files && (files.map(fileLink).join('<br>') || NONE),
    },
    { header: 'SRA experiment', value: ({ identifiers }) => encoded(identifiers?.srx) },
    { header: 'SRA runs', value: runsCell },
    { header: 'BioSample', value: ({ identifiers }) => encoded(identifiers?.biosample) },
    {
      header: 'Relations',
      value: ({ identifiers }) => identifiers && lines(identifiers.relations),
    },
  ];
  return columns;
}

/** Each distinct protocol once, with the rows it holds for: most studies give all samples the same text. */
function renderProtocols(samples: readonly SampleRow[]): string {
  const texts = new Map<string, { gsms: string[]; label: string; text: string }>();
  for (const { gsm, protocols = [] } of samples) {
    for (const { name, channel, text } of protocols) {
      const label = `${name} protocol${channel ? `, channel ${channel}` : ''}`;
      const id = JSON.stringify([label, text]);
      const known = texts.get(id) ?? { label, text, gsms: [] };
      known.gsms.push(gsm);
      texts.set(id, known);
    }
  }
  if (texts.size === 0) {
    return samples.some(({ protocols }) => protocols) ? 'Protocols: the submitter gave none.' : '';
  }
  return blocks(
    ...[...texts.values()].map(({ label, text, gsms }) => {
      const holders = gsms.length === samples.length ? 'every sample shown' : gsms.join(', ');
      return blocks(`**${cell(label)}**, ${holders}`, quoted(text));
    }),
  );
}
