/**
 * @fileoverview Which genes and microRNAs a platform's rows measure, from NCBI's annotation of the platform or the submitter's own table.
 * @module services/genes/platform-annotation-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { CsvError, parse } from 'csv-parse/sync';
import { accessionUrl, staticDirectory } from '@/services/ncbi/accession.js';
import { checkBudget, reasonOf } from '@/services/ncbi/call-budget.js';
import { isoDate } from '@/services/ncbi/dates.js';
import { ExpiringCache } from '@/services/ncbi/expiring-cache.js';
import { type NcbiHost, STATIC_HOST, STATIC_URL, VIEWER_HOST } from '@/services/ncbi/hosts.js';
import { largeReadSlot } from '@/services/ncbi/large-reads.js';
import { PLATFORM_TABLE_LIMITS } from '@/services/ncbi/limits.js';
import { decodedChunks, textLines } from '@/services/ncbi/read-body.js';
import { retryRead } from '@/services/ncbi/retry-read.js';
import type { FeatureAnnotation, GeneRef, PlatformAnnotation } from '@/services/ncbi/types.js';
import { incompleteAnswer, unrecognizedAnswer } from '@/services/ncbi/upstream-errors.js';
import { getServices, type PlatformAnnotationService } from '@/services/services.js';
import { locusTagsOf, type ResolvedGene, readQuery } from './gene-service.js';
import { MicroRnaColumns, type RowMicroRnas } from './microrna-rows.js';
import { type Probe, probeReader } from './probe-sites.js';
import { ensemblGene, identifierFamily, systematicKey } from './systematic-ids.js';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const EPIC = `${STATIC_URL}platforms/GPL21nnn/GPL21145/suppl/GPL21145_MethylationEPIC_15073387_v-1-0.csv.gz`;
type Format = 'soft' | 'family' | 'manifest';

/**
 * Builds the annotation service and its cache. Every call for a platform shares one annotation: read it, never
 * change it. `byFeature` holds rows with genes, microRNAs or probe sites.
 */
export function createPlatformAnnotationService(): PlatformAnnotationService {
  const annotations = new ExpiringCache<PlatformAnnotation>({
    maxAgeMs: WEEK_MS,
    maxEntries: 10,
    weight: { max: 2_000_000, weigh: ({ byFeature }) => byFeature.size },
  });

  /** `open` gives the whole answer again on each run, and `undefined` when there is no such table. */
  async function annotation(
    source: Pick<PlatformAnnotation, 'gpl' | 'source' | 'url'>,
    host: NcbiHost,
    open: () => Promise<Response | undefined>,
    ctx: Context,
    format: Format = 'soft',
  ): Promise<PlatformAnnotation | undefined> {
    const known = annotations.get(source.url);
    if (known) return known.gpl === source.gpl ? known : { ...known, gpl: source.gpl };
    using _slot = await largeReadSlot(ctx);
    const read = await retryRead(`read ${source.url}`, ctx, async () => {
      const response = await open();
      if (!response) return;
      const extent = format === 'family' ? 'prefix' : 'whole';
      const lines = textLines(decodedChunks(response, PLATFORM_TABLE_LIMITS, ctx, extent));
      return { ...source, ...(await readPlatformTable(lines, host, format, ctx)) };
    });
    if (read) annotations.set(source.url, read);
    return read;
  }

  return {
    ncbi(gpl, ctx) {
      const folder = staticDirectory({ kind: 'GPL', id: gpl }, 'annot');
      const url = `${STATIC_URL}${folder}${gpl}.annot.gz`;
      const open = () => getServices().http.staticFile(url, { allow404: true }, ctx);
      return annotation({ gpl, source: 'ncbi', url }, STATIC_HOST, open, ctx);
    },

    async submitter(gpl, ctx) {
      const source = 'submitter';
      if (gpl === 'GPL21145' || gpl === 'GPL23976') {
        const open = () => getServices().http.staticFile(EPIC, {}, ctx);
        const manifest = await annotation(
          { gpl, source, url: EPIC },
          STATIC_HOST,
          open,
          ctx,
          'manifest',
        );
        if (!manifest) throw unrecognizedAnswer(STATIC_HOST);
        return manifest;
      }
      const view = { targ: 'self', form: 'text', view: 'data' };
      const url = `${accessionUrl(gpl)}&${new URLSearchParams(view)}`;
      const known = annotations.get(url);
      if (known) return known;
      const folder = staticDirectory({ kind: 'GPL', id: gpl }, 'soft');
      const family = `${STATIC_URL}${folder}${gpl}_family.soft.gz`;
      const file = () => getServices().http.staticFile(family, { allow404: true }, ctx);
      try {
        const table = await annotation(
          { gpl, source, url: family },
          STATIC_HOST,
          file,
          ctx,
          'family',
        );
        if (table) return table;
      } catch (error) {
        if (ctx.signal.aborted || reasonOf(error) !== 'upstream_unavailable') throw error;
        checkBudget(ctx);
      }
      const open = () => getServices().http.viewer({ acc: gpl, ...view }, ctx);
      const read = await annotation({ gpl, source: 'submitter', url }, VIEWER_HOST, open, ctx);
      if (!read) throw unrecognizedAnswer(VIEWER_HOST);
      return read;
    },
  };
}

/** How a row was matched to a gene. `alias` is the weakest: a row named by an alias can belong to another gene. */
export interface GeneRow {
  featureId: string;
  via: 'gene_id' | 'ensembl_id' | 'symbol' | 'locus_tag' | 'alias';
}

/**
 * The table's rows for each gene, by the gene's `input`, in table order. A row's strongest identifier decides:
 * Gene IDs, then Ensembl IDs, then symbols and locus tags. Only a gene no row matches that way gets the rows that
 * carry its official name beside another gene's ID, as an annotation older than a renumbering does.
 *
 * `unknown` holds inputs that NCBI knows no gene for. The table can still have them, as an old Gene ID or a name
 * from a strain, so they are looked for as they are.
 *
 * A row ID is never read as an identifier here: `117_at` is a probe, and a plain number can be a feature number.
 */
export function findGeneRows(
  annotation: PlatformAnnotation,
  genes: readonly ResolvedGene[],
  unknown: readonly string[] = [],
  families?: Set<string>,
): Map<string, GeneRow[]> {
  if (!genes.length && !unknown.length) return new Map();
  const byGeneId = new Map<string, Set<string>>();
  const byEnsemblId = new Map<string, Set<string>>();
  const bySymbol = new Map<string, Set<string>>();
  const byLocusTag = new Map<string, Set<string>>();
  const byAlias = new Map<string, Set<string>>();
  const index = (map: Map<string, Set<string>>, key: string, input: string) =>
    map.set(key, (map.get(key) ?? new Set()).add(input));
  for (const { input, as, gene } of genes) {
    index(byGeneId, gene.geneId, input);
    // NCBI answers a merged Gene ID with the one it became, while the table can still hold the old one.
    if (as === 'gene_id') index(byGeneId, input.trim(), input);
    for (const id of gene.ensemblIds) index(byEnsemblId, id, input);
    if (gene.symbol) index(bySymbol, gene.symbol.toLowerCase(), input);
    for (const tag of locusTagsOf(gene)) index(byLocusTag, tag.toLowerCase(), input);
    for (const alias of gene.synonyms) index(byAlias, alias.toLowerCase(), input);
  }
  for (const input of unknown) {
    const { form, key } = readQuery(input);
    if (form === 'gene_id') index(byGeneId, key, input);
    else if (form === 'ensembl_id') index(byEnsemblId, key, input);
    else for (const map of [bySymbol, byLocusTag]) index(map, key.toLowerCase(), input);
  }

  const inputs = [...genes.map(({ input }) => input), ...unknown];
  const rows = new Map<string, GeneRow[]>(inputs.map((input) => [input, []]));
  const outranked = new Map<string, GeneRow[]>(inputs.map((input) => [input, []]));
  for (const row of annotation.byFeature.values()) {
    const { featureId, geneIds, ensemblIds, symbols, locusTags = NO_VALUES } = row;
    const matched = new Set<string>();
    const match = (
      found: Map<string, GeneRow[]>,
      via: GeneRow['via'],
      map: Map<string, Set<string>>,
      keys: string[],
    ) => {
      for (const input of keys.flatMap((key) => [...(map.get(key) ?? [])])) {
        if (matched.has(input)) continue;
        matched.add(input);
        found.get(input)?.push({ featureId, via });
      }
    };
    const names = symbols.map((symbol) => symbol.toLowerCase());
    const tags = [...names, ...locusTags.map((tag) => tag.toLowerCase())];
    if (geneIds.length) families?.add('gene_id');
    if (ensemblIds.length) families?.add('ensembl');
    tags.forEach((tag) => {
      const family = identifierFamily(tag);
      families?.add(family ?? 'symbol');
      const key = family && systematicKey(tag);
      if (key && key !== tag) tags.push(key);
    });
    if (geneIds.length > 0) match(rows, 'gene_id', byGeneId, geneIds);
    else if (ensemblIds.length > 0) match(rows, 'ensembl_id', byEnsemblId, ensemblIds);
    if (geneIds.length > 0 || ensemblIds.length > 0) {
      match(outranked, 'symbol', bySymbol, names);
      match(outranked, 'locus_tag', byLocusTag, tags);
    } else {
      match(rows, 'symbol', bySymbol, names);
      match(rows, 'locus_tag', byLocusTag, tags);
      match(rows, 'alias', byAlias, names);
    }
  }
  for (const [input, found] of rows) {
    if (found.length === 0) rows.set(input, outranked.get(input) ?? []);
  }
  return rows;
}

/**
 * The row IDs of a matrix whose rows are genes: the gene's symbol, and its locus tag and Ensembl IDs with and without
 * the `_at` of a custom Affymetrix design. Never its Gene ID, since plain numbers and `{number}_at` are also feature
 * and probe IDs.
 */
export function rowIdsNamingGene(gene: GeneRef): string[] {
  const { symbol, ensemblIds } = gene;
  // Arabidopsis tables write `At4g18960` as often as `AT4G18960`.
  const tags = locusTagsOf(gene).flatMap((tag) => [tag, tag.replace(/^AT([1-5CM])G/, 'At$1g')]);
  const systematic = [...new Set(tags), ...ensemblIds];
  return [...(symbol ? [symbol] : []), ...systematic.flatMap((id) => [id, `${id}_at`])];
}

type GeneColumnKind =
  'gene_id' | 'symbol' | 'locus_tag' | 'ensembl' | 'gene_assignment' | 'accession';

/** Column names, without case, spaces, and underscores. A column can also hold what its name does not say. */
const KINDS_BY_NAME: ReadonlyMap<string, readonly GeneColumnKind[]> = new Map([
  ['entrezgeneid', ['gene_id']],
  ['entrezgene', ['gene_id']],
  ['entrezid', ['gene_id']],
  ['geneid', ['gene_id', 'symbol']],
  ['locuslinkid', ['gene_id']],
  ['orf', ['gene_id', 'locus_tag']],
  ['orflist', ['gene_id', 'locus_tag']],
  ['platformorf', ['locus_tag']],
  ['locustag', ['locus_tag']],
  ['gene', ['gene_id', 'symbol']],
  ['genesymbol', ['symbol']],
  ['symbol', ['symbol']],
  ['ilmngene', ['symbol']],
  ['ucscrefgenename', ['symbol']],
  ['genename', ['symbol']],
  ['ensembl', ['ensembl']],
  ['ensemblid', ['ensembl']],
  ['ensemblgeneid', ['ensembl']],
  ['geneassignment', ['gene_assignment']],
  ['accessions', ['accession']],
  ['accession', ['accession']],
  ['probename', ['accession']],
]);

/** Cells that name no gene. */
const EMPTY = new Set(['', '---', '--', '-', '.', 'NA', 'N/A', 'NaN', 'null']);

const NUMBER = /^\d+$/;

/** One gene of a row, as far as its cells name it. */
interface NamedGene {
  id: string | undefined;
  symbol: string | undefined;
}

/** A column whose name says it may identify genes, read to its end before its contents settle whether it does. */
class CandidateColumn {
  readonly at: number;
  readonly name: string;
  /** The values of each table row; for `gene_assignment`, its Gene IDs and symbols in turn. */
  readonly rows: string[][] = [];
  readonly #kinds: readonly GeneColumnKind[];
  readonly #fitting = new Map<GeneColumnKind, number>();
  #filled = 0;

  constructor(name: string, at: number, kinds: readonly GeneColumnKind[]) {
    this.name = name;
    this.at = at;
    this.#kinds = kinds;
  }

  add(cell: string, keep: (text: string) => string): void {
    const isAssignment = this.#kinds.includes('gene_assignment');
    const values = isAssignment
      ? assignedGenes(cell)
      : this.#kinds.includes('accession')
        ? splitCell(cell).filter((value) => systematicKey(value))
        : splitCell(cell);
    this.rows.push(values.length > 0 ? values.map(keep) : NO_VALUES);
    if (values.length === 0 && (!isAssignment || EMPTY.has(cell.trim()))) return;
    this.#filled++;
    for (const kind of this.#kinds) {
      if (holds(kind, values)) this.#fitting.set(kind, (this.#fitting.get(kind) ?? 0) + 1);
    }
  }

  /** What most filled cells hold, among what the name allows. */
  get kind(): GeneColumnKind | undefined {
    return this.#kinds.find((kind) => (this.#fitting.get(kind) ?? 0) * 2 > this.#filled);
  }
}

/** Shared by the many rows without a value. */
const NO_VALUES: string[] = [];

function holds(kind: GeneColumnKind, values: string[]): boolean {
  switch (kind) {
    case 'gene_id':
      return values.every((value) => NUMBER.test(value));
    case 'symbol':
    case 'locus_tag':
      // Columns called "gene name" hold symbols on some platforms and descriptions on others.
      return values.every((value) => !NUMBER.test(value) && !/\s/.test(value));
    case 'ensembl':
      return values.some((value) => ensemblGene(value));
    case 'accession':
    case 'gene_assignment':
      return values.length > 0;
    default:
      return kind satisfies never;
  }
}

function splitCell(cell: string): string[] {
  if (EMPTY.has(cell)) return [];
  return cell
    .split(/\/{2,3}|[;,|]/)
    .map((value) => value.trim())
    .filter((value) => !EMPTY.has(value));
}

/**
 * The genes in a `gene_assignment` cell, as Gene ID and symbol in turn, either one empty when it is not given.
 * Records are separated by `///`, and their fields by `//`: accession, symbol, name, location, Gene ID.
 */
function assignedGenes(cell: string): string[] {
  const genes = new Map<string, string[]>();
  for (const record of cell.split(' /// ')) {
    const fields = record.split(' // ').map((field) => field.trim());
    if (fields.length !== 5) continue;
    const [, symbol = '', , , id = ''] = fields.map((field) => (EMPTY.has(field) ? '' : field));
    if (id !== '' && !NUMBER.test(id)) continue;
    if (id || symbol) genes.set(`${id} ${symbol}`, [id, symbol]);
  }
  return [...genes.values()].flat();
}

async function readPlatformTable(
  lines: AsyncIterable<string>,
  host: NcbiHost,
  format: Format,
  ctx: Context,
): Promise<Pick<PlatformAnnotation, 'date' | 'geneColumns' | 'byFeature'>> {
  // Copies, one for each distinct text: a slice of a line would keep the text it was cut from in memory.
  const kept = new Map<string, string>();
  const keep = (text: string) => {
    let copy = kept.get(text);
    if (copy === undefined) {
      copy = Buffer.from(text).toString();
      kept.set(copy, copy);
    }
    return copy;
  };

  const manifest = format === 'manifest';
  let part: 'start' | 'database' | 'preamble' | 'header' | 'rows' | 'after' = 'start';
  let date: string | undefined;
  const featureIds: string[] = [];
  let id = 0;
  const probes: (Probe | undefined)[] = [];
  let probe: ReturnType<typeof probeReader>;
  let columns: CandidateColumn[] = [];
  const microRnas = new MicroRnaColumns();
  for await (const line of lines) {
    if (part === 'rows') {
      if (
        manifest
          ? line === '[Controls]' || line.startsWith('[Controls],')
          : line === '!platform_table_end'
      ) {
        part = 'after';
        if (format === 'family') break;
      } else if (line !== '') {
        if (line.startsWith('^')) throw incompleteAnswer(host);
        const cells = manifest ? assayCells(line) : line.split('\t');
        if (!manifest) microRnas.add(featureIds.length, cells);
        featureIds.push(Buffer.from(cells[id] ?? '').toString());
        if (probe) probes.push(probe(cells));
        for (const column of columns) column.add(cells[column.at] ?? '', keep);
      }
    } else if (part === 'header') {
      const header = manifest ? assayCells(line) : line.split('\t');
      if (manifest) {
        id = header.indexOf('IlmnID');
        if (id < 0 || !header.includes('UCSC_RefGene_Name')) throw unrecognizedAnswer(host);
      } else if (!line || line.startsWith('^') || line.startsWith('!'))
        throw incompleteAnswer(host);
      columns = candidateColumns(header);
      probe = probeReader(header, keep);
      part = 'rows';
    } else if (part === 'start') {
      if (manifest) {
        if (line === '[Assay]' || line.startsWith('[Assay],')) part = 'header';
      } else if (format === 'family' && line.startsWith('^DATABASE')) part = 'database';
      else if (/^\^(?:Annotation|PLATFORM)\b/i.test(line)) part = 'preamble';
      else throw unrecognizedAnswer(host);
    } else if (part === 'database') {
      if (line.startsWith('^PLATFORM')) part = 'preamble';
      else if (line.startsWith('^')) throw unrecognizedAnswer(host);
    } else if (part === 'preamble') {
      if (line === '!platform_table_begin') part = 'header';
      else if (format === 'family' && line.startsWith('^')) break;
      else if (line.startsWith('!Annotation_date')) date = isoDate(line);
    }
  }
  // A platform without a table, such as a sequencer, has a preamble alone.
  if (part !== 'after' && part !== 'preamble') throw incompleteAnswer(host);

  if (manifest && !featureIds.length) throw incompleteAnswer(host);
  const geneColumns = columns.filter(({ kind }) => kind !== undefined);
  return {
    ...(date && { date }),
    geneColumns: geneColumns.map(({ name }) => name),
    byFeature: annotateRows(featureIds, geneColumns, microRnas.read(), probes, ctx),
  };
}

/** GEO's assay records occupy one line each. Only quoted records need CSV unescaping. */
function assayCells(line: string): string[] {
  if (!line.includes('"')) return line.split(',');
  try {
    const rows: string[][] = parse(line);
    return rows[0] ?? [];
  } catch (error) {
    if (!(error instanceof CsvError)) throw error;
    throw unrecognizedAnswer(STATIC_HOST, error);
  }
}

function candidateColumns(header: string[]): CandidateColumn[] {
  return header.flatMap((name, at) => {
    const kinds = KINDS_BY_NAME.get(name.toLowerCase().replace(/[\s_]/g, ''));
    return kinds ? [new CandidateColumn(Buffer.from(name).toString(), at, kinds)] : [];
  });
}

function annotateRows(
  featureIds: string[],
  columns: CandidateColumn[],
  microRnas: ReadonlyMap<number, RowMicroRnas>,
  probes: (Probe | undefined)[],
  ctx: Context,
): Map<string, FeatureAnnotation> {
  const ofKind = (wanted: GeneColumnKind) => columns.filter(({ kind }) => kind === wanted);
  const idColumns = ofKind('gene_id');
  const symbolColumns = ofKind('symbol');
  const accessionColumns = ofKind('accession');
  const locusColumns = [...ofKind('locus_tag'), ...accessionColumns];
  const ensemblColumns = ofKind('ensembl');
  const assignmentColumns = ofKind('gene_assignment');
  const valuesAt = (from: CandidateColumn[], row: number) =>
    from.length === 1 ? (from[0]?.rows[row] ?? []) : from.flatMap(({ rows }) => rows[row] ?? []);

  const byFeature = new Map<string, FeatureAnnotation>();
  const symbolsOnly = probes.length > 0 && columns.length === 1 && symbolColumns.length === 1;
  featureIds.forEach((featureId, row) => {
    if (row % 4096 === 0) checkBudget(ctx);
    const probe = probes[row];
    const symbols =
      accessionColumns.length > 0
        ? valuesAt(symbolColumns, row).filter(
            (symbol) =>
              !/^(?:mRNA|COMBINER(?:_EST)?|genome|DarkCorner|NegativeControl)$/i.test(symbol),
          )
        : valuesAt(symbolColumns, row);
    // The large methylation arrays only name genes by symbol.
    if (symbolsOnly) {
      const named = microRnas.get(row);
      if (symbols.length || named || probe) {
        byFeature.set(featureId, {
          featureId,
          symbols: symbols.length > 1 ? [...new Set(symbols)] : symbols,
          geneIds: NO_VALUES,
          ensemblIds: NO_VALUES,
          ...named,
          ...probe,
        });
      }
      return;
    }
    const locusTags = valuesAt(locusColumns, row);
    const genes = [
      ...pairGenes(
        valuesAt(idColumns, row).filter((value) => NUMBER.test(value)),
        symbols.length > 0 ? symbols : locusTags,
      ),
      ...unpackAssigned(valuesAt(assignmentColumns, row)),
    ];
    const ensemblIds = [...valuesAt(ensemblColumns, row), ...symbols, ...locusTags].flatMap(
      (value) => ensemblGene(value) ?? [],
    );
    const named = microRnas.get(row);
    if (genes.length === 0 && ensemblIds.length === 0 && !named && !probe) return;
    byFeature.set(featureId, {
      featureId,
      ...listGenes(genes),
      ...(symbols.length > 0 && locusTags.length > 0 && { locusTags }),
      ensemblIds: ensemblIds.length > 0 ? [...new Set(ensemblIds)] : NO_VALUES,
      ...named,
      ...probe,
    });
  });
  return byFeature;
}

/** Cells with as many Gene IDs as symbols list the same genes in the same order. */
function pairGenes(ids: string[], symbols: string[]): NamedGene[] {
  if (ids.length === symbols.length)
    return ids.map((id, index) => ({ id, symbol: symbols[index] }));
  return [
    ...ids.map((id) => ({ id, symbol: undefined })),
    ...symbols.map((symbol) => ({ id: undefined, symbol })),
  ];
}

function unpackAssigned(values: string[]): NamedGene[] {
  return Array.from({ length: values.length / 2 }, (_, index) => ({
    id: values[2 * index] || undefined,
    symbol: values[2 * index + 1] || undefined,
  }));
}

/** The genes' IDs and symbols, each once. Genes with both come first, so they hold the same place in both lists. */
function listGenes(genes: NamedGene[]): Pick<FeatureAnnotation, 'geneIds' | 'symbols'> {
  const geneIds = new Set<string>();
  const symbols = new Set<string>();
  const hasBoth = ({ id, symbol }: NamedGene) => Boolean(id && symbol);
  for (const { id, symbol } of [
    ...genes.filter(hasBoth),
    ...genes.filter((gene) => !hasBoth(gene)),
  ]) {
    if (id) geneIds.add(id);
    if (symbol) symbols.add(symbol);
  }
  return {
    geneIds: geneIds.size > 0 ? [...geneIds] : NO_VALUES,
    symbols: symbols.size > 0 ? [...symbols] : NO_VALUES,
  };
}
