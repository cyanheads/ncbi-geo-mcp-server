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
  ])('replaces the address in %j', (text, expected) => {
    expect(removeEmails(text)).toBe(expected);
  });

  it.each([
    'reads were kept @ q>30',
    'cells were seeded at 5@37C',
    'CD4@high and CD8@low',
    'user@localhost',
    'no address here',
  ])('leaves %j as it is', (text) => {
    expect(removeEmails(text)).toBe(text);
  });
});
