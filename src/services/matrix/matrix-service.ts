/**
 * @fileoverview A study's matrices with values: NCBI's RNA-seq count files and the Series Matrix of each array platform.
 * @module services/matrix/matrix-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { HUMAN_TAX_ID } from '@/services/genes/human-gene-table.js';
import { systematicKey } from '@/services/genes/systematic-ids.js';
import { entrezUid } from '@/services/ncbi/accession.js';
import { optionalPart } from '@/services/ncbi/call-budget.js';
import { modifiedDate } from '@/services/ncbi/dates.js';
import { ExpiringCache } from '@/services/ncbi/expiring-cache.js';
import { STATIC_HOST } from '@/services/ncbi/hosts.js';
import { largeReadSlot } from '@/services/ncbi/large-reads.js';
import { MATRIX_FILE_LIMITS } from '@/services/ncbi/limits.js';
import { contentLength, decodedChunks, textLines } from '@/services/ncbi/read-body.js';
import { retryRead } from '@/services/ncbi/retry-read.js';
import type {
  Gap,
  MatrixHeader,
  MatrixRef,
  MatrixRowIds,
  MatrixRows,
  RemoteFile,
} from '@/services/ncbi/types.js';
import { upstreamUnavailable } from '@/services/ncbi/upstream-errors.js';
import { getServices, type MatrixService } from '@/services/services.js';
import { countFileSamples, type MatrixRow, matrixRows } from './matrix-reader.js';

const HOUR_MS = 60 * 60 * 1000;

/** The name of the gap {@link MatrixService.locate} adds when it cannot tell whether NCBI made counts for a study. */
export const NCBI_COUNTS_PART = 'NCBI counts';

/** Enough of a count file for a header of tens of thousands of samples. */
const HEADER_RANGE = `bytes=0-${256 * 1024 - 1}`;

/** The kinds of count file, in the order they are listed. */
const COUNT_KINDS = [
  { valueType: 'tpm', name: 'norm_counts_TPM' },
  { valueType: 'fpkm', name: 'norm_counts_FPKM' },
  { valueType: 'raw_count', name: 'raw_counts' },
] as const satisfies { valueType: MatrixRef['valueType']; name: string }[];

/** Builds the matrix service and its cache of extracted rows. */
export function createMatrixService(): MatrixService {
  const extracted = new ExpiringCache<MatrixRows>({
    maxAgeMs: HOUR_MS,
    maxEntries: 50,
    weight: { max: 20_000_000, weigh: ({ rows, totals }) => (rows.size + 1) * totals.length },
  });

  return {
    /**
     * Count files first, then one Series Matrix per platform; those with an empty table are left out. Gaps name what
     * could not be read, so an empty list with a gap does not say that the study has no matrix.
     */
    async locate(gse, ctx) {
      const [counts, series] = await Promise.all([locateCounts(gse, ctx), locateSeries(gse, ctx)]);
      // Only human studies have count files, so not knowing about them matters to no other study.
      const isHuman = series.taxIds.length === 0 || series.taxIds.includes(HUMAN_TAX_ID);
      return {
        matrices: [...counts.matrices, ...series.matrices],
        gaps: [...(isHuman ? counts.gaps : []), ...series.gaps],
      };
    },

    /** Reads the whole file, whatever `featureIds` asks for. An ID the file does not have is not in `rows`. */
    async extract(ref, featureIds, ctx) {
      const key = JSON.stringify([
        ref.url,
        ref.fileDate,
        ref.compressedBytes,
        ref.sampleIds,
        [...featureIds].sort(),
        featureIds.systematicIds && [...featureIds.systematicIds].sort(),
      ]);
      const known = extracted.get(key);
      if (known) return copyOf(known);

      using _slot = await largeReadSlot(ctx);
      const read = await retryRead(`read ${ref.url}`, ctx, () =>
        collect(readFile(ref, ctx), ref.sampleIds.length, featureIds),
      );
      extracted.set(key, copyOf(read));
      return read;
    },

    /**
     * Every row, in file order. Holds a large-read slot and the download until the loop over it ends, so finish or
     * leave that loop. The read is not repeated when it breaks off.
     */
    async *rows(ref, ctx) {
      using _slot = await largeReadSlot(ctx);
      yield* readFile(ref, ctx);
    },
  };
}

async function* readFile(ref: MatrixRef, ctx: Context): AsyncGenerator<MatrixRow> {
  const response = await openFile(ref.url, {}, ctx);
  yield* matrixRows(textLines(decodedChunks(response, MATRIX_FILE_LIMITS, ctx)), ref);
}

async function openFile(url: string, opts: { range?: string }, ctx: Context): Promise<Response> {
  const response = await getServices().http.staticFile(url, { ...opts, allow404: true }, ctx);
  if (!response) throw upstreamUnavailable(STATIC_HOST, 'no longer has this matrix file');
  return response;
}

async function collect(
  matrix: AsyncIterable<MatrixRow>,
  sampleCount: number,
  featureIds: MatrixRowIds,
): Promise<MatrixRows> {
  const rows: MatrixRows['rows'] = new Map();
  const sums = new Float64Array(sampleCount);
  const measured = new Uint32Array(sampleCount);
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let missing = 0;

  for await (const { featureId, values } of matrix) {
    for (let sample = 0; sample < sampleCount; sample++) {
      const value = values[sample] ?? null;
      if (value === null) {
        missing++;
        continue;
      }
      sums[sample] = (sums[sample] ?? 0) + value;
      measured[sample] = (measured[sample] ?? 0) + 1;
      if (value < min) min = value;
      if (value > max) max = value;
    }
    if (!featureIds.has(featureId)) {
      const key = featureIds.systematicIds && systematicKey(featureId);
      if (!key || !featureIds.systematicIds?.has(key)) continue;
    }
    // One of the two rows would hide the other.
    if (rows.has(featureId)) {
      throw upstreamUnavailable(STATIC_HOST, 'sent a matrix with two rows of the same ID');
    }
    // A copy: a slice of the line would keep the text it was cut from in memory.
    rows.set(Buffer.from(featureId).toString(), values);
  }

  return {
    rows,
    ...(min <= max && { range: { min, max, missing } }),
    // A sample without one value has no sum, and zero would read as one.
    totals: Array.from(sums, (sum, sample) => (measured[sample] ? sum : Number.NaN)),
  };
}

function copyOf({ rows, range, totals }: MatrixRows): MatrixRows {
  return {
    rows: new Map([...rows].map(([featureId, values]) => [featureId, [...values]])),
    ...(range && { range: { ...range } }),
    totals: [...totals],
  };
}

interface Located {
  gaps: Gap[];
  matrices: MatrixRef[];
}

async function locateCounts(study: string, ctx: Context): Promise<Located> {
  const gaps: Gap[] = [];
  const files = await optionalPart(NCBI_COUNTS_PART, gaps, ctx, (part) =>
    getServices().listing.ncbiCounts(study, part),
  );
  const matrices = await Promise.all(
    COUNT_KINDS.map(async ({ valueType, name }) => {
      const file = files?.find((candidate) => candidate.name.startsWith(`${study}_${name}_`));
      return (
        file &&
        (await optionalPart(`${NCBI_COUNTS_PART}: ${file.name}`, gaps, ctx, (part) =>
          readCountHeader(study, valueType, file, part),
        ))
      );
    }),
  );
  return { matrices: matrices.filter((matrix) => matrix !== undefined), gaps };
}

/** The file's samples, from its first line, with its exact size and date. */
async function readCountHeader(
  study: string,
  valueType: MatrixRef['valueType'],
  { url, date }: RemoteFile,
  ctx: Context,
): Promise<MatrixRef | undefined> {
  if (!url) return;
  return await retryRead(`read the header of ${url}`, ctx, async () => {
    const response = await openFile(url, { range: HEADER_RANGE }, ctx);
    const fileDate = modifiedDate(response) ?? date;
    const compressedBytes = storedBytes(response);
    for await (const line of textLines(decodedChunks(response, MATRIX_FILE_LIMITS, ctx))) {
      const sampleIds = countFileSamples(line);
      if (!sampleIds) break;
      return {
        source: 'ncbi_counts',
        study,
        valueType,
        organisms: ['Homo sapiens'],
        url,
        ...(fileDate && { fileDate }),
        ...(compressedBytes !== undefined && { compressedBytes }),
        sampleIds,
      };
    }
    throw upstreamUnavailable(STATIC_HOST, 'sent a count file without its sample names');
  });
}

/** The whole file's size, also when the answer is a range of it. */
function storedBytes(response: Response): number | undefined {
  const total = /\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1];
  return total === undefined ? contentLength(response) : Number(total);
}

/** `taxIds` holds the organisms of every platform of the study, empty when no matrix header could be read. */
async function locateSeries(study: string, ctx: Context): Promise<Located & { taxIds: number[] }> {
  const { headers, gaps } = await getServices().sheets.headers(study, ctx);
  const filled = headers.filter(({ rowCount }) => rowCount > 0);
  const organisms = await platformOrganisms(filled, ctx);
  return {
    matrices: filled.map((header): MatrixRef => {
      const { platform, url, fileDate, compressedBytes, rowCount, sampleIds } = header;
      return {
        source: 'series_matrix',
        study: header.study,
        platform,
        valueType: 'submitter',
        organisms: organisms.byPlatform.get(platform) ?? [],
        url,
        ...(fileDate && { fileDate }),
        ...(compressedBytes !== undefined && { compressedBytes }),
        ...(header.firstRowIds && { firstRowIds: header.firstRowIds }),
        rowCount,
        sampleIds,
      };
    }),
    gaps: [...gaps, ...organisms.gaps],
    taxIds: headers.flatMap(({ studyTaxIds }) => studyTaxIds),
  };
}

/**
 * What GEO calls the organism of designed sequences, such as an array of the microRNAs of several species, by name
 * and by taxonomy ID. NCBI has no genes for it.
 */
const DESIGNED_SEQUENCES: ReadonlySet<string> = new Set(['synthetic construct', '32630']);

/**
 * Each platform's own organisms, from its Entrez summary. A matrix header lists those of every platform in the
 * study, so it stands in for a missing summary only when it names one; it gives a taxonomy ID, which the gene
 * service takes as well as a name. The samples' organisms take the place of designed sequences.
 */
async function platformOrganisms(
  headers: MatrixHeader[],
  ctx: Context,
): Promise<{ byPlatform: Map<string, string[]>; gaps: Gap[] }> {
  const byPlatform = new Map<string, string[]>();
  const gaps: Gap[] = [];
  if (headers.length === 0) return { byPlatform, gaps };

  const part = 'platform organisms';
  const summaries = await optionalPart(part, gaps, ctx, (partCtx) =>
    getServices().entrez.summaries(
      headers.map(({ platform }) => entrezUid(platform)),
      partCtx,
    ),
  );
  for (const { platform, studyTaxIds } of headers) {
    const named = summaries?.get(entrezUid(platform))?.organisms ?? [];
    const [taxId, ...others] = new Set(studyTaxIds);
    if (named.length > 0) byPlatform.set(platform, [...named]);
    else if (taxId !== undefined && others.length === 0) byPlatform.set(platform, [String(taxId)]);
    else if (summaries) gaps.push({ part, reason: `NCBI has no organism for ${platform}.` });
  }
  for (const [platform, own] of byPlatform) {
    if (!own.some((organism) => DESIGNED_SEQUENCES.has(organism))) continue;
    const ofSamples = headers
      .filter((header) => header.platform === platform)
      .flatMap(({ sampleOrganisms }) => sampleOrganisms);
    const withGenes = [own, [...new Set(ofSamples)]]
      .map((organisms) => organisms.filter((organism) => !DESIGNED_SEQUENCES.has(organism)))
      .find((organisms) => organisms.length > 0);
    if (withGenes) byPlatform.set(platform, withGenes);
  }
  return { byPlatform, gaps };
}
