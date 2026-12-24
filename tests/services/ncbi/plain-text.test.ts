/**
 * @fileoverview Pasted text in plain characters.
 * @module tests/services/ncbi/plain-text.test
 */

import { describe, expect, it } from 'vitest';
import {
  caselessText,
  looseFinder,
  looseText,
  placeOfName,
  plainText,
  spellGreek,
} from '@/services/ncbi/plain-text.js';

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

describe('caselessText', () => {
  it('sets letter case and spacing aside as well', () => {
    expect(caselessText('  HLA–A ')).toBe('hla-a');
    expect(caselessText(' Gene Name')).toBe('gene name');
    expect(caselessText('Gene  Name')).toBe('gene name');
    expect(caselessText('Gène  Name')).toBe('gène name');
  });

  it('takes the micro sign and the Greek letter for one, since they look the same', () => {
    expect(caselessText(`5 ${char(0xb5)}M`)).toBe(caselessText(`5 ${char(0x3bc)}M`));
  });

  it('takes either form of a small sigma for the capital', () => {
    expect(caselessText('TGFΣ1')).toBe(caselessText('TGFσ1'));
    expect(caselessText('ΟΣ')).toBe(caselessText('ος'));
  });
});

describe('looseText', () => {
  it.each([
    ['naive', 'naïve'],
    ['naive', 'NAÏVE'.normalize('NFD')],
    ['Gene name', 'Gène  Name'],
    ['Menetrier', 'Ménétrier'],
    ['Lodz', 'Lódź'],
    ['nguyen', 'Nguyễn'],
    ['istanbul', 'İstanbul'],
    ['strain C', 'ＳＴＲＡＩＮ Ç'],
    ['x bar', `x${char(0x304)} bar`],
    ['5 μM creme', `5 ${char(0xb5)}M crème`],
  ])('finds %s and %s alike', (plain, accented) => {
    expect(looseText(accented)).toBe(looseText(plain));
    expect(caselessText(accented)).not.toBe(caselessText(plain));
  });

  it.each([
    ['≠', '='],
    ['≮', '<'],
    ['≯', '>'],
    ['ガ', 'カ'],
    ['й', 'и'],
    ['ё', 'е'],
    ['ά', 'α'],
    [`1${char(0x305)}`, '1'],
    // Ø stands for none, and MØ for a macrophage beside Mo for a monocyte.
    ['MØ', 'Mo'],
    ['ł', 'l'],
    ['ß', 'ss'],
    ['æ', 'ae'],
    ['ı', 'i'],
  ])('keeps %s apart from %s', (one, other) => {
    expect(looseText(one)).not.toBe(looseText(other));
    expect(looseText(`naïve ${one}`.normalize('NFD'))).toBe(looseText(`naive ${one}`));
  });

  it('reads more marks on one letter than any script uses', () => {
    const marks = (count: number) => `${char(0x301)}${char(0x323)}`.repeat(count / 2);
    expect(looseText(`caf${marks(20_000)}e${marks(20_000)}`)).toBe('cafe');
    const [short, long] = [char(0x438), char(0x439)];
    const breves = char(0x306).repeat(39);
    expect(looseText(`${short}${char(0x306)}${breves}`)).toBe(`${long}${breves}`);
    expect(looseText(`${short}${marks(20_000)}`)).toMatch(
      new RegExp(`^${short}\\p{M}{20000}$`, 'u'),
    );
  });
});

describe('looseFinder', () => {
  it('finds a text by a part of it, whichever of the two has the accent', () => {
    for (const wanted of ['naive', 'NAÏVE', ' naïve '.normalize('NFD')]) {
      expect(looseFinder(wanted)('CD4 naïve T cells')).toBe(true);
      expect(looseFinder(wanted)('CD4 naive T cells')).toBe(true);
      expect(looseFinder(wanted)('CD4 memory T cells')).toBe(false);
    }
  });

  it.each([
    ['a zero-width space', char(0x200b)],
    ['a soft hyphen in spaces', ` ${char(0xad)} `],
    ['a combining accent', char(0x301)],
  ])('finds nothing by %s alone', (_what, wanted) => {
    expect(['naive', 'naïve', ''].filter(looseFinder(wanted))).toEqual([]);
  });
});

describe('placeOfName', () => {
  const names = ['Gene', 'Gène', 'T–cell', 'T-cell', 'Âge', 'Agé', 'Zoé  score'];

  it.each([
    ['the exact name', 'Gène', 'Gène'],
    ['the exact name', 'T-cell', 'T-cell'],
    ['a name in another letter case before one with an accent', 'gene', 'Gene'],
    ['an accent in another letter case', 'GÈNE', 'Gène'],
    ['a name typed without its accent', 'zoe score', 'Zoé  score'],
    ['a name typed with an accent it lacks', 'Zöe Score', 'Zoé  score'],
  ])('takes %s: %s', (_what, asked, found) => {
    expect(names[placeOfName(names, asked) ?? -1]).toBe(found);
  });

  it.each([
    ['fits two that differ in a dash', 't—cell'],
    ['fits two that differ in their accents', 'age'],
    ['fits none', 'score'],
    ['is an invisible character', char(0x200b)],
  ])('takes none when the name %s', (_what, asked) => {
    expect(placeOfName(names, asked)).toBeUndefined();
  });
});
