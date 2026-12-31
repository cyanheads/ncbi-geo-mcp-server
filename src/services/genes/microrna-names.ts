/**
 * @fileoverview MicroRNA names and miRBase accessions as callers and platform tables write them, and which of them can mean the same microRNA.
 * @module services/genes/microrna-names
 */

import { plainText } from '@/services/ncbi/plain-text.js';

/** A microRNA by name. Every part is in lower case, and empty when the name does not have it. */
export interface MicroRnaName {
  /** The strand: `5p`, `3p`, or the `*` of older names. */
  arm: string;
  /** Tells apart genes with the same mature sequence: `2` in `hsa-miR-92a-2-5p`. */
  copy: string;
  /** `stem_loop` for `mir`, `mature` for `miR` and for any name with a strand. `MIR` alone does not say. */
  form: 'mature' | 'stem_loop' | 'unclear';
  /** The same for every way to write one name, and for no two names. */
  key: string;
  /** The end of the number: `a` in `let-7a`. */
  letter: string;
  /** What comes before the letter: `mir 21`, `let 7`. */
  number: string;
  /** miRBase's code: `hsa`, `mmu`, `kshv`. */
  species: string;
  /** The name as written, with `*` for a strand written `-star` or `#`. */
  text: string;
}

/** What one text stands for: a name, or the miRBase accession of a mature microRNA or of a stem-loop. */
export type MicroRnaQuery =
  | { accession: string; isStemLoop: boolean; name?: undefined }
  | { accession?: undefined; isStemLoop?: undefined; name: MicroRnaName };

const ACCESSION = /^(?:MIMAT|MI)\d{7}$/i;

const NAME = new RegExp(
  [
    '^(?:(?<species>[a-z][a-z0-9]{2,5})-)?',
    // `miR-21a`, `miR-BART1`, `miR-iab-4as`; plants write no hyphen: `miR159a`.
    String.raw`(?:(?<mir>mir)(?<hyphen>-?)(?<id>(?:[a-z]{1,6}(?=\d))?\d{1,5}|iab-[48])(?<letter>[a-z]{0,3})(?<variant>\.\d)?`,
    '|(?<other>let-?7|lin-4|lsy-6|bantam)(?<suffix>[a-z]?))',
    String.raw`(?:-(?<copy>\d{1,2}[a-oq-z]?))?(?<antisense>-as)?(?:-(?<arm>[53]p)|(?<star>\*|#|-star))?(?<last>\.\d)?$`,
  ].join(''),
  'i',
);

/** One name, whole. A copy's letter is never `p`, so that `-5p` is a strand. `undefined` for anything else, `MIR21` and other gene symbols among it. */
export function readMicroRnaName(text: string): MicroRnaName | undefined {
  const parts = NAME.exec(text)?.groups;
  if (!parts) return;
  // `MIR21`, `let-7`, and `lin-4` are gene symbols. `miR-21`, `let-7a`, and `lin-4-5p` are not.
  const isBare = !parts.species && !parts.arm && !parts.star;
  const isName = parts.mir ? parts.hyphen : /^let-7$/i.test(parts.other ?? '') && parts.suffix;
  return isBare && !isName ? undefined : nameOf(text, parts);
}

/**
 * The name in a symbol of a worm or fly gene that has the name of its microRNA: `let-7`, `lin-4`, `lsy-6`, `bantam`.
 * Files give the microRNA by it too, so it can be the one asked for, as the stem-loop's name can.
 */
export function readMicroRnaSymbol(text: string): MicroRnaName | undefined {
  const parts = /^(?:let-7|lin-4|lsy-6|bantam)$/i.test(text) ? NAME.exec(text)?.groups : undefined;
  return parts && nameOf(text, parts, 'stem_loop');
}

function nameOf(
  text: string,
  parts: Record<string, string | undefined>,
  known?: MicroRnaName['form'],
): MicroRnaName {
  const { mir, id = '', other = '', star } = parts;
  const lower = (part = '') => part.toLowerCase();
  // `has` is a common slip for `hsa`, and no species' code.
  const species = lower(parts.species).replace(/^has$/, 'hsa');
  // `miR-0016` is `miR-16`.
  const number = mir
    ? `mir ${lower(id).replace(/^0+(?=\d)/, '')}`
    : lower(other).replaceAll('-', ' ');
  const letter = lower(mir ? parts.letter : parts.suffix);
  const copy = lower(parts.copy);
  const arm = star ? '*' : lower(parts.arm);
  const form = known ?? (arm ? 'mature' : mir ? formOf(mir) : copy ? 'stem_loop' : 'mature');
  return {
    species,
    number,
    letter,
    copy,
    arm,
    form,
    key: [form, species, number, letter, parts.variant, copy, parts.antisense, arm, parts.last]
      .map(lower)
      .join('|'),
    text: text.replace(/(?:-star|#)$/i, '*'),
  };
}

/** miRBase tells a mature microRNA from its stem-loop by the case of one letter: `miR` and `mir`. */
function formOf(mir: string): MicroRnaName['form'] {
  if (mir === 'MIR') return 'unclear';
  return mir.endsWith('R') ? 'mature' : 'stem_loop';
}

/** A stem-loop synonym can establish the species of a mature name, but no other part of it. */
export function qualifiedMatureName(
  name: MicroRnaName,
  synonyms: readonly string[],
): MicroRnaName | undefined {
  if (name.form !== 'mature' || name.species) return;
  let qualified: MicroRnaName | undefined;
  for (const synonym of synonyms) {
    const alias = readMicroRnaQuery(synonym)?.name;
    if (!alias?.species) continue;
    const candidate = readMicroRnaName(`${alias.species}-${name.text}`);
    if (!candidate || candidate.key !== alias.key.replace(/^\w+/, 'mature')) continue;
    if (qualified && qualified.species !== alias.species) return;
    qualified = candidate;
  }
  return qualified;
}

/** Whether an accession, in capitals, is that of a mature microRNA. The others are of stem-loops. */
export const isMatureId = (accession: string) => accession.startsWith('MIMAT');

/** The query for an accession in capitals. */
export const accessionQuery = (accession: string): MicroRnaQuery => ({
  accession,
  isStemLoop: !isMatureId(accession),
});

/** What a caller's input says, whether or not it is to be read as a microRNA before a gene. */
export function readMicroRnaQuery(input: string): MicroRnaQuery | undefined {
  const text = plainText(input);
  if (ACCESSION.test(text)) return accessionQuery(text.toUpperCase());
  const name = readMicroRnaName(text);
  return name && { name };
}

/**
 * Whether an input can only mean a microRNA: an accession, a name with its strand, or a mature name with its species.
 * NCBI has `miR-21` and `hsa-mir-21` as aliases of genes, so those are genes first.
 */
export function isMicroRna(input: string): boolean {
  const query = readMicroRnaQuery(input);
  if (!query?.name) return query !== undefined;
  const { form, arm, species } = query.name;
  return form === 'mature' && (arm !== '' || species !== '');
}

/**
 * Whether NCBI can have an input as the name of a gene. It has the names of stem-loops as aliases, and its lookup
 * ignores the case that tells `hsa-miR-21` from one. A few genes have a strand's name without the species, such as
 * `MIR17-5p`. Accessions and names with both are names of no gene.
 */
export function canNameGene(input: string): boolean {
  if (!isMicroRna(input)) return true;
  const name = readMicroRnaQuery(input)?.name;
  return name !== undefined && (name.arm === '' || name.species === '');
}

/** What a cell that names microRNAs and nothing else holds. */
export interface MicroRnaCell {
  accessions: string[];
  names: MicroRnaName[];
}

/** How such a cell starts. Most cells of a table end here. */
const CELL_START =
  /^"?(?:mir[|-]|-\/|(?:[a-z][a-z0-9]{2,5}-)?(?:mir|let-?7|lin-4|lsy-6|bantam)|MI(?:MAT)?\d{7})/i;

/** Whether a cell starts as one that names microRNAs does. It reads the first few characters alone. */
export const mayNameMicroRna = (cell: string) => CELL_START.test(cell);

/** What separates names, `_` only before the species of the next: `rno-miR-322-3p_mmu-miR-322-3p`. */
const SEPARATOR = /[\s,;|/+:]+|_(?=[a-z][a-z0-9]{2,5}-)/;

/** A name that an earlier miRBase release had: `hsa-miR-21*_v17.0`. */
const RETIRED = /_v\d{1,2}(?:\.\d)?$/i;

/** What stands in for a name or an accession that miRBase does not have, in cells for several species. */
const NO_ENTRY = /^(?:-|(?:[a-z]{3}-)?miRPlus-[a-z0-9-]+\*?)$/i;

/**
 * Reads a cell in which every entry is a microRNA's name or accession, and `undefined` for any other. Retired names
 * are passed over with the accession after them, which can be that of another microRNA.
 */
export function readMicroRnaCell(cell: string): MicroRnaCell | undefined {
  if (!mayNameMicroRna(cell)) return;
  const names: MicroRnaName[] = [];
  const accessions: string[] = [];
  let isRetired = false;
  for (const entry of cell.replaceAll('"', '').split(SEPARATOR)) {
    // Agilent writes `mir|hsa-miR-21-5p|mir|MIMAT0000076`.
    if (entry === '' || entry === 'mir' || NO_ENTRY.test(entry)) continue;
    if (ACCESSION.test(entry)) {
      if (!isRetired) accessions.push(entry.toUpperCase());
      isRetired = false;
      continue;
    }
    const name = readMicroRnaName(entry.replace(RETIRED, ''));
    // Worm and fly genes have symbols such as `mir-35`.
    if (!name || (!name.species && name.form === 'stem_loop')) return;
    isRetired = RETIRED.test(entry);
    if (!isRetired) names.push(name);
  }
  if (names.length + accessions.length === 0) return;
  // Beside `hsa-let-7a-3` or `hsa-mir-4763`, `hsa-let-7b` is a stem-loop too, which its name alone does not say.
  const isOfStemLoops = names.some(({ form }) => form === 'stem_loop');
  const says = ({ form, arm, number }: MicroRnaName) =>
    form !== 'mature' || arm !== '' || number.startsWith('mir ');
  return { names: isOfStemLoops ? names.filter(says) : names, accessions };
}

/** `hsa-miR-21-star_st`, `hp_hsa-let-7b_x_st`, `MATURE_hsa-mir-21-5p_at`, `MIMAT0000076_st`. */
const PROBE_SET = /^(hp_|HAIRPIN_|MATURE_)?([^_]+)(?:_[sx])?(_(?:st|at)\d?)?$/;

const HAS_ONE = /mi[rm\d]|let-?7|lin-4|lsy-6|bantam/i;

/** Whether a text has what every microRNA's name and accession has. Most cells of a file have not. */
export const mentionsMicroRna = (text: string) => HAS_ONE.test(text);

/** What a row ID says by itself. */
export interface MicroRnaRowId extends MicroRnaCell {
  /**
   * Whether the ID names the probe set, as Affymetrix's do. It then says which strand or stem-loop the row measures,
   * where the columns beside it have the stem-loop's name for all of them.
   */
  isProbeSet: boolean;
}

/** Reads a row ID that is a microRNA's name or accession, alone or as the name of a probe set. */
export function readMicroRnaRowId(id: string): MicroRnaRowId | undefined {
  if (!mentionsMicroRna(id)) return;
  const [, kind = '', target = id, ending = ''] = PROBE_SET.exec(id) ?? [];
  if (!kind && !ending) {
    const cell = readMicroRnaCell(id);
    return cell && { ...cell, isProbeSet: false };
  }
  if (ACCESSION.test(target)) {
    return { names: [], accessions: [target.toUpperCase()], isProbeSet: false };
  }
  const name = readMicroRnaName(kind === 'MATURE_' ? target.replace('-mir-', '-miR-') : target);
  if (!name) return;
  // The stem-loop `hsa-let-7b` has the name its mature microRNA had, so it goes without one.
  const isUnclear = kind !== '' && kind !== 'MATURE_' && name.form === 'mature';
  return { names: isUnclear ? [] : [name], accessions: [], isProbeSet: true };
}

/**
 * Those of `names` that can be the microRNA `wanted` is: the same number, in the same species where both say one, and
 * no strand or copy that contradicts the other's. Names have changed between miRBase releases: `hsa-miR-21` became
 * `hsa-miR-21-5p`, `mmu-miR-21` became `mmu-miR-21a-5p`, and `*` was put on whichever strand was rarer. The nearest
 * alone are given: for a name with a strand those that differ in species or letter case, then for any name those with
 * the same letter, then those where one has none.
 */
export function nearMicroRnas(wanted: MicroRnaName, names: Iterable<MicroRnaName>): MicroRnaName[] {
  const agree = (a: string, b: string) => a === b || a === '' || b === '';
  const possible = [...names].filter(
    (name) =>
      name.key !== wanted.key &&
      name.number === wanted.number &&
      agree(name.species, wanted.species) &&
      agree(name.letter, wanted.letter) &&
      agree(name.copy, wanted.copy) &&
      armsAgree(name, wanted),
  );
  const mature = possible.filter(({ form }) => form !== 'stem_loop');
  // Beside `mir-35*` alone, `mir-35` is the other strand, as worm tables and those in lower case write it.
  const candidates = mature.some(({ arm }) => arm !== '*') ? mature : possible;
  const isWrittenAlike = (name: MicroRnaName) =>
    wanted.arm !== '' &&
    name.arm === wanted.arm &&
    name.letter === wanted.letter &&
    name.copy === wanted.copy;
  const nearest = [
    candidates.filter(isWrittenAlike),
    candidates.filter(({ letter }) => letter === wanted.letter),
    candidates,
  ];
  return nearest.find((found) => found.length > 0) ?? [];
}

/** The mature microRNAs among `names` that a caller who wrote the name of a stem-loop can mean. */
export function matureOfStemLoop(wanted: MicroRnaName, names: Iterable<MicroRnaName>): string[] {
  if (wanted.form !== 'stem_loop') return [];
  return textsOf(nearMicroRnas(wanted, names).filter(({ form }) => form === 'mature'));
}

/** The names as written, each once. */
export const textsOf = (names: readonly MicroRnaName[]) => [
  ...new Set(names.map(({ text }) => text)),
];

/** Whether two names can be of one strand. A stem-loop has both. */
function armsAgree(a: MicroRnaName, b: MicroRnaName): boolean {
  if (a.form !== 'mature' || b.form !== 'mature') return true;
  const isNumbered = ({ arm }: MicroRnaName) => arm.endsWith('p');
  return isNumbered(a) === isNumbered(b) ? a.arm === b.arm : true;
}
