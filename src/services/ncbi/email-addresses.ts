/**
 * @fileoverview Removal of email addresses from record prose.
 * @module services/ncbi/email-addresses
 */

/** What the words before and after an `@` are made of. `\p{M}` is an accent that is a character of its own. */
const LOCAL_CHARACTER = /^[\p{L}\p{M}\p{N}_%+-]$/u;
const DOMAIN_CHARACTER = /^[\p{L}\p{M}\p{N}-]$/u;

/**
 * Follows words joined by single dots from `from` towards `end`, which can lie before it: where they stop, and how
 * many dots join them.
 */
function followWords(
  text: string,
  from: number,
  end: number,
  character: RegExp,
): { to: number; dots: number } {
  const step = end < from ? -1 : 1;
  /** The character next to `at`, with both halves of one that has two. */
  const next = (at: number) => {
    if (at === end) return '';
    const place = step > 0 ? at : at - 1;
    const unit = text.charAt(place);
    if (unit < '\uD800' || unit > '\uDFFF') return unit;
    const start = step > 0 ? place : Math.max(0, place - 1);
    return text.slice(start, start + 2);
  };
  let to = from;
  let dots = 0;
  for (;;) {
    const found = next(to);
    if (character.test(found)) to += step * found.length;
    else if (found === '.' && to !== from && character.test(next(to + step))) {
      to += step;
      dots++;
    } else return { to, dots };
  }
}

/**
 * `text` with each email address replaced by `[email removed]`: words before an `@`, and two or more after it. Every
 * parser of record prose (summaries, designs, protocols, processing notes, descriptions) applies it, so both output
 * surfaces agree. File contents are left as deposited.
 */
export function removeEmails(text: string): string {
  let kept = '';
  /** Where the text after the last address starts. No address reaches back over it. */
  let rest = 0;
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    const { to: start } = followWords(text, at, rest, LOCAL_CHARACTER);
    const { to: end, dots } = followWords(text, at + 1, text.length, DOMAIN_CHARACTER);
    if (start === at || dots === 0) continue;
    kept += `${text.slice(rest, start)}[email removed]`;
    rest = end;
  }
  return kept + text.slice(rest);
}
