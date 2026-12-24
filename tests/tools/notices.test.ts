/**
 * @fileoverview Tests for the notice of a call: collected in parts, written once, and read back whole.
 * @module tests/tools/notices.test
 */

import { expect, it, vi } from 'vitest';
import { Notices, noticeTrailer } from '@/mcp-server/tools/notices.js';
import { ODD_TEXTS, textOf, toHtml } from '../helpers/markdown.js';

it('writes all parts as one notice, in the order they were added', () => {
  const notices = new Notices();
  notices.add('First.');
  notices.add('Second.');
  const notice = vi.fn();
  notices.write({ enrich: { notice } });
  expect(notice.mock.calls).toEqual([['First. Second.']]);
});

it('writes nothing when there is nothing to say', () => {
  const notice = vi.fn();
  new Notices().write({ enrich: { notice } });
  expect(notice).not.toHaveBeenCalled();
});

it("reads back from content[] as it is in structuredContent, with submitters' text in it", () => {
  const notices = ODD_TEXTS.map((text) => `No sample has "${text}".`);
  const pages = toHtml(notices.map((notice) => noticeTrailer.notice.render(notice)));
  expect(pages.map((page) => textOf(page, 'p').join('\n\n'))).toEqual(notices);
  for (const page of pages) expect(page).toMatch(/^<blockquote>[\s\S]*<\/blockquote>\s*$/);
});
