/**
 * @fileoverview ISO dates from the spellings GEO uses.
 * @module services/ncbi/dates
 */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function iso(year: string | undefined, month: number, day: string | undefined): string | undefined {
  const date = new Date(Date.UTC(Number(year), month - 1, Number(day)));
  // A day past the end of its month rolls over into another date.
  const exists = date.getUTCMonth() === month - 1 && date.getUTCDate() === Number(day);
  return exists ? date.toISOString().slice(0, 10) : undefined;
}

/** Swedish writes a date as ISO does. */
const EASTERN = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' });

/**
 * The day a file was last modified, in US Eastern time: GEO's folder listings give that day, and the header, in GMT,
 * can be a day ahead. `undefined` when the server does not say.
 */
export function modifiedDate({ headers }: Response): string | undefined {
  const time = Date.parse(headers.get('last-modified') ?? '');
  return Number.isNaN(time) ? undefined : EASTERN.format(time);
}

/**
 * The first date in `text` as `YYYY-MM-DD`; a time is dropped. Reads `Jun 17, 2029` (record viewer), `May 01 2007`
 * (SOFT), `2024/07/22` (E-utilities), `12/24/2014 05:49:17` (`filelist.txt`), and `2024-07-21 23:03` (directory
 * listings). `undefined` when there is none.
 */
export function isoDate(text: string): string | undefined {
  const yearFirst = /\b(\d{4})[-/](\d{2})[-/](\d{2})\b/.exec(text);
  if (yearFirst) return iso(yearFirst[1], Number(yearFirst[2]), yearFirst[3]);

  const monthFirst = /\b(\d{2})\/(\d{2})\/(\d{4})\b/.exec(text);
  if (monthFirst) return iso(monthFirst[3], Number(monthFirst[1]), monthFirst[2]);

  const named =
    /\b(?<month>[A-Z][a-z]{2})[a-z]* (?<day>\d{1,2}),? (?<year>\d{4})\b/.exec(text) ??
    /\b(?<day>\d{1,2}) (?<month>[A-Z][a-z]{2})[a-z]* (?<year>\d{4})\b/.exec(text);
  if (!named?.groups) return;
  const { year, month = '', day } = named.groups;
  const index = MONTHS.indexOf(month.toLowerCase());
  return index < 0 ? undefined : iso(year, index + 1, day);
}
