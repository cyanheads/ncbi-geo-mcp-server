/**
 * @fileoverview What typed text means to Entrez: plain characters, quoted terms, field tags, operators, and brackets. Pure functions.
 * @module services/entrez/field-tags
 */

import { type McpError, validationError } from '@cyanheads/mcp-ts-core/errors';
import { plainText } from '@/services/ncbi/plain-text.js';

/**
 * Every field of GEO's index: its full name, then the other names Entrez reads as that field. Entrez searches
 * all fields under any other name, without an error.
 */
const FIELDS = {
  ALL: ['All Fields', 'All'],
  UID: ['UID'],
  FILT: ['Filter', 'SB'],
  ORGN: ['Organism', 'PORGN'],
  ACCN: ['GEO Accession', 'Accession'],
  TITL: ['Title', 'TI'],
  DESC: ['Description'],
  SFIL: ['Supplementary Files', 'suppFile'],
  ETYP: ['Entry Type'],
  STYP: ['Sample Type'],
  VTYP: ['Sample Value Type'],
  PTYP: ['Platform Technology Type'],
  GTYP: ['DataSet Type'],
  NSAM: ['Number of Samples', 'n_samples'],
  SRC: ['Sample Source', 'Source'],
  AUTH: ['Author', 'AU'],
  INST: ['Submitter Institute', 'Institute'],
  NPRO: ['Number of Platform Probes', 'n_probes'],
  SSTP: ['Subset Variable Type'],
  SSDE: ['Subset Description'],
  GEID: ['Reporter Identifier'],
  PDAT: ['Publication Date', 'DP'],
  UDAT: ['Update Date'],
  TAGL: ['Tag Length'],
  RGSE: ['Related Series'],
  RGPL: ['Related Platform'],
  MESH: ['MeSH Terms', 'MeSH', 'MH'],
  PROJ: ['Project'],
  ATNM: ['Attribute Name'],
  ATTR: ['Attribute'],
  PROP: ['Properties'],
} as const satisfies Record<string, readonly [string, ...string[]]>;

export type FieldTag = keyof typeof FIELDS;

const TAG_BY_NAME: ReadonlyMap<string, FieldTag> = new Map(
  Object.entries(FIELDS).flatMap(([tag, names]) =>
    [tag, ...names].map((name) => [name.toLowerCase(), tag as FieldTag] as const),
  ),
);

/**
 * Fields of other NCBI databases, as people type them out of habit. A title rarely has one of these in brackets, while
 * it often has other words there: `Liver development [RNA-seq]`.
 */
const TAGS_ELSEWHERE: ReadonlySet<string> = new Set(
  [
    '1au,ad,affiliation,aid,article identifier,auid,author - corporate,author - first,author - identifier,author - last,bk,book,cn,cois',
    'crdt,date - completion,date - create,date - entry,date - mesh,date - publication,dcom,ec/rn number,ed,edat,editor,entry date,fau,filter,fir',
    'full author name,gr,grant number,grants and funding,investigator,ip,ir,isbn,issue,jid,journal,la,lang,language,lastau,lid,location id,majr',
    'mesh date,mesh major topic,mesh subheading,mesh subheadings,mhda,nlm unique id,nm,ot,other term,own,pa,pagination,pg,pharmacological action',
    'pl,place of publication,pmid,ps,pt,publication type,publisher,pubn,rn,secondary source id,sh,si,subheading,subset,supplementary concept,ta',
    'text word,text words,tiab,title/abstract,transliterated title,tt,tw,volume',
    'chr,chromosome,gene,gene full name,gene id,gene name,gene symbol,gene/protein name,preferred symbol,protein name,sym,symbol,taxid,taxonomy id',
    'access,assay type,bioproject,biosample,layout,library layout,library selection,library source,library strategy,platform,strategy,strategy name',
    'cell line,cell type,disease,sample,series,species,study,study type,tissue',
  ].flatMap((names) => names.split(',')),
);

/** `ORGN (Organism)`, for the message of a refused tag. */
const ALLOWED_TAGS = Object.entries(FIELDS).map(([tag, [name]]) =>
  tag === name ? tag : `${tag} (${name})`,
);

/** Matches every record, and so gives a leading `NOT` something to subtract from. */
const EVERYTHING = 'all[FILT]';

const MAX_OPEN_GROUPS = 50;

/**
 * Whether Entrez finds anything to look up in `text`. It drops signs alone and most other scripts, and spells
 * Cyrillic letters out in English.
 */
export function isSearchable(text: string): boolean {
  return /[\p{Script=Latin}\p{Script=Greek}0-9]/u.test(text);
}

/** A letter Entrez would drop, by itself or out of a word: it reads `HeLa细胞` as `HeLa`. */
const UNINDEXED_LETTER =
  /[^\P{L}\p{Script=Latin}\p{Script=Greek}\p{Script=Common}\p{Script=Inherited}]/u;

/** Refuses text holding a word that Entrez would drop, or drop a part of: that widens the search without a trace. */
function refuseDropped(text: string, input: string): void {
  const dropped = text
    .split(' ')
    .find(
      (word) => UNINDEXED_LETTER.test(word) || (/[\p{L}\p{N}]/u.test(word) && !isSearchable(word)),
    );
  if (dropped) {
    throw unsearchable(
      `Entrez cannot search for "${dropped}" in ${input}: its index holds Latin letters and digits. Use the English or scientific term.`,
    );
  }
}

/** Refuses text with nothing in it that Entrez looks up, and text with a word it would drop. */
export function requireSearchable(text: string, input: string): void {
  refuseDropped(text, input);
  if (!isSearchable(text)) {
    throw unsearchable(`"${text}" in ${input} has no letters or digits to search for.`);
  }
}

function unsearchable(message: string): McpError {
  return validationError(message, { reason: 'unsearchable_text' });
}

/**
 * {@link plainText} as one quoted term. Entrez reads nothing inside the quotes as syntax. It turns a curly quote into a
 * plain one before it parses, so text is made plain before it is quoted.
 */
export function quoted(plain: string, tag?: FieldTag): string {
  const text = plain.replaceAll('"', ' ').replace(/ +/g, ' ').trim();
  return `"${text}"${tag ? `[${tag}]` : ''}`;
}

type Operator = 'AND' | 'OR' | 'NOT';

interface Term {
  kind: 'term';
  tag?: string;
  /** A quoted phrase, or a bare word that Entrez may expand. */
  text: string;
}

interface Group {
  items: Item[];
  kind: 'group';
}

type Item = Term | Group | { kind: 'operator'; operator: Operator } | { kind: 'range' };

const OPERATORS: ReadonlyMap<string, Operator> = new Map([
  ['and', 'AND'],
  ['&', 'AND'],
  ['&&', 'AND'],
  ['or', 'OR'],
  ['|', 'OR'],
  ['||', 'OR'],
  ['not', 'NOT'],
]);

/** The operator Entrez reads a bare word as, in any letter case. */
export function operatorOf(word: string): Operator | undefined {
  return OPERATORS.get(word.toLowerCase());
}

/**
 * A caller's `query` as an expression Entrez reads the way it was typed, for use inside parentheses.
 *
 * - A bracket after a term is a field tag. One that GEO does not have fails `unknown_field_tag`.
 * - A bracket is text when it is part of a word (`benzo[a]pyrene`, `[18F]FDG`), follows no term, holds what no tag holds
 *   (digits, one letter, a Roman numeral), or follows a space and holds no field of an NCBI database, as in a pasted
 *   title: `Liver development [RNA-seq]`. One word is quoted with its bracket, and several are a group.
 * - A word with parentheses, `&`, or `#` inside it (`poly(I:C)`, `CUT&RUN`, `#3`) is quoted too.
 * - A tag after a group goes to each term in it, and a `NOT` that Entrez would drop gets something to subtract from.
 * - Two tags on one term, or parentheses nested too deep, fail `unreadable_query`.
 * - A word in a script Entrez does not index fails `unsearchable_text`, as does a query without a word.
 */
export function readQuery(text: string): string {
  const source = plainText(text);
  const expression = write(parse(source));
  if (!expression) {
    requireSearchable(source, 'query');
    throw unsearchable(`"${text}" in query has operators and no word to search for.`);
  }
  return expression;
}

function parse(source: string): Item[] {
  const root: Item[] = [];
  /** The groups open at this point, innermost last. */
  const open: Item[][] = [root];
  const lastClose = source.lastIndexOf(']');
  let at = 0;

  while (at < source.length) {
    const items = open.at(-1) ?? root;
    const char = source[at];
    const previous = items.at(-1);

    if (char === ' ') {
      at++;
    } else if (char === '(') {
      if (open.length > MAX_OPEN_GROUPS) {
        throw validationError(
          `Parentheses in query are nested more than ${MAX_OPEN_GROUPS} deep. Remove the ones that change nothing.`,
          { reason: 'unreadable_query' },
        );
      }
      const group: Group = { kind: 'group', items: [] };
      items.push(group);
      open.push(group.items);
      at++;
    } else if (char === ')') {
      // One without a partner is dropped, since it would end the parentheses around the whole query.
      if (open.length > 1) open.pop();
      at++;
    } else if (char === '"') {
      const end = source.indexOf('"', at + 1);
      if (end < 0) {
        at++;
        continue;
      }
      const phrase = source.slice(at + 1, end);
      at = end + 1;
      refuseDropped(phrase, 'query');
      if (isSearchable(phrase)) items.push({ kind: 'term', text: quoted(phrase) });
      else at = readTag(source, at)?.end ?? at;
    } else if (char === ':') {
      items.push({ kind: 'range' });
      at++;
    } else {
      const canBeTagged = previous?.kind === 'term' || previous?.kind === 'group';
      const tag = char === '[' && canBeTagged ? readTag(source, at) : undefined;
      if (tag) {
        const tagged = previous as Term | Group;
        if (!applyTag([tagged], tag.text) && hasTag(tagged)) {
          throw validationError(
            `A term in query has two field tags, and ${tag.text} is the second. Keep one, or write the term once with each tag and OR between them.`,
            { reason: 'unreadable_query' },
          );
        }
        at = tag.end;
        continue;
      }
      const aside = char === '[' ? readAside(source, at) : undefined;
      if (aside) {
        items.push({ kind: 'group', items: parse(aside.text) });
        at = aside.end;
        continue;
      }
      // A colon at the end is read next, as the middle of a range or as nothing.
      const typed = source.slice(at, wordEnd(source, at, lastClose)).replace(/:+$/, '');
      const word = typed.replace(/[,;.!?]+$/, '');
      at += typed.length;
      refuseDropped(word, 'query');
      const operator = operatorOf(word);
      if (operator) items.push({ kind: 'operator', operator });
      else if (isSearchable(word)) items.push({ kind: 'term', text: bareOrQuoted(word) });
      // A tag that follows a word without letters or digits has nothing to apply to.
      else at = readTag(source, at)?.end ?? at;
    }
  }
  return root;
}

/** Entrez may expand a bare word, through MeSH or a `*`. It would take one with other characters apart. */
function bareOrQuoted(word: string): string {
  return /^[\p{L}\p{M}\p{N}_'.,:/*+%-]+$/u.test(word) ? word : quoted(word);
}

/** The end of the word at `from`, with the brackets and parentheses that belong to it. */
function wordEnd(source: string, from: number, lastClose: number): number {
  const attachedGroup = /\([^\s()"[\]]*(?:\([^\s()"[\]]*\)[^\s()"[\]]*)*\)/y;
  let end = from;
  while (end < source.length) {
    const char = source[end] ?? '';
    if (' ")'.includes(char)) break;
    if (char === '[') {
      if (end > from && readTag(source, end)) break;
      end = end < lastClose ? source.indexOf(']', end) + 1 : end + 1;
    } else if (char === '(') {
      attachedGroup.lastIndex = end;
      const isPartOfWord = end > from && !operatorOf(source.slice(from, end));
      if (!isPartOfWord || !attachedGroup.test(source)) break;
      end = attachedGroup.lastIndex;
    } else {
      end++;
    }
  }
  return end;
}

/** Several words in brackets that belong to no word beside them: `mice [Mus musculus]`. */
function readAside(source: string, at: number): { text: string; end: number } | undefined {
  const bracket = /\[([^[\]]* [^[\]]*)\](?=[ ),.;:!?[]|$)/y;
  bracket.lastIndex = at;
  const text = bracket.exec(source)?.[1];
  return text === undefined ? undefined : { text, end: bracket.lastIndex };
}

/** The field tag at `at`, where a term has just ended. `undefined` when the bracket there is text. */
function readTag(source: string, at: number): { text: string; end: number } | undefined {
  const bracket = /\s*\[([^[\]]*)\]/y;
  bracket.lastIndex = at;
  const content = bracket.exec(source)?.[1];
  if (content === undefined) return;
  const end = bracket.lastIndex;

  const [name = '', ...modifiers] = content.split(':').map((part) => part.trim().toLowerCase());
  const tag = TAG_BY_NAME.get(name);
  const [modifier] = modifiers;
  if (tag && modifier === undefined) return { text: `[${tag}]`, end };
  if (tag && modifiers.length === 1 && (modifier === 'exp' || modifier === 'noexp')) {
    return { text: `[${tag}:${modifier}]`, end };
  }
  // NCBI's own pages link to searches written `"Homo sapiens"[porgn:__txid9606]`.
  if (tag === 'ORGN' && modifiers.length === 1 && /^__txid\d+$/.test(modifier ?? '')) {
    return { text: '[ORGN]', end };
  }

  const isAfterSpace = /\s/.test(source[end - content.length - 3] ?? ' ');
  const isInsideWord = tag === undefined && /[\p{L}\p{N}([+-]/u.test(source[end] ?? '');
  // No field has a hyphen without spaces around it, one letter, or a Roman numeral for a name.
  const canBeMistyped =
    !isAfterSpace && /^[a-z](?:[a-z /_]| - )*[a-z]$/.test(name) && !/^[ivx]+$/.test(name);
  if (isInsideWord || !(tag || TAGS_ELSEWHERE.has(name) || canBeMistyped)) return;
  throw validationError(
    `GEO has no field tag [${content}]. Entrez would ignore it and search every field. The tags are ${ALLOWED_TAGS.join(', ')}, in any letter case, with :exp or :noexp after the name.`,
    { reason: 'unknown_field_tag', tag: content, allowed: Object.keys(FIELDS) },
  );
}

/**
 * Tags the terms among `items` that have no tag of their own, and says whether there were any. Entrez reads a tag after
 * a run of bare words as a tag on the whole run, so only the last word of a run carries it.
 */
function applyTag(items: Item[], tag: string): boolean {
  const isBareWord = (item: Item | undefined) =>
    item?.kind === 'term' && !item.tag && !item.text.startsWith('"');
  let isApplied = false;
  for (const [index, item] of items.entries()) {
    if (item.kind === 'group' && applyTag(item.items, tag)) isApplied = true;
    if (item.kind !== 'term' || item.tag) continue;
    if (isBareWord(item) && isBareWord(items[index + 1])) continue;
    item.tag = tag;
    isApplied = true;
  }
  return isApplied;
}

function hasTag(item: Item): boolean {
  if (item.kind === 'group') return item.items.some(hasTag);
  return item.kind === 'term' && item.tag !== undefined;
}

/** Whether a colon before or inside `item` makes a range: only dates and counts have them. */
function isRangeEnd(item: Item | undefined): boolean {
  return item?.kind === 'term' && /^\[(?:PDAT|UDAT|NSAM|NPRO)\b/.test(item.tag ?? '');
}

/** Terms between two operators, with the operator before them. */
interface Run {
  isNegated: boolean;
  join: 'AND' | 'OR';
  parts: string[];
}

/**
 * Items as Entrez syntax. Entrez reads operators from left to right, and drops a `NOT` that opens a group or
 * follows another operator: `lupus AND NOT mouse` finds lupus in mice.
 */
function write(items: Item[]): string {
  const startRun = (operator: Operator): Run => ({
    join: operator === 'OR' ? 'OR' : 'AND',
    isNegated: operator === 'NOT',
    parts: [],
  });
  let run = startRun('AND');
  const runs = [run];
  for (const [index, item] of items.entries()) {
    if (item.kind === 'operator') {
      if (run.parts.length > 0) {
        run = startRun(item.operator);
        runs.push(run);
      } else if (item.operator === 'NOT') {
        run.isNegated = true;
      } else {
        run.join = item.operator;
      }
    } else if (item.kind === 'range') {
      if (run.parts.length > 0 && isRangeEnd(items[index + 1])) run.parts.push(':');
    } else if (item.kind === 'term') {
      const isOneWord = item.tag && item.text.includes(':') && !isRangeEnd(item);
      run.parts.push(`${isOneWord ? quoted(item.text) : item.text}${item.tag ?? ''}`);
    } else {
      const inner = write(item.items);
      if (inner) run.parts.push(`(${inner})`);
    }
  }

  let expression = '';
  for (const { join, isNegated, parts } of runs) {
    const text = parts.join(' ');
    if (!text) continue;
    if (!expression) expression = isNegated ? `${EVERYTHING} NOT ${text}` : text;
    else if (!isNegated) expression += ` ${join} ${text}`;
    else if (join === 'AND') expression += ` NOT ${text}`;
    else expression += ` OR (${EVERYTHING} NOT ${text})`;
  }
  return expression;
}
