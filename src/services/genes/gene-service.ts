/**
 * @fileoverview From what a caller calls a gene to NCBI's record of it: symbols, aliases, Gene IDs, and Ensembl IDs.
 * @module services/genes/gene-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { optionalPart } from '@/services/ncbi/call-budget.js';
import { ExpiringCache } from '@/services/ncbi/expiring-cache.js';
import { DATASETS_HOST } from '@/services/ncbi/hosts.js';
import { plainText, spellGreek } from '@/services/ncbi/plain-text.js';
import type { Gap, GeneRef, GeneResolution, HumanGeneTable } from '@/services/ncbi/types.js';
import { unrecognizedAnswer } from '@/services/ncbi/upstream-errors.js';
import { type GeneService, getServices } from '@/services/services.js';
import { HUMAN_TAX_ID, readHumanGeneTable } from './human-gene-table.js';
import { ensemblGene, systematicId } from './systematic-ids.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Gene IDs are 32-bit; the gene service rejects a whole request for one larger number in it. */
const MAX_GENE_ID = 2 ** 31 - 1;

/** Inputs in one request, which bounds the length of its URL. */
const BATCH_SIZE = 100;
/** Fewer names in one search, so that all genes with those names fit its answer. */
const SEARCH_BATCH_SIZE = 20;
const SEARCH_RESULTS = '1000';

/**
 * Names the gene service takes in its path. It decodes the path before routing it, so an encoded slash leads to
 * another address, and a percent sign fails every name sent with it. Other names go through the gene search.
 */
const PATH_SAFE_NAME = /^[A-Za-z0-9 ().:_-]+$/;

type WithoutInput<T> = T extends unknown ? Omit<T, 'input'> : never;
type Outcome = WithoutInput<GeneResolution>;
export type ResolvedGene = Extract<GeneResolution, { status: 'resolved' }>;

/** An input by its form. `key` is a Gene ID without leading zeros, an Ensembl ID without its version, or a name. */
interface Query {
  form: 'gene_id' | 'ensembl_id' | 'name';
  key: string;
}

/** A gene as the gene service reports it. `queries` holds the inputs it answers. */
interface Report {
  gene: GeneRef;
  organism: string | undefined;
  queries: string[];
}

const AnswerSchema = z.object({
  // A failure that arrives inside a 200 would otherwise read as an answer without genes.
  error: z.undefined().optional(),
  reports: z
    .array(
      z.object({
        query: z.array(z.string()).optional(),
        gene: z
          .object({
            gene_id: z.string(),
            symbol: z.string().optional(),
            locus_tag: z.string().optional(),
            nomenclature_authority: z
              .object({ authority: z.string().optional(), identifier: z.string().optional() })
              .optional(),
            description: z.string().optional(),
            tax_id: z.string().optional(),
            taxname: z.string().optional(),
            synonyms: z.array(z.string()).optional(),
            ensembl_gene_ids: z.array(z.string()).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  messages: z
    .array(z.object({ error: z.object({ gene_error_code: z.string().optional() }).optional() }))
    .optional(),
  next_page_token: z.string().optional(),
});

const SearchSchema = z.object({ esearchresult: z.object({ idlist: z.array(z.string()) }) });

/** Builds the gene service with its caches. Unknown names are not cached. */
export function createGeneService(): GeneService {
  const outcomes = new ExpiringCache<Outcome>({ maxAgeMs: DAY_MS, maxEntries: 10_000 });
  const tables = new ExpiringCache<HumanGeneTable>({ maxAgeMs: 7 * DAY_MS, maxEntries: 1 });

  /** Every call shares the one table: read it, never change it. */
  async function humanTable(ctx: Context): Promise<HumanGeneTable> {
    const known = tables.get('human');
    if (known) return known;
    const table = await readHumanGeneTable(ctx);
    tables.set('human', table);
    return table;
  }

  return {
    humanTable,

    /**
     * Fails with `upstream_unavailable` when a source it needs does not answer, so `unknown_gene` never stands for
     * an outage. The human gene table stands in for the gene service; its answers are not cached, being older.
     */
    async resolve(inputs, organism, ctx) {
      const queries = inputs.map((input) => ({ input, query: readQuery(input) }));
      const cacheKey = (key: string) => JSON.stringify([organism.trim().toLowerCase(), key]);

      const found = new Map<string, Outcome>();
      const open = new Map<string, Query>();
      for (const { query } of queries) {
        const known = outcomes.get(cacheKey(query.key));
        if (known) found.set(query.key, known);
        else open.set(query.key, query);
      }

      const missed: Gap[] = [];
      const wanted = [...open.values()];
      const fresh = isHuman(organism)
        ? await optionalPart('gene names', missed, ctx, (part) =>
            lookUp(wanted, organism, humanTable, part),
          )
        : await lookUp(wanted, organism, humanTable, ctx);
      for (const [{ key }, outcome] of fresh ?? []) {
        found.set(key, outcome);
        outcomes.set(cacheKey(key), outcome);
      }

      const gaps: Gap[] = [];
      if (!fresh) {
        const table = await humanTable(ctx);
        for (const [{ key }, outcome] of pairs(wanted, (query) => findInTable(query, table))) {
          found.set(key, outcome);
        }
        const instead = `Genes were looked up in NCBI's human gene table of ${table.date} instead.`;
        gaps.push(...missed.map(({ part, reason }) => ({ part, reason: `${reason} ${instead}` })));
      }

      const genes = queries.map(({ input, query }): GeneResolution => {
        const outcome = found.get(query.key);
        // A copy, since a caller may change what it gets.
        return outcome ? { input, ...structuredClone(outcome) } : { input, status: 'unknown_gene' };
      });
      return { genes, gaps };
    },
  };
}

/** Whether an organism is given by its NCBI taxonomy ID. */
const isTaxId = (organism: string) => /^\d+$/.test(organism.trim());

const isGeneId = (key: string) => Number(key) > 0 && Number(key) <= MAX_GENE_ID;

/** Where Entrez keeps what each kind of query names. */
const SEARCH_FIELDS = { gene_id: 'UID', ensembl_id: 'All Fields', name: 'Gene Name' } as const;

function isHuman(organism: string): boolean {
  return ['homo sapiens', String(HUMAN_TAX_ID)].includes(organism.trim().toLowerCase());
}

/**
 * Digits are a Gene ID, `ENS…G` with 11 digits an Ensembl gene ID, and everything else a name. NCBI has Greek letters
 * by their names in aliases (`TNF-alpha`). None is replaced by a Latin letter: `TRα` would become TRA, another gene.
 */
export function readQuery(input: string): Query {
  const text = plainText(input);
  if (/^\d+$/.test(text)) return { form: 'gene_id', key: text.replace(/^0+(?=\d)/, '') };
  const ensembl = ensemblGene(text);
  if (ensembl) return { form: 'ensembl_id', key: ensembl };
  return { form: 'name', key: spellGreek(text) };
}

/** The outcomes of the queries NCBI knows. The rest are unknown to it. */
async function lookUp(
  queries: Query[],
  organism: string,
  humanTable: (ctx: Context) => Promise<HumanGeneTable>,
  ctx: Context,
): Promise<[Query, Outcome][]> {
  const inHumans = isHuman(organism);
  const ofForm = (form: Query['form']) => queries.filter((query) => query.form === form);
  const humanEnsemblIds = inHumans ? ofForm('ensembl_id') : [];

  const found = (
    await Promise.all([
      findByGeneId(ofForm('gene_id'), organism, ctx),
      findByName(ofForm('name'), organism, ctx),
      humanEnsemblIds.length > 0
        ? humanTable(ctx).then((table) => pairs(humanEnsemblIds, (id) => findInTable(id, table)))
        : [],
    ])
  ).flat();

  // The human table lacks many Ensembl IDs. NCBI files the genes of some other organisms under one strain, where
  // the gene service does not find them by species, and a taxonomy ID does not tell a species from its strain.
  const answered = new Set(found.map(([query]) => query));
  const isWorthSearching = ({ form, key }: Query) => {
    if (form === 'gene_id') return !inHumans && isTaxId(organism) && isGeneId(key);
    return form === 'ensembl_id' || !(inHumans && PATH_SAFE_NAME.test(key));
  };
  const rest = queries.filter((query) => !answered.has(query) && isWorthSearching(query));
  return [...found, ...(await searchGenes(rest, organism, ctx))];
}

function pairs(
  queries: Query[],
  outcomeOf: (query: Query) => Outcome | undefined,
): [Query, Outcome][] {
  return queries.flatMap((query) => {
    const outcome = outcomeOf(query);
    return outcome ? [[query, outcome] as [Query, Outcome]] : [];
  });
}

function findInTable({ form, key }: Query, table: HumanGeneTable): Outcome | undefined {
  if (form === 'name') return chooseByName(key, table.byName.get(key.toLowerCase()) ?? []);
  if (form === 'ensembl_id') return chooseByIdentifier(form, table.byEnsembl.get(key) ?? []);
  const gene = table.byId.get(key);
  return gene && chooseByIdentifier(form, [gene]);
}

/**
 * A gene's locus tag as tables write it. NCBI puts a prefix before the systematic names of some organisms:
 * `Dmel_CG4027`, `CELE_T04C12.6`, `SPOM_SPBC32H8.12C`.
 */
export function locusTagsOf({ locusTag, authorityId }: GeneRef): string[] {
  const names = new Set<string>();
  if (locusTag) {
    names.add(locusTag.replace(/^(?:Dmel|CELE|SPOM)_/i, ''));
    names.add(locusTag);
    const id = systematicId(locusTag);
    if (id) names.add(id.name);
  }
  if (authorityId) names.add(authorityId);
  return [...names];
}

/**
 * The one gene with `name` as its official symbol, or else as its locus tag, or else as an alias. Genes without the
 * name are passed over: the gene service also returns near matches. Case is ignored, except to tell apart official
 * symbols that differ in nothing else, such as the fruit fly's `h` and `H`.
 */
function chooseByName(name: string, genes: GeneRef[]): Outcome | undefined {
  const wanted = name.toLowerCase();
  const isWanted = (other: string) => other.toLowerCase() === wanted;
  const official = genes.filter(({ symbol }) => symbol !== undefined && isWanted(symbol));
  const systematic = systematicId(name)?.name.toLowerCase();
  const exact = genes.filter((gene) => locusTagsOf(gene).some(isWanted));
  const tagged =
    exact.length || !systematic
      ? exact
      : genes.filter((gene) => locusTagsOf(gene).some((id) => id.toLowerCase() === systematic));
  const [named, as] =
    official.length > 0 ? [official, 'symbol' as const] : [tagged, 'locus_tag' as const];
  const aliased = genes.filter((gene) => !named.includes(gene) && gene.synonyms.some(isWanted));
  const sameCase = named.filter(({ symbol }) => symbol === name);

  const [gene, ...others] = sameCase.length === 1 ? sameCase : named.length > 0 ? named : aliased;
  if (!gene) return;
  if (others.length > 0) return { status: 'ambiguous', candidates: [gene, ...others] };
  return named.length > 0
    ? { status: 'resolved', gene, as, alsoAliasOf: aliased }
    : { status: 'resolved', gene, as: 'alias', alsoAliasOf: [] };
}

function chooseByIdentifier(as: 'gene_id' | 'ensembl_id', genes: GeneRef[]): Outcome | undefined {
  const [gene, ...others] = genes;
  if (!gene) return;
  if (others.length > 0) return { status: 'ambiguous', candidates: genes };
  return { status: 'resolved', gene, as, alsoAliasOf: [] };
}

async function findByName(
  queries: Query[],
  organism: string,
  ctx: Context,
): Promise<[Query, Outcome][]> {
  const safe = queries.filter(({ key }) => PATH_SAFE_NAME.test(key) && hasLetterOrDigit(key));
  const taxon = encodeURIComponent(organism.trim());
  const reports = await inBatches(safe, BATCH_SIZE, (batch) => {
    const names = batch.map(({ key }) => encodeURIComponent(key)).join(',');
    return readReports(`gene/symbol/${names}/taxon/${taxon}`, ctx);
  });
  const genes = distinctGenes(reports);
  return pairs(safe, ({ key }) => chooseByName(key, genes));
}

/** A Gene ID that was merged into another resolves to the other. One of another organism is unknown in this one. */
async function findByGeneId(
  queries: Query[],
  organism: string,
  ctx: Context,
): Promise<[Query, Outcome][]> {
  const valid = queries.filter(({ key }) => isGeneId(key));
  const reports = await reportsById(
    valid.map(({ key }) => key),
    ctx,
  );
  return pairs(valid, ({ key }) =>
    chooseByIdentifier(
      'gene_id',
      reports
        .filter((report) => report.queries.includes(key) && isOfOrganism(report, organism))
        .map(({ gene }) => gene),
    ),
  );
}

/** Whether a gene's organism is `organism`, or a strain or subspecies of it, or the species of such a one. */
function isOfOrganism({ gene, organism: name = '' }: Report, organism: string): boolean {
  const wanted = organism.trim().toLowerCase();
  if (isTaxId(wanted)) return gene.taxId === Number(wanted);
  const actual = name.toLowerCase();
  return `${actual} `.startsWith(`${wanted} `) || `${wanted} `.startsWith(`${actual} `);
}

/**
 * Finds genes through Entrez, whose organism filter takes in the strains of a species and whose terms hold any
 * character. It matches loosely, so the gene records it leads to decide.
 */
async function searchGenes(
  queries: Query[],
  organism: string,
  ctx: Context,
): Promise<[Query, Outcome][]> {
  const searchable = queries.filter(({ key }) => hasLetterOrDigit(key));
  const taxon = organism.trim();
  const inOrganism = isTaxId(taxon)
    ? `txid${taxon}[Organism]`
    : `"${searchPhrase(taxon)}"[Organism]`;
  const reports = await inBatches(searchable, SEARCH_BATCH_SIZE, async (batch) => {
    const anyOf = batch
      .map(({ form, key }) => {
        const systematic = form === 'name' && systematicId(key);
        if (systematic) {
          const names = new Set([key, systematic.tag]);
          return [...names].map((name) => `"${searchPhrase(name)}"[All Fields]`).join(' OR ');
        }
        const term = form === 'gene_id' ? key : `"${searchPhrase(key)}"`;
        return `${term}[${SEARCH_FIELDS[form]}]`;
      })
      .join(' OR ');
    const params = {
      db: 'gene',
      term: `(${anyOf}) AND ${inOrganism} AND alive[prop]`,
      retmax: SEARCH_RESULTS,
    };
    const { esearchresult } = await getServices().http.eutils('esearch', params, SearchSchema, ctx);
    return await reportsById(esearchresult.idlist, ctx);
  });
  const genes = distinctGenes(reports);
  return pairs(searchable, ({ form, key }) => {
    if (form === 'name') return chooseByName(key, genes);
    const holds = ({ geneId, ensemblIds }: GeneRef) =>
      form === 'gene_id' ? geneId === key : ensemblIds.includes(key);
    return chooseByIdentifier(form, genes.filter(holds));
  });
}

/** Text inside a quoted search term, without the characters that would end it. */
function searchPhrase(text: string): string {
  return text.replace(/["[\]]/g, ' ');
}

/** No gene is named by punctuation alone, and `.` or `..` would change the path of a request. */
function hasLetterOrDigit(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

function reportsById(geneIds: string[], ctx: Context): Promise<Report[]> {
  return inBatches(geneIds, BATCH_SIZE, (batch) => readReports(`gene/id/${batch.join(',')}`, ctx));
}

async function inBatches<T, R>(
  items: T[],
  size: number,
  read: (batch: T[]) => Promise<R[]>,
): Promise<R[]> {
  const batches = Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );
  return (await Promise.all(batches.map(read))).flat();
}

function distinctGenes(reports: Report[]): GeneRef[] {
  return [...new Map(reports.map(({ gene }) => [gene.geneId, gene])).values()];
}

/** Every page of an answer. An organism the service does not know has no reports. */
async function readReports(path: string, ctx: Context): Promise<Report[]> {
  const reports: Report[] = [];
  let pageToken: string | undefined;
  do {
    const page = new URLSearchParams({
      page_size: '1000',
      ...(pageToken && { page_token: pageToken }),
    });
    const answer = await getServices().http.datasets(`${path}?${page}`, AnswerSchema, ctx);
    const failed = answer.messages?.some(
      ({ error }) => error && !error.gene_error_code?.startsWith('INVALID_TAXON'),
    );
    if (failed) throw unrecognizedAnswer(DATASETS_HOST);

    for (const { gene, query = [] } of answer.reports ?? []) {
      // A discontinued Gene ID is reported without an organism.
      if (!gene?.tax_id) continue;
      const { authority, identifier } = gene.nomenclature_authority ?? {};
      const family = identifier && systematicId(identifier)?.family;
      const confirmed =
        (family === 'flybase' && authority === 'FLYBASE') ||
        (family === 'wormbase' && authority === 'WormBase');
      reports.push({
        queries: query,
        organism: gene.taxname,
        gene: {
          taxId: Number(gene.tax_id),
          geneId: gene.gene_id,
          ...(gene.symbol && { symbol: gene.symbol }),
          ...(gene.locus_tag && { locusTag: gene.locus_tag }),
          ...(confirmed && identifier && { authorityId: identifier }),
          synonyms: gene.synonyms ?? [],
          ensemblIds: gene.ensembl_gene_ids ?? [],
          ...(gene.description && { description: gene.description }),
        },
      });
    }
    pageToken = answer.next_page_token;
  } while (pageToken);
  return reports;
}
