/**
 * @fileoverview Typed and pasted text in plain characters, so that it finds what the same text typed plainly finds.
 * @module services/ncbi/plain-text
 */

const MICRO_SIGN = String.fromCodePoint(0xb5);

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
      .map((part) => part.normalize('NFKC'))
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

/**
 * Text as a caller's words are compared with a file's: in plain characters, with letter case and spacing set aside,
 * and the micro sign as the Greek letter it looks like. Most cells of a file are printable ASCII with single spaces, which {@link plainText} would only trim.
 */
export function looseText(text: string): string {
  const isPlain = /^[ -~]*$/.test(text) && !text.includes('  ');
  return isPlain
    ? text.trim().toLowerCase()
    : plainText(text).replaceAll(MICRO_SIGN, 'μ').toLowerCase();
}
