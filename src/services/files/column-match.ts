/**
 * @fileoverview Which column of a submitter's table belongs to which sample, by names that are equal or a whole word of one title, and never by near matches.
 * @module services/files/column-match
 */

import type { OpenTable, Sample, SampleMatch, SampleSheet } from '@/services/ncbi/types.js';

/** A measure at the end of a column name: `MEG-1_Count`, `S1.tpm`, `S1 (FPKM)`, and those of Illumina's arrays, `S1.AVG_Signal` and `S1.Detection Pval`. */
const MEASURE =
  /[\s._-]*[\s._(-](?<measure>counts?|cpm|tpm|fpkm|rpkm|(?:avg[\s._-]?)?signal|detection[\s._-]?p[\s._-]?val(?:ue)?|avg[\s._-]?nbeads|bead[\s._-]?stderr)\)?$/i;

/** What is left of an alignment file's name after the sample: `.STARAligned.sortedByCoord.out.bam`, `_sorted.bam`. */
const ALIGNMENT_FILE =
  /(?:[._-]?(?:star)?aligned)?(?:[._-](?:dedup|filtered|markdup|out|rmdup|sort|sorted|sortedbycoord|uniq|unique))*[._-]bam$/;

interface Header {
  /** Its forms to compare, in lower case, with and without the measure. */
  forms: string[];
  measure: string | undefined;
  /** The header as the table has it. */
  name: string;
}

/** A text in lower case, and without the measure at its end when it has one. */
function formsOf(text: string): { forms: string[]; measure: string | undefined } {
  const whole = text.trim().toLowerCase();
  const alignment = ALIGNMENT_FILE.exec(whole);
  if (alignment) {
    // Counting programs head a column with the path of the file they counted, and R makes `X.data.S1` of `/data/S1`.
    const path = whole.slice(0, alignment.index);
    const name = path.slice(path.lastIndexOf(path.startsWith('x.') ? '.' : '/') + 1);
    if (name) return { forms: [whole, whole.slice(0, -'.bam'.length), name], measure: 'bam' };
  }
  const found = MEASURE.exec(whole);
  const base = found && whole.slice(0, found.index);
  return {
    forms: base ? [whole, base] : [whole],
    measure: base ? found.groups?.measure : undefined,
  };
}

/** `GSM8125815_Cmatrix_CA01.txt.gz` as `Cmatrix_CA01`. */
function fileStem(url: string): string[] {
  let name = url.slice(url.lastIndexOf('/') + 1);
  try {
    name = decodeURIComponent(name);
  } catch {
    // The record holds the name as the submitter wrote it, where a percent sign can be one.
  }
  const stem = /^GSM\d+[_.-](?<stem>.+)$/i.exec(name)?.groups?.stem;
  return stem === undefined
    ? []
    : [stem.replace(/\.(?:gz|bz2)$/i, '').replace(/\.[a-z][a-z0-9]*$/i, '')];
}

/** What follows the first `: ` names the sample in lines such as `Library name: Li1`. */
function descriptionLines({ description }: Sample): string[] {
  return description.flatMap((text) =>
    text.split(/\r?\n/).flatMap((line) => {
      const label = line.indexOf(': ');
      return label < 0 ? [line] : [line, line.slice(label + 2)];
    }),
  );
}

/** With runs of `.`, `-`, `_`, and spaces as one character, as programs replace one with another. */
const loosen = (text: string) => text.replace(/[\s._-]+/g, '_').replace(/^_|_$/g, '');

/** Loosened, and with nothing between a letter and a digit: `CON 2` and `CON2`, but never `S1-1` and `S11`. */
const join = (text: string) =>
  loosen(text).replace(/(?<=\p{L})_(?=\p{N})|(?<=\p{N})_(?=\p{L})/gu, '');

/** R puts an `X` before a name that starts with a digit. */
const withoutAddedX = (text: string) => (/^x\d/.test(text) ? [text, text.slice(1)] : [text]);

interface Rule {
  /** What {@link SampleMatch.rule} says. */
  name: string;
  samplesOf(sheet: SampleSheet): (header: Header) => ReadonlySet<Sample>;
}

/** A rule that compares a header with texts of each sample, both passed through `spell`. */
function sameText(
  name: string,
  textsOf: (sample: Sample) => string[],
  spell: { sample: (text: string) => string; header: (text: string) => string[] } = {
    sample: (text) => text,
    header: (text) => [text],
  },
): Rule {
  return {
    name,
    samplesOf({ samples }) {
      const byText = new Map<string, Set<Sample>>();
      for (const sample of samples) {
        for (const text of textsOf(sample).flatMap((own) => formsOf(own).forms)) {
          const key = spell.sample(text);
          if (key !== '') byText.set(key, (byText.get(key) ?? new Set()).add(sample));
        }
      }
      return ({ forms }) => {
        for (const text of forms.flatMap(spell.header)) {
          const found = byText.get(text);
          if (found) return found;
        }
        return new Set();
      };
    },
  };
}

const inHeader: Rule = {
  name: 'GSM accession in the column name',
  samplesOf({ samples }) {
    const byGsm = new Map(samples.map((sample) => [sample.gsm, sample]));
    return ({ name }) => {
      const gsms = new Set(name.toUpperCase().match(/(?<![A-Z])GSM\d+/g));
      const [only] = gsms;
      const sample = gsms.size === 1 && only !== undefined ? byGsm.get(only) : undefined;
      return new Set(sample ? [sample] : []);
    };
  },
};

const WORD = /[\p{L}\p{N}]+/gu;

/** Two characters are often a number or a group, which one title can hold by chance. */
const MIN_WORD_LENGTH = 3;

/** Whether `name` stands in `text` with nothing joined to it: `IGP102` in `prostate tissue IGP102`, and not in `IGP102-B`. */
function hasAsWord(text: string, name: string): boolean {
  const isApart = (char: string | undefined) => char === undefined || /[\s,;:()[\]"']/.test(char);
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    if (isApart(text[at - 1]) && isApart(text[at + name.length])) return true;
  }
  return false;
}

const asWord: Rule = {
  name: 'whole word of one sample title',
  samplesOf({ samples }) {
    const byWord = new Map<string, Set<Sample>>();
    for (const sample of samples) {
      for (const [word] of sample.title.toLowerCase().matchAll(WORD)) {
        byWord.set(word, (byWord.get(word) ?? new Set()).add(sample));
      }
    }
    return ({ forms }) => {
      for (const form of forms) {
        if (form.length < MIN_WORD_LENGTH) continue;
        // The titles with its rarest word are enough to look through.
        const [rarest] = (form.match(WORD) ?? [])
          .map((word) => byWord.get(word) ?? new Set<Sample>())
          .sort((a, b) => a.size - b.size);
        const found = [...(rarest ?? [])].filter(({ title }) =>
          hasAsWord(title.toLowerCase(), form),
        );
        if (found.length > 0) return new Set(found);
      }
      return new Set();
    };
  },
};

const LOOSE = {
  sample: loosen,
  header: (text: string) => withoutAddedX(loosen(text)),
};
const LOOSELY = ', with spaces, dots, dashes, and underscores read alike';

const JOINED = {
  sample: join,
  header: (text: string) => withoutAddedX(join(text)),
};
const JOINTLY = ', with or without a space, dot, dash, or underscore between a letter and a digit';

const titles = (sample: Sample) => [sample.title];
const stems = (sample: Sample) => sample.files.flatMap(fileStem);

/** In the order they are tried. */
const RULES: readonly Rule[] = [
  inHeader,
  sameText('sample title', titles),
  sameText('line of the sample description', descriptionLines),
  sameText('name of the sample file', stems),
  sameText(`sample title${LOOSELY}`, titles, LOOSE),
  sameText(`line of the sample description${LOOSELY}`, descriptionLines, LOOSE),
  sameText(`name of the sample file${LOOSELY}`, stems, LOOSE),
  sameText(`sample title${JOINTLY}`, titles, JOINED),
  sameText(`line of the sample description${JOINTLY}`, descriptionLines, JOINED),
  sameText(`name of the sample file${JOINTLY}`, stems, JOINED),
  asWord,
];

/** The rule's sample for each header; `undefined` when it gives a column two samples, or a sample two columns of one measure. */
function apply(
  rule: Rule,
  headers: readonly Header[],
  sheet: SampleSheet,
): Map<Header, Sample> | undefined {
  const find = rule.samplesOf(sheet);
  const matched = new Map<Header, Sample>();
  const taken = new Set<string>();
  for (const header of headers) {
    const [sample, ...others] = find(header);
    if (!sample) continue;
    const place = `${sample.gsm} ${header.measure ?? ''}`;
    if (others.length > 0 || taken.has(place)) return;
    taken.add(place);
    matched.set(header, sample);
  }
  return matched;
}

/** The most accession numbers {@link SampleMatch.skippedAccessions} lists. */
const MAX_SKIPPED = 50;

/** The numbers between a study's first and last sample that it does not list; empty when there are too many to mean one. */
function skippedAccessions({ samples, studies }: SampleSheet): string[] {
  if (studies.length !== 1 || samples.length === 0) return [];
  const listed = new Set(samples.map(({ gsm }) => Number(gsm.slice(3))));
  const numbers = [...listed];
  const first = numbers.reduce((a, b) => Math.min(a, b));
  const last = numbers.reduce((a, b) => Math.max(a, b));
  const skipped = last - first + 1 - listed.size;
  if (skipped === 0 || skipped > MAX_SKIPPED) return [];
  return Array.from({ length: last - first }, (_, index) => first + index)
    .filter((number) => !listed.has(number))
    .map((number) => `GSM${number}`);
}

/**
 * Assigns columns to samples by the first rule under which, within each measure, no column has two samples and no
 * sample two columns. A later rule takes over only when it matches more columns and changes none of those already
 * matched. `headers` are the columns that can belong to a sample, by unique names.
 */
export function matchColumns(headers: string[], sheet: SampleSheet): SampleMatch {
  const columns = headers.map((name): Header => ({ name, ...formsOf(name) }));
  let matched = new Map<Header, Sample>();
  let rule: string | undefined;
  for (const candidate of RULES) {
    if (matched.size === columns.length) break;
    const found = apply(candidate, columns, sheet);
    if (!found || found.size <= matched.size) continue;
    if (![...matched].every(([header, sample]) => found.get(header) === sample)) continue;
    matched = found;
    rule = candidate.name;
  }

  const unmatchedColumns = columns.filter((header) => !matched.has(header)).map(({ name }) => name);
  const withColumn = new Set(matched.values());
  const skipped = unmatchedColumns.length > 0 ? skippedAccessions(sheet) : [];
  return {
    matched: columns.flatMap((header) => {
      const sample = matched.get(header);
      if (!sample) return [];
      const { name: column, measure } = header;
      return [{ column, gsm: sample.gsm, title: sample.title, ...(measure && { measure }) }];
    }),
    ...(rule && { rule }),
    ...(skipped.length > 0 && { skippedAccessions: skipped }),
    unmatchedColumns,
    unmatchedSamples: sheet.samples
      .filter((sample) => !withColumn.has(sample))
      .map(({ gsm, title }) => ({ gsm, title })),
  };
}

/**
 * Matches an open table's columns and gives the matched ones the role `sample`. Every column but an identifier can
 * be a sample's, unless its name does not tell it from another. `unmatchedColumns` lists only the columns left that
 * hold numbers, those with some text among them included, and `skippedAccessions` is there only when it lists any.
 */
export function matchTable(
  table: OpenTable,
  sheet: SampleSheet,
): { table: OpenTable; match: SampleMatch } {
  const { columns, unclearNames } = table;
  const candidates = columns.filter(
    ({ role, name }) => role !== 'identifier' && !unclearNames.has(name),
  );
  const { skippedAccessions: skipped, ...match } = matchColumns(
    candidates.map(({ name }) => name),
    sheet,
  );
  const ofSample = new Set(match.matched.map(({ column }) => column));
  const unmatchedColumns = columns
    .filter(({ role, name, textCells }) => (role === 'number' || textCells) && !ofSample.has(name))
    .map(({ name }) => name);
  return {
    table: {
      ...table,
      columns: columns.map((column) =>
        ofSample.has(column.name) ? { ...column, role: 'sample' } : column,
      ),
    },
    match: {
      ...match,
      ...(skipped && unmatchedColumns.length > 0 && { skippedAccessions: skipped }),
      unmatchedColumns,
    },
  };
}
