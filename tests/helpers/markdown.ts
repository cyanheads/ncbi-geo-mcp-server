/**
 * @fileoverview Reads Markdown as a client would, to check that `content[]` gives back the value `structuredContent` has.
 *
 * ```ts
 * const [page = ''] = toHtml([`Title: ${inline(title)}`]);
 * expect(textOf(page, 'p')).toEqual([`Title: ${title}`]);
 * ```
 *
 * The parser is the one in Bun, which the project's scripts need anyway: CommonMark with GitHub's tables,
 * strikethrough, task lists, and bare links. It runs in a process of its own, since Vitest runs in Node, so read all
 * of a test's documents in one call.
 * @module tests/helpers/markdown
 */

import { execFileSync } from 'node:child_process';

const RENDER = `
  const documents = JSON.parse(await Bun.stdin.text());
  const options = { tables: true, strikethrough: true, tasklists: true, autolinks: true };
  console.log(JSON.stringify(documents.map((text) => Bun.markdown.html(text, options))));
`;

/** Each document as HTML. */
export function toHtml(documents: readonly string[]): string[] {
  const answer = execFileSync('bun', ['-e', RENDER], { input: JSON.stringify(documents) });
  return JSON.parse(answer.toString());
}

/** Tags a value may be shown with. Any other one came out of the value itself. */
const SHOWN_WITH = /<\/?(?:code|a)(?: [^>]*)?>/g;

/**
 * The text of every `tag` element, as a reader sees it, a line break as `\n`. Throws when the element holds other
 * elements than code, links, and line breaks: a value was then read as Markdown or HTML.
 */
export function textOf(html: string, tag: string): string[] {
  return Array.from(
    html.matchAll(new RegExp(`<${tag}(?: [^>]*)?>([\\s\\S]*?)</${tag}>`, 'g')),
    (found) => {
      const inner = (found[1] ?? '').replaceAll(/<br ?\/?>\n?/g, '\n').replaceAll(SHOWN_WITH, '');
      if (inner.includes('<')) throw new Error(`Read as markup: ${inner}`);
      return inner
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&quot;', '"')
        .replaceAll('&amp;', '&');
    },
  );
}

/** Texts as submitters write them and as they could, each of which some encoding gets wrong. */
export const ODD_TEXTS: readonly string[] = [
  '',
  ' ',
  '  padded  ',
  '\ttabs\tinside\t',
  `${String.fromCodePoint(0xa0)}no-break space${String.fromCodePoint(0xa0)}`,
  'cell_type_1',
  '_x_',
  '*bold* **more**',
  '~~gone~~',
  'a|b',
  '|---|---|',
  'back\\slash',
  'a\\|b',
  '\\',
  'ends with a backslash\\',
  '`code`',
  'one ` tick',
  'two `` ticks and three ```',
  '`',
  '# heading',
  'heading #',
  '1. first',
  '- item',
  '+ item',
  '[ ] to do',
  '[x] done',
  '> quote',
  '---',
  '===',
  '<b>x</b>',
  '<script>alert(1)</script>',
  '<!-- hidden -->',
  '<https://example.org>',
  'https://example.org/a_b_c?d=1&copy=2',
  '[link](https://example.org)',
  '![image](https://example.org/a.png)',
  '[ref]: https://example.org',
  'ada.example@example.org',
  '&amp;',
  '&copy; 2020',
  '&#10;',
  'AT&T; R&D',
  'p < 0.05 & fold > 2',
  '5\'-end "quoted"',
  'time: 2 h; dose: 1 µM',
  'β-actin 基因 e\u0301',
  'line one\nline two',
  'two\n\nparagraphs',
  'a list:\n- one\n- two',
  'code:\n    indented',
  'table:\na | b\n---|---\n1 | 2',
  'spaces before the break  \nnext',
  'windows\r\nline',
  'old mac\rline',
  'ends with a break\n',
  '\nstarts with one',
];
