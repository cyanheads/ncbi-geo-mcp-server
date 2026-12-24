/**
 * @fileoverview A stretch of a sample search read whole and counted by study, kept so that paging through the studies repeats no request.
 * @module mcp-server/tools/search-sample-scan
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import {
  type EntrezQuery,
  type Misses,
  queryAsRead,
  readMisses,
} from '@/services/entrez/query-builder.js';
import { ExpiringCache } from '@/services/ncbi/expiring-cache.js';
import { getServices } from '@/services/services.js';

/** Matching samples one scan reads. */
const SCAN_SIZE = 5_000;

const EXAMPLES_PER_STUDY = 5;

/** The matching samples of one study, among those a scan read. */
export interface StudyMatches {
  accession: string;
  exampleSamples: string[];
  matchingSamples: number;
  /** Other studies that hold some of the same samples. */
  sharedWith: string[];
}

export interface SampleScan {
  /** Samples Entrez listed for this stretch. `scanned` is lower when NCBI has no summary of some. */
  listed: number;
  misses: Misses;
  nextScanFrom?: number;
  queryAsRead: string;
  /** Whether every match of the whole search was read. */
  readAll: boolean;
  scanned: number;
  /** Most matching samples first. */
  studies: StudyMatches[];
  total: number;
}

const scans = new ExpiringCache<SampleScan>({ maxAgeMs: 15 * 60 * 1000, maxEntries: 50 });

/**
 * Reads up to 5,000 matches of a sample search from `scanFrom` on, newest release first, and counts them by study.
 * `within` holds the studies the search was limited to. The others a sample belongs to are only named in
 * `sharedWith`: the search left out the rest of their samples, so a count for them would be too low.
 */
export async function scanSamples(
  query: EntrezQuery,
  { scanFrom, within }: { scanFrom: number; within: ReadonlySet<string> | undefined },
  ctx: Context,
): Promise<SampleScan> {
  // Two searches can send the same term and differ in the studies they list: one names a study in `query`.
  const key = JSON.stringify([scanFrom, query.term, within && [...within]]);
  const known = scans.get(key);
  if (known) return known;

  const { entrez } = getServices();
  const answer = await entrez.search(query.term, { offset: scanFrom, limit: SCAN_SIZE }, ctx);
  const { total, uids } = answer;
  const samples = await entrez.summaries(uids, ctx);

  const matches = new Map<string, { samples: string[]; sharedWith: Set<string> }>();
  for (const { accession: gsm, studies } of samples.values()) {
    for (const study of studies) {
      if (within && !within.has(study)) continue;
      const match = matches.get(study) ?? { samples: [], sharedWith: new Set() };
      matches.set(study, match);
      match.samples.push(gsm);
      for (const other of studies) if (other !== study) match.sharedWith.add(other);
    }
  }

  const next = scanFrom + uids.length;
  const scan: SampleScan = {
    total,
    queryAsRead: queryAsRead(query, answer),
    misses: readMisses(query, answer),
    listed: uids.length,
    scanned: samples.size,
    readAll: samples.size === total,
    ...(next < total && { nextScanFrom: next }),
    studies: Array.from(matches, ([accession, match]) => ({
      accession,
      matchingSamples: match.samples.length,
      exampleSamples: match.samples.slice(0, EXAMPLES_PER_STUDY),
      sharedWith: [...match.sharedWith],
    })).sort((a, b) => b.matchingSamples - a.matchingSamples),
  };
  if (total > 0) scans.set(key, scan);
  return scan;
}
