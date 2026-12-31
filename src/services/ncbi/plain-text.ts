/**
 * @fileoverview Typed and pasted text in plain characters, so that it finds what the same text typed plainly finds.
 * @module services/ncbi/plain-text
 */

const MICRO_SIGN = String.fromCodePoint(0xb5);

/** `String.normalize`, with at most 30 combining marks in a row put in order together. No script has as many. */
export function normalized(text: string, form: 'NFC' | 'NFD' | 'NFKC'): string {
  return /\p{M}{31}/u.test(text)
    ? text.replace(/\P{M}*\p{M}{0,30}/gu, (part) => part.normalize(form))
    : text.normalize(form);
}

/**
 * Text with the characters editors and web pages substitute put back in their plain forms: curly quotes, dashes,
 * odd spaces, invisible characters, full-width and superscript forms, and either Unicode form of an accent.
 */
export function plainText(text: string): string {
  const typed = text
    .replace(/[“”„‟«»〝〞〟❝❞⹂″״ʺ]/gu, '"')
    .replace(/[‘’‚‛′ʹʻʼ´`]/gu, "'")
    .replace(/[\p{Pd}−⁻₋]/gu, '-')
    // A power stays apart from its base: `10⁶` is not 106.
    .replace(/(?<=\d)(?=-?[⁰¹²³⁴-⁹])/gu, '^');
  return (
    typed
      .split(MICRO_SIGN)
      .map((part) => normalized(part, 'NFKC'))
      // Entrez reads the micro sign as "micro" and the Greek letter as "mu", so NFKC must not swap them.
      .join(MICRO_SIGN)
      .replace(/\p{Cf}/gu, '')
      .replace(/[\p{Z}\p{Cc}]+/gu, ' ')
      .trim()
  );
}

const GREEK_LETTERS = new Map(
  'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega'
    .split(' ')
    .map((name, index) => ['αβγδεζηθικλμνξοπρστυφχψω'[index] ?? '', name]),
);

/** Text with each Greek letter as its name, in lower case: `TNF-alpha` for `TNF-α`. */
export function spellGreek(text: string): string {
  return text.replace(
    /\p{Script=Greek}/gu,
    (letter) => GREEK_LETTERS.get(letter.toLowerCase().replace('ς', 'σ')) ?? letter,
  );
}

/** Most cells of a file are printable ASCII with single spaces, which {@link plainText} would only trim. */
const isPlain = (text: string) => /^[ -~]*$/.test(text) && !text.includes('  ');

/**
 * Text in plain characters, with letter case and spacing set aside, and the micro sign as the Greek letter it looks
 * like. Accents still tell texts apart.
 */
export function caselessText(text: string): string {
  if (isPlain(text)) return text.trim().toLowerCase();
  // A capital sigma becomes one letter at the end of a word and another inside it.
  return casedText(text).toLowerCase().replaceAll('ς', 'σ');
}

/** Keep accents and case but treat both spellings of the micro unit alike on sample sheets. */
export const casedText = (text: string) =>
  isPlain(text) ? text.trim() : plainText(text).replaceAll(MICRO_SIGN, 'μ');

/** What may be an accented Latin letter: one outside `a` to `z`, or a mark. */
const ACCENT = /[^\P{Script=Latin}a-zA-Z]|\p{M}/u;

function withoutAccents(text: string): string {
  if (!ACCENT.test(text)) return text;
  const bare = normalized(text, 'NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1');
  return normalized(bare, 'NFC');
}

/**
 * Text as a caller's words are compared with a file's: {@link caselessText} without the accents of Latin letters,
 * which submitters leave out as often as they write them. Marks on anything else stay, since they make another sign
 * or letter: `≠`, `ガ`, `й`. So do letters that are no accented form, such as `ø`, which GEO's texts use for signs:
 * `MØ` is a macrophage beside `Mo`, a monocyte.
 */
export const looseText = (text: string) => withoutAccents(caselessText(text));

/** {@link looseText} with letter case kept, for values that differ by it alone: `GG`, `Gg`, and `gg` are genotypes. */
export const looseCasedText = (text: string) => withoutAccents(casedText(text));

/** Tests whether texts contain `wanted`, by {@link looseText}. None contains invisible characters alone. */
export function looseFinder(wanted: string): (text: string) => boolean {
  const part = looseText(wanted);
  return (text) => part !== '' && looseText(text).includes(part);
}

/**
 * The place of the one name a caller means by `asked`: the exact name or, failing that, the only one alike by
 * {@link caselessText} or, when none is, by {@link looseText}.
 */
export function placeOfName(names: readonly string[], asked: string): number | undefined {
  const exact = names.indexOf(asked);
  if (exact >= 0) return exact;
  for (const form of [caselessText, looseText]) {
    const wanted = form(asked);
    const alike = names.flatMap((name, place) => (form(name) === wanted ? [place] : []));
    if (alike.length > 0) return alike.length === 1 ? alike[0] : undefined;
  }
  return;
}
