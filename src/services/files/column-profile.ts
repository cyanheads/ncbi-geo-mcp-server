/**
 * @fileoverview What a column of a submitter's table holds, from every cell in it: its type, sum, and missing cells, and whether it identifies genes.
 * @module services/files/column-profile
 */

import { identifierFamily } from '@/services/genes/systematic-ids.js';
import type { NotedCells, TableColumn } from '@/services/ncbi/types.js';
import { type Cell, isBlank, isInfinite, isNumberWithComma, readNumber } from './cells.js';

const MAX_EXAMPLES = 5;

/** Identifiers a column is shown by. */
const MAX_IDENTIFIERS = 3;

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)';

/** `2-Sep`, `Mar-01`. */
const DAY_AND_MONTH = new RegExp(`^(?:\\d{1,2}-${MONTH}|${MONTH}-\\d{1,2})$`, 'i');

/** Excel's numbers for the dates it makes of gene names, 2000 to mid-2031. */
const isDateNumber = (value: number) =>
  Number.isInteger(value) && value >= 36_526 && value <= 48_000;

/** An Ensembl gene ID run together with something else, which no lookup of a whole identifier can find. */
const ENSEMBL_COMPOUND = /^ENS[A-Z]*G\d{11}/i;

/** One Gene ID, or several in one cell. */
const GENE_IDS = /^\d+(?:\s*(?:\/{2,3}|[;,|])\s*\d+)*$/;

/** Counts what a column's cells are, one {@link add} at a time. */
export class ColumnProfile {
  /** `Inf` and `-Inf`. */
  infinite = 0;
  /** Cells that are not empty. */
  filled = 0;
  #numbers = 0;
  #sum = 0;
  /** What rounding has dropped from the sum. */
  #dropped = 0;
  #geneIds = 0;
  #ensemblIds = 0;
  #systematicIds = 0;
  /** Text such as `0,14`. */
  #withComma = 0;
  /** Text that is no ID of either kind. */
  #words = 0;
  readonly #texts: NotedCells = { count: 0, examples: [] };
  readonly #dates: NotedCells = { count: 0, examples: [] };
  readonly #dateNumbers: NotedCells = { count: 0, examples: [] };
  /** The first different cells that can name a row, numbers and text apart. */
  readonly #firstNumbers: string[] = [];
  readonly #firstTexts: string[] = [];

  /** `isInSum` is false for a cell of a row that is no part of the column's total, and that names no gene either. */
  add(cell: Cell, isInSum = true): void {
    const value = readNumber(cell);
    if (typeof value === 'number') {
      this.filled++;
      this.#numbers++;
      if (isInSum) {
        this.#addToSum(value);
        keepFirst(this.#firstNumbers, cell);
      }
      if (value >= 0 && Number.isInteger(value)) this.#geneIds++;
      if (isDateNumber(value)) note(this.#dateNumbers, cell);
    } else if (value === null) {
      if (isBlank(cell)) return;
      this.filled++;
      if (isInfinite(cell)) this.infinite++;
    } else {
      const text = String(cell).trim();
      this.filled++;
      note(this.#texts, cell);
      if (isNumberWithComma(text)) this.#withComma++;
      const family = identifierFamily(text.split(/\/\/|[;,|]/, 1)[0]?.trim() ?? '');
      if (family === 'ensembl') this.#ensemblIds++;
      else if (family) this.#systematicIds++;
      else if (GENE_IDS.test(text)) this.#geneIds++;
      else if (!ENSEMBL_COMPOUND.test(text)) this.#words++;
      if (DAY_AND_MONTH.test(text)) note(this.#dates, cell);
      else if (isInSum) keepFirst(this.#firstTexts, cell);
    }
  }

  /** Neumaier's sum: columns mix large and small values, and the order of the rows should not show in the total. */
  #addToSum(value: number): void {
    const sum = this.#sum + value;
    this.#dropped +=
      Math.abs(this.#sum) >= Math.abs(value) ? this.#sum - sum + value : value - sum + this.#sum;
    this.#sum = sum;
  }

  /** A column of nothing but `NA` is a number column without a value. An empty one is text. */
  get type(): TableColumn['type'] {
    return this.#texts.count === 0 && this.filled > 0 ? 'number' : 'text';
  }

  /**
   * The text in a column that is mostly numbers, those written with a comma included; `undefined` when it holds none,
   * or as many cells of other text.
   */
  get textCells(): NotedCells | undefined {
    const others = this.#texts.count - this.#withComma;
    const isMostlyNumbers = this.#numbers + this.#withComma > others;
    return this.#texts.count > 0 && isMostlyNumbers ? this.#texts : undefined;
  }

  get sum(): number | undefined {
    const hasSum = this.type === 'number' && this.#numbers > 0 && Number.isFinite(this.#sum);
    return hasSum ? this.#sum + this.#dropped : undefined;
  }

  /** Cells without a value among `rowCount`: in a number column all but its numbers, in a text column the empty ones. */
  missing(rowCount: number): number {
    return rowCount - (this.type === 'number' ? this.#numbers : this.filled);
  }

  /** What most cells with a value are, whatever the column is called. */
  get holds(): 'gene_id' | 'ensembl' | 'systematic' | 'words' | undefined {
    const isMost = (count: number) => count * 2 > this.#numbers + this.#texts.count;
    if (isMost(this.#ensemblIds)) return 'ensembl';
    if (isMost(this.#geneIds)) return 'gene_id';
    if (this.#systematicIds && isMost(this.#systematicIds + this.#ensemblIds + this.#words))
      return 'systematic';
    return isMost(this.#words) ? 'words' : undefined;
  }

  /** Whether its cells can name rows: text, or whole numbers from 0. A column of measurements names none. */
  get canNameRows(): boolean {
    return this.type === 'text' || this.#geneIds === this.#numbers;
  }

  /**
   * The first different cells of a column of identifiers, as written: its numbers, or its text where it has as much of
   * that. The rest would mislead, such as the dates that sorting puts before the symbols they were made of.
   */
  get examples(): string[] {
    return [...(this.#numbers > this.#texts.count ? this.#firstNumbers : this.#firstTexts)];
  }

  /** Counts for a column of identifiers. Date numbers mean nothing in a column that is mostly numbers. */
  get dates(): NotedCells {
    if (this.#numbers >= this.#texts.count) return this.#dates;
    return {
      count: this.#dates.count + this.#dateNumbers.count,
      examples: [...this.#dates.examples, ...this.#dateNumbers.examples],
    };
  }
}

function keepFirst(kept: string[], cell: Cell): void {
  if (kept.length >= MAX_IDENTIFIERS) return;
  const text = String(cell);
  if (!kept.includes(text)) kept.push(text);
}

function note(noted: NotedCells, cell: Cell): void {
  noted.count++;
  if (noted.examples.length >= MAX_EXAMPLES) return;
  const text = String(cell);
  if (!noted.examples.includes(text)) noted.examples.push(text);
}

/** The examples of one column in several files as one list, from each file in turn, so that every way of writing them shows. */
export function joinExamples(all: readonly (readonly string[])[]): string[] {
  const inTurn = Array.from({ length: MAX_IDENTIFIERS }, (_, place) =>
    all.flatMap((examples) => examples[place] ?? []),
  );
  return [...new Set(inTurn.flat())].slice(0, MAX_IDENTIFIERS);
}

/** The noted cells of several columns as one; `undefined` when there are none. */
export function joinNoted(all: readonly NotedCells[]): NotedCells | undefined {
  const count = all.reduce((sum, noted) => sum + noted.count, 0);
  const examples = [...new Set(all.flatMap((noted) => noted.examples))];
  return count === 0 ? undefined : { count, examples: examples.slice(0, MAX_EXAMPLES) };
}

/** Names of columns that can hold Gene IDs, and symbols, without case and punctuation. Their cells settle it. */
const GENE_ID_NAMES: ReadonlySet<string> = new Set(
  'gene geneid entrez entrezid entrezgene entrezgeneid ncbigene ncbigeneid locuslinkid orf'.split(
    ' ',
  ),
);
const SYMBOL_NAMES: ReadonlySet<string> = new Set(
  'gene genes symbol symbols genesymbol genesymbols genename genenames geneshortname externalgenename associatedgenename hgncsymbol mgisymbol ilmngene ucscrefgenename geneassignment'.split(
    ' ',
  ),
);

/** Other names of a first column, which no row has as its identifier. */
const ROW_NAMES: ReadonlySet<string> = new Set(
  'id idref probe probeid probename probesetid ensembl ensemblid ensemblgeneid transcript transcriptid targetid trackingid feature featureid name sample sampleid samplename barcode cell cellid cellbarcode'.split(
    ' ',
  ),
);

/** A header without case and punctuation. */
const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Whether a cell is what a header calls a column of identifiers. */
export function isIdentifierName(text: string): boolean {
  const name = plain(text);
  return GENE_ID_NAMES.has(name) || SYMBOL_NAMES.has(name) || ROW_NAMES.has(name);
}

/**
 * The kind of gene identifier a column holds; `undefined` when it is none the server can tell. Ensembl gene IDs are
 * told by their cells alone. Gene IDs and symbols need the name too, since any number or word could be one.
 */
function identifierType(name: string, profile: ColumnProfile): TableColumn['idType'] {
  if (profile.holds === 'ensembl') return 'ensembl';
  if (profile.holds === 'systematic') return 'other';
  if (profile.holds === 'gene_id' && GENE_ID_NAMES.has(plain(name))) return 'gene_id';
  return profile.holds === 'words' && SYMBOL_NAMES.has(plain(name)) ? 'symbol' : undefined;
}

const STATISTIC =
  /^(?:log2foldchange|log2fc|logfc|foldchange|pvalue|pval|padj|fdr|qvalue|lfcse|stat|basemean)|(?:log2foldchange|log2fc|logfc|foldchange|pvalue|pval|padj|fdr|qvalue|lfcse|stat|basemean)$|^fc$/;

/**
 * The columns as an open table lists them. A column that belongs to a sample is a `number` or `text` one here. What a
 * column is follows from the header as `written`, not from a name with `_2` added to it.
 */
export function describeColumns(
  { names, written }: { names: readonly string[]; written: readonly string[] },
  profiles: readonly ColumnProfile[],
  rowCount: number,
): TableColumn[] {
  const idTypes = written.map((header, place) =>
    identifierType(header, profiles[place] as ColumnProfile),
  );
  const hasIdentifier = profiles[0]?.type === 'text' || idTypes.some(Boolean);
  return names.map((name, place) => {
    const profile = profiles[place] as ColumnProfile;
    const { type, sum, textCells, examples } = profile;
    const missing = profile.missing(rowCount);
    const idType = idTypes[place];
    if (idType || (place === 0 && !(type === 'number' && hasIdentifier) && profile.canNameRows)) {
      return {
        name,
        type,
        role: 'identifier',
        idType: idType ?? 'other',
        ...(examples.length > 0 && { examples }),
        missing,
      };
    }
    const role =
      type === 'number' && STATISTIC.test(plain(written[place] ?? '')) ? 'statistic' : type;
    return {
      name,
      type,
      role,
      missing,
      ...(sum !== undefined && { sum }),
      ...(textCells && { textCells }),
    };
  });
}
