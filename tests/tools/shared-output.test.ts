/**
 * @fileoverview Tests for the parts several tools return: that each renderer says all its schema has, and that a client reads the same values back.
 * @module tests/tools/shared-output.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import {
  attributeSummaryField,
  attributeSummaryWithColumnField,
  blocks,
  code,
  codeCell,
  copyable,
  dataProcessingField,
  fileTypeTotalsField,
  gapsField,
  indented,
  link,
  nextOffset,
  pageFields,
  remoteFileField,
  renderAttributes,
  renderCell,
  renderDataProcessing,
  renderFiles,
  renderFileTypeTotals,
  renderGaps,
  renderPage,
  renderStaged,
  stagedField,
  table,
  totalFileTypes,
} from '@/mcp-server/tools/shared-output.js';
import { ODD_TEXTS, textOf, toHtml } from '../helpers/markdown.js';

const html = (markdown: string) => toHtml([markdown])[0] ?? '';

describe('blocks', () => {
  it('puts a blank line between parts and leaves out the empty ones', () => {
    expect(blocks('a', '', 'b\nc', '')).toBe('a\n\nb\nc');
    expect(blocks('', '')).toBe('');
  });
});

describe('table', () => {
  it('reads back every header and cell', () => {
    const headers = ODD_TEXTS.slice(1, 20);
    const half = Math.ceil(ODD_TEXTS.length / 2);
    const rows = ODD_TEXTS.slice(0, half).map((text, index) => [
      text,
      ODD_TEXTS[half + index] ?? '',
    ]);
    const [head = '', body = ''] = toHtml([
      table(headers, [headers.map(() => 'x')]),
      table(['a', 'b'], rows),
    ]);
    expect(textOf(head, 'th')).toEqual(headers);
    expect(textOf(body, 'td')).toEqual(rows.flat());
  });

  it('tells zero and false from nothing', () => {
    expect(textOf(html(table(['a', 'b', 'c', 'd'], [[0, false, undefined, '']])), 'td')).toEqual([
      '0',
      'false',
      '',
      '',
    ]);
  });

  it('is nothing without rows', () => {
    expect(table(['a'], [])).toBe('');
  });
});

describe('renderCell', () => {
  it('encodes values, and leaves alone what is Markdown already', () => {
    expect(renderCell('a|b')).toBe('a\\|b');
    expect(renderCell({ markdown: '`a\\|b`' })).toBe('`a\\|b`');
    expect(renderCell(1.5)).toBe('1.5');
    expect(renderCell(undefined)).toBe('');
    expect(renderCell('')).toBe('');
  });
});

describe('link', () => {
  const FILE = 'https://ftp.ncbi.nlm.nih.gov/geo/series/GSEnnn/GSE1/suppl/';

  it('keeps the label and the address, in a cell and in a line of text', () => {
    const labels = ODD_TEXTS.filter((text) => text !== '');
    const linked = labels.map((label) => link(label, `${FILE}a_b%20(1)%7C|2.txt`));
    const pages = toHtml([
      table(
        ['File'],
        linked.map((each) => [each]),
      ),
      ...linked.map(({ markdown }) => `File: ${markdown}`),
    ]);
    expect(textOf(pages[0] ?? '', 'td')).toEqual(labels);
    expect(pages.slice(1).flatMap((page) => textOf(page, 'p'))).toEqual(
      labels.map((label) => `File: ${label}`),
    );
    for (const page of pages) {
      const [, address] = /<a href="([^"]*)"/.exec(page) ?? [];
      expect(address).toMatch(/a_b%20\(1\)%7C(?:\||%7C)2\.txt$/);
    }
  });

  it('writes out an address that is no web address', () => {
    const { markdown } = link('x', 'javascript:alert(1)');
    expect(html(markdown)).not.toContain('<a');
    expect(textOf(html(markdown), 'p')).toEqual(['x (javascript:alert(1))']);
  });
});

describe('text to copy', () => {
  const plain = [
    'fibrosis stage',
    'ch2:cell_type',
    'a|b',
    'one ` tick',
    '``',
    'C:\\x',
    '<b>',
    '&amp;',
  ];

  it('is in code, character for character, wherever code can hold it', () => {
    for (const text of plain) expect(copyable(text)).toContain(text);
    expect(copyable('cell_type')).toBe('`cell_type`');
    expect(code('abcdefghij')).toBe('`abcdefghij`');
  });

  it('reads back whatever it holds, in a paragraph and in a nested list', () => {
    const pages = toHtml([
      ...ODD_TEXTS.map((text) => `Key ${copyable(text)} (3)`),
      ...ODD_TEXTS.map((text) => `- key\n  - ${indented(copyable(text))}: 3\n- next`),
    ]);
    for (const [index, text] of ODD_TEXTS.entries()) {
      expect(textOf(pages[index] ?? '', 'p')).toEqual([`Key ${text} (3)`]);
      const nested = pages[ODD_TEXTS.length + index] ?? '';
      const inner = nested.slice(nested.indexOf('<ul>', 5), nested.indexOf('</ul>'));
      expect(textOf(inner, 'li')).toEqual([`${text}: 3`]);
      expect(nested).toMatch(/<li>next<\/li>/);
    }
  });

  it('reads back from a table cell', () => {
    const texts = ODD_TEXTS.filter((text) => text !== 'a\\|b');
    const page = html(
      table(
        ['Key', 'n'],
        texts.map((text) => [codeCell(text), 3]),
      ),
    );
    expect(textOf(page, 'td')).toEqual(texts.flatMap((text) => [text, '3']));
  });

  it('reads back a backslash before a pipe from a table cell', () => {
    expect(textOf(html(table(['Key', 'n'], [[codeCell('a\\|b'), 3]])), 'td')).toEqual([
      'a\\|b',
      '3',
    ]);
  });
});

describe('pages', () => {
  it('gives the offset of the next page, and none on the last', () => {
    expect(nextOffset(0, 25, 60)).toEqual({ nextOffset: 25 });
    expect(nextOffset(50, 10, 60)).toEqual({});
    expect(nextOffset(25, 25, 50)).toEqual({});
    expect(nextOffset(100, 0, 60)).toEqual({});
    expect(nextOffset(0, 0, 0)).toEqual({});
  });

  it('says where a page stands', () => {
    const { offset, nextOffset: next } = z.object(pageFields).parse({ offset: 25, nextOffset: 50 });
    expect(renderPage('samples', { total: 60, shown: 25, offset, nextOffset: next })).toBe(
      'Showing 25 of 60 samples, from offset 25. Next page: offset 50.',
    );
    expect(renderPage('samples', { total: 0, shown: 0, offset: 0 })).toBe(
      'Showing 0 of 0 samples, from offset 0.',
    );
  });
});

describe('renderGaps', () => {
  it('names each missing part and why, and is nothing when the answer is whole', () => {
    const gaps = gapsField.parse([
      {
        part: 'NCBI counts: GSE1_raw_counts_NCBI.tsv.gz',
        reason: "NCBI's file server did not answer.",
      },
      { part: 'a *b*', reason: 'line one\nline two' },
    ]);
    expect(textOf(html(renderGaps(gaps)), 'li')).toEqual(
      gaps.map(({ part, reason }) => `${part}: ${reason}`),
    );
    expect(renderGaps([])).toBe('');
  });
});

describe('renderStaged', () => {
  const staged = stagedField.parse({
    canvasId: 'abc_DEF-12',
    tables: [
      {
        name: 'gse1_tpm_wide',
        kind: 'table',
        rows: 0,
        description: 'One row per feature | "a /// b".',
      },
      { name: 'gse1_tpm', kind: 'view', rows: 12, description: 'One row per value.' },
    ],
    replaced: ['gse1_tpm_wide', 'gse1_tpm'],
    expiresAt: '2026-10-06T12:00:00.000Z',
    next: 'Call ncbigeo_dataframe_describe with canvas_id abc_DEF-12 for columns, then ncbigeo_dataframe_query.',
  });

  it('says everything the output holds', () => {
    const page = html(renderStaged(staged));
    expect(textOf(page, 'td')).toEqual(
      staged.tables.flatMap(({ name, kind, rows, description }) => [
        name,
        kind,
        String(rows),
        description,
      ]),
    );
    const [canvas, replaced, next] = textOf(page.replaceAll(/<\/?strong>/g, ''), 'p');
    expect(canvas).toContain('abc_DEF-12');
    expect(canvas).toContain('2026-10-06T12:00:00.000Z');
    expect(replaced).toBe('Replaced: gse1_tpm_wide, gse1_tpm');
    expect(next).toBe(staged.next);
  });

  it('has no line on replaced tables when there are none, and is nothing without a stage', () => {
    expect(renderStaged({ ...staged, replaced: [] })).not.toContain('Replaced');
    expect(renderStaged(undefined)).toBe('');
  });
});

describe('renderDataProcessing', () => {
  it('quotes every line of every note, and counts its samples', () => {
    const lines = ODD_TEXTS.filter((text) => text !== '');
    const notes = dataProcessingField.parse([
      { lines, sampleCount: 12 },
      { lines: ['Assembly: GRCh38'], sampleCount: 1 },
    ]);
    const page = html(renderDataProcessing(notes));
    expect(textOf(page, 'li')).toEqual([...lines, 'Assembly: GRCh38']);
    expect(page.match(/<blockquote>/g)).toHaveLength(2);
    expect(page).toContain(', 12 samples');
    expect(page).toContain(', 1 sample<');
    expect(renderDataProcessing([])).toBe('');
  });
});

describe('renderAttributes', () => {
  /** The items of the outer list, each with the items of the list inside it. */
  const itemsOf = (markdown: string) => {
    const [, list = ''] = /<ul>\n([\s\S]*)<\/ul>/.exec(html(markdown)) ?? [];
    const items = list.matchAll(/<li>([\s\S]*?)<ul>\n([\s\S]*?)<\/ul>\n<\/li>/g);
    return Array.from(items, ([, first, inner = '']) => ({
      first: textOf(`<li>${first}</li>`, 'li')[0]?.trimEnd(),
      inner: textOf(inner, 'li'),
    }));
  };

  it('says everything about an attribute, zero, false, and the other spellings included', () => {
    const attribute = attributeSummaryWithColumnField.parse({
      key: 'ch2:Cell_Type',
      name: 'Cell_Type',
      kind: 'characteristic',
      channel: 2,
      spellings: ['cell type', 'Cell*Type'],
      samplesWith: 5,
      varies: false,
      distinct: 3,
      values: [
        { value: 'T|B', count: 4 },
        { value: 'line one\nline two', count: 1 },
        { value: ' ', count: 1 },
      ],
      valuesOmitted: 0,
      column: 'ch2_cell_type',
    });
    const dose = { ...attribute, key: 'dose', name: 'dose' };
    const spanned = [
      { ...dose, numeric: { min: -0.5, max: 20, unit: '*h', missing: 0 } },
      { ...dose, numeric: { min: 0, max: 0, missing: 2 } },
    ];
    expect(itemsOf(renderAttributes(spanned)).map(({ first }) => first)).toEqual([
      expect.stringContaining(
        'values left out: 0, numbers from -0.5 to 20 *h, samples marked as having no value: 0, column',
      ),
      expect.stringContaining('numbers from 0 to 0, samples marked as having no value: 2, column'),
    ]);
    expect(itemsOf(renderAttributes([attribute]))).toEqual([
      {
        first:
          'ch2:Cell_Type (name Cell_Type, characteristic, channel 2, samples with a value: 5, varies: false, distinct values: 3, values left out: 0, column ch2_cell_type)',
        inner: [
          'also written cell type',
          'also written Cell*Type',
          'T|B: 4',
          'line one\nline two: 1',
          ' : 1',
        ],
      },
    ]);
  });

  it('reads back every key, name, and value', () => {
    const texts = ODD_TEXTS.filter((text) => text !== '');
    const page = renderAttributes(
      texts.map((text) =>
        attributeSummaryField.parse({
          key: text,
          name: text,
          kind: 'curated',
          samplesWith: 1,
          varies: true,
          distinct: 1,
          values: [{ value: text, count: 1 }],
          valuesOmitted: 2,
        }),
      ),
    );
    const items = itemsOf(page);
    expect(items).toHaveLength(texts.length);
    for (const [index, text] of texts.entries()) {
      const facts =
        'curated, samples with a value: 1, varies: true, distinct values: 1, values left out: 2';
      expect(items[index]?.first).toBe(`${text} (name ${text}, ${facts})`);
      expect(items[index]?.inner).toEqual([`${text}: 1`]);
    }
  });

  it('is nothing without attributes', () => {
    expect(renderAttributes([])).toBe('');
  });
});

describe('files', () => {
  const file = remoteFileField.parse({
    name: 'GSE1_a|b [1].csv.gz',
    type: 'CSV',
    level: 'sample',
    origin: 'submitter',
    gsm: 'GSM1',
    sizeBytes: 866_304,
    sizeIsRounded: true,
    date: '2023-12-04',
    url: 'https://ftp.ncbi.nlm.nih.gov/geo/series/GSEnnn/GSE1/suppl/GSE1_a%7Cb%20%5B1%5D.csv.gz',
  });
  const member = remoteFileField.parse({
    name: 'GSM2.cel.gz',
    type: 'CEL',
    level: 'study',
    origin: 'ncbi',
    sizeBytes: 0,
    inArchive: 'GSE1_RAW.tar',
  });

  it('lists every field, and leaves blank what is not known', () => {
    const page = html(renderFiles([file, member]));
    expect(textOf(page, 'th')).toEqual([
      'File',
      'Type',
      'Level',
      'Origin',
      'Sample',
      'Bytes',
      'Date',
      'In archive',
    ]);
    expect(textOf(page, 'td')).toEqual([
      ...[file.name, 'CSV', 'sample', 'submitter', 'GSM1', '866304 (rounded)', '2023-12-04', ''],
      ...['GSM2.cel.gz', 'CEL', 'study', 'ncbi', '', '0', '', 'GSE1_RAW.tar'],
    ]);
    expect(page).toContain(`href="${file.url}"`);
    expect(renderFiles([])).toBe('');
  });

  it("adds a tool's own columns after them", () => {
    const page = html(renderFiles([member], [{ header: 'Readable', value: () => false }]));
    expect(textOf(page, 'th').at(-1)).toBe('Readable');
    expect(textOf(page, 'td').at(-1)).toBe('false');
  });

  it('counts files by type, the most first, and adds sizes only when all are known', () => {
    const totals = totalFileTypes([
      { type: 'TXT', sizeBytes: 10 },
      { type: 'CEL', sizeBytes: 1 },
      { type: 'CEL' },
      { type: 'BED', sizeBytes: 0 },
      { type: 'TXT', sizeBytes: 5 },
      { type: 'CEL', sizeBytes: 3 },
    ]);
    expect(totals).toEqual([
      { type: 'CEL', count: 3 },
      { type: 'TXT', count: 2, totalBytes: 15 },
      { type: 'BED', count: 1, totalBytes: 0 },
    ]);
    const page = html(renderFileTypeTotals(fileTypeTotalsField.parse(totals)));
    expect(textOf(page, 'td')).toEqual(['CEL', '3', '', 'TXT', '2', '15', 'BED', '1', '0']);
    expect(renderFileTypeTotals(totalFileTypes([]))).toBe('');
  });
});
