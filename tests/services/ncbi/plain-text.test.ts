/**
 * @fileoverview Pasted text in plain characters.
 * @module tests/services/ncbi/plain-text.test
 */

import { describe, expect, it } from 'vitest';
import { looseText, plainText, spellGreek } from '@/services/ncbi/plain-text.js';

const char = String.fromCodePoint;

describe('plainText', () => {
  it.each([
    ['curly double quotes', '“lung”', '"lung"'],
    ['a curly apostrophe', 'Crohn’s', "Crohn's"],
    ['a prime', 'HSP70B′', "HSP70B'"],
    ['an en dash', 'HLA–A', 'HLA-A'],
    ['a minus sign', 'KO −/−', 'KO -/-'],
    ['a no-break space', `T${char(0xa0)}cell`, 'T cell'],
    ['line breaks and tabs', ' T\r\n\tcell ', 'T cell'],
    ['a zero-width space and a byte-order mark', `${char(0xfeff)}TP${char(0x200b)}53`, 'TP53'],
    ['full-width letters', 'ＴＰ５３', 'TP53'],
    ['a superscript', 'CD4⁺', 'CD4+'],
    ['a charge', 'Fe³⁺ and SO₄²⁻', 'Fe3+ and SO42-'],
    ['a power', '10⁶ and 10⁻³', '10^6 and 10^-3'],
    ['a decomposed accent', `Sjo${char(0x308)}gren`, 'Sjögren'],
  ])('puts back %s', (_what, typed, plain) => {
    expect(plainText(typed)).toBe(plain);
  });

  it('keeps the micro sign and the Greek letter apart, since Entrez reads them as two words', () => {
    const [micro, mu] = [char(0xb5), char(0x3bc)];
    expect(plainText(`5 ${micro}M ${mu}`)).toBe(`5 ${micro}M ${mu}`);
  });

  it('leaves other scripts and signs as they are', () => {
    expect(plainText('TNF-α, 肺 & c.123A>G')).toBe('TNF-α, 肺 & c.123A>G');
  });
});

describe('spellGreek', () => {
  it.each([
    ['TNF-α', 'TNF-alpha'],
    ['PPARγ', 'PPARgamma'],
    ['NF-κB', 'NF-kappaB'],
    ['Δ133p53', 'delta133p53'],
    ['ς', 'sigma'],
    ['TP53', 'TP53'],
  ])('writes %s as %s', (name, spelled) => {
    expect(spellGreek(name)).toBe(spelled);
  });
});

describe('looseText', () => {
  it('sets letter case and spacing aside as well', () => {
    expect(looseText('  HLA–A ')).toBe('hla-a');
    expect(looseText(' Gene Name')).toBe('gene name');
    expect(looseText('Gene  Name')).toBe('gene name');
    expect(looseText('Gène  Name')).toBe('gène name');
  });

  it('takes the micro sign and the Greek letter for one, since they look the same', () => {
    expect(looseText(`5 ${char(0xb5)}M`)).toBe(looseText(`5 ${char(0x3bc)}M`));
  });
});
