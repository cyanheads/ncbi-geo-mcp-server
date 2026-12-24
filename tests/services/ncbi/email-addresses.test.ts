/**
 * @fileoverview Tests for taking email addresses out of record prose.
 * @module tests/services/ncbi/email-addresses.test
 */

import { describe, expect, it } from 'vitest';
import { removeEmails } from '@/services/ncbi/email-addresses.js';

describe('removeEmails', () => {
  it.each([
    ['Contact ada.b@example.org.', 'Contact [email removed].'],
    ['<ada@mail.example.co.uk>', '<[email removed]>'],
    ['ada+geo@example.org, grace_s@example.org', '[email removed], [email removed]'],
    ['mailto:ada@example.org?subject=x', 'mailto:[email removed]?subject=x'],
    ['Schreib an jörg@bücher.example', 'Schreib an [email removed]'],
    ['ADA@EXAMPLE.ORG', '[email removed]'],
    ['50%_a+b-c.d@x-1.example', '[email removed]'],
    ['李雷@例子.公司, 𝒶da@example.org', '[email removed], [email removed]'],
    // The same names with each accent as a character of its own, as macOS writes them.
    ['Schreib an jo\u0308rg@bu\u0308cher.example', 'Schreib an [email removed]'],
    ['jose\u0301@example.org', '[email removed]'],
    // Dots that part no words are left where they are.
    ['..ada..b@example.org..', '..ada..[email removed]..'],
    ['ada@example.org.', '[email removed].'],
    // One address ends where the next begins.
    ['ada@example.org@example.net', '[email removed]@example.net'],
    ['a@b.co_x@d.org a@b@c.org', '[email removed][email removed] a@[email removed]'],
    ['@ ada@example.org @', '@ [email removed] @'],
    ['ada@example.org', '[email removed]'],
  ])('replaces the address in %j', (text, expected) => {
    expect(removeEmails(text)).toBe(expected);
  });

  it.each([
    'reads were kept @ q>30',
    'cells were seeded at 5@37C',
    'CD4@high and CD8@low',
    'user@localhost',
    'no address here',
    '',
    '@',
    '@@.@',
    'a.@example.org',
    'a@.example.org',
    'a@b..org',
    'a@b.',
    // Half of a character, which is no letter.
    '\ud835@example.org',
  ])('leaves %j as it is', (text) => {
    expect(removeEmails(text)).toBe(text);
  });

  it.each(['ACGT', 'a.', '𝒶', '%+'])('finds an address after a very long run of %s', (unit) => {
    const run = unit.repeat(1_000_000 / unit.length);
    expect(removeEmails(`${run} ada@example.org`)).toBe(`${run} [email removed]`);
    expect(removeEmails(`${run}@ ada@example.org`)).toBe(`${run}@ [email removed]`);
    expect(removeEmails(`ada@example.org ${run}`)).toBe(`[email removed] ${run}`);
  });

  it('takes a very long address whole', () => {
    expect(removeEmails(`<${'a'.repeat(1_000_000)}@${'b.'.repeat(500_000)}org>`)).toBe(
      '<[email removed]>',
    );
  });

  it('finds each of very many', () => {
    expect(removeEmails('a@b.org '.repeat(200_000))).toBe('[email removed] '.repeat(200_000));
    expect(removeEmails('a@'.repeat(500_000))).toBe('a@'.repeat(500_000));
  });
});
