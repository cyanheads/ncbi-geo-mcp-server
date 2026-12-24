/**
 * @fileoverview Tests that submitter text in `content[]` reads back as the value it was, whatever it holds.
 * @module tests/tools/submitter-text.test
 */

import { describe, expect, it } from 'vitest';
import { cell, inline, quoted } from '@/mcp-server/tools/submitter-text.js';
import { ODD_TEXTS, textOf, toHtml } from '../helpers/markdown.js';

/** Reads every odd text back from the place `wrap` puts it in. */
function readBack(
  encode: (text: string) => string,
  wrap: (encoded: string) => string,
  tag: string,
): Map<string, string | undefined> {
  const pages = toHtml(ODD_TEXTS.map((text) => wrap(encode(text))));
  return new Map(ODD_TEXTS.map((text, index) => [text, textOf(pages[index] ?? '', tag)[0]]));
}

const asWritten = new Map(ODD_TEXTS.map((text) => [text, text]));

describe('inline', () => {
  it.each([
    ['a paragraph, after a label', (text: string) => `Title: ${text}`, 'p', 'Title: '],
    ['a list item, between other text', (text: string) => `- key ${text} (3)`, 'li', 'key '],
  ])('reads back in %s', (_where, wrap, tag, before) => {
    const read = readBack(inline, wrap, tag);
    for (const text of ODD_TEXTS) {
      // Of a label with nothing after it, a paragraph drops the space at the end.
      const value = read.get(text)?.replace(/ \(3\)$/, '');
      expect(value).toBe(text === '' && tag === 'p' ? before.trimEnd() : `${before}${text}`);
    }
  });

  it('reads back as a paragraph of its own', () => {
    const read = readBack(inline, (text) => text, 'p');
    // Nothing is no paragraph.
    expect(read.get('')).toBeUndefined();
    expect(new Map(read).set('', '')).toEqual(asWritten);
  });

  it('leaves ordinary text as it is', () => {
    const plain = 'TNF-α <5% of cell_type, p = 0.05 (n=3); C# & R';
    expect(inline(plain)).toBe(plain);
  });
});

describe('cell', () => {
  it.each([
    ['a table cell', (text: string) => `| a | b |\n|---|---|\n| ${text} | x |\n`, 'td'],
    ['a table header', (text: string) => `| ${text} | b |\n|---|---|\n| 1 | 2 |\n`, 'th'],
  ])('reads back in %s, and keeps to one line', (_where, wrap, tag) => {
    expect(readBack(cell, wrap, tag)).toEqual(asWritten);
    for (const text of ODD_TEXTS) expect(cell(text)).not.toMatch(/[\r\n]/);
  });

  it('reads back in a heading', () => {
    expect(readBack(cell, (text) => `## ${text}\n\nMore.`, 'h2')).toEqual(asWritten);
  });
});

describe('quoted', () => {
  it('keeps every line of the text inside the quote', () => {
    const pages = toHtml(ODD_TEXTS.map((text) => `${quoted(text)}\n\nAfter.`));
    for (const [index, text] of ODD_TEXTS.entries()) {
      const [inside = '', after = ''] = (pages[index] ?? '').split('</blockquote>');
      expect(textOf(inside, 'p').join('\n\n')).toBe(text);
      expect(textOf(after, 'p')).toEqual(['After.']);
    }
  });
});
