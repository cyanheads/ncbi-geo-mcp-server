/**
 * @fileoverview Sample groups GEO's curators assigned, from the `^SUBSET` blocks of a DataSet file.
 * @module services/geo/curated-groups
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { staticDirectory } from '@/services/ncbi/accession.js';
import { STATIC_HOST } from '@/services/ncbi/hosts.js';
import { MATRIX_FILE_LIMITS } from '@/services/ncbi/limits.js';
import { decodedChunks, textLines } from '@/services/ncbi/read-body.js';
import { retryRead } from '@/services/ncbi/retry-read.js';
import {
  incompleteAnswer,
  unrecognizedAnswer,
  upstreamUnavailable,
} from '@/services/ncbi/upstream-errors.js';
import { getServices } from '@/services/services.js';

/** One group: the samples that share a value, such as `disease state` = `incipient AD`. */
export interface CuratedGroup {
  gsms: string[];
  type: string;
  value: string;
}

/** The groups of one DataSet, `GDS810`. The download ends where the DataSet's table begins. */
export function readCuratedGroups(dataSet: string, ctx: Context): Promise<CuratedGroup[]> {
  const path = `${staticDirectory({ kind: 'GDS', id: dataSet }, 'soft')}${dataSet}.soft.gz`;
  return retryRead(`read the groups of ${dataSet}`, ctx, async () => {
    const response = await getServices().http.staticFile(path, { allow404: true }, ctx);
    if (!response) throw upstreamUnavailable(STATIC_HOST, `has no file for ${dataSet}`);
    return parseGroups(textLines(decodedChunks(response, MATRIX_FILE_LIMITS, ctx)));
  });
}

async function parseGroups(lines: AsyncIterable<string>): Promise<CuratedGroup[]> {
  const blocks: Map<string, string>[] = [];
  let block: Map<string, string> | undefined;
  let first = true;
  for await (const line of lines) {
    if (first && !line.startsWith('^')) throw unrecognizedAnswer(STATIC_HOST);
    first = false;
    if (line === '!dataset_table_begin') return blocks.map(toGroup);
    if (line.startsWith('^')) {
      block = line.startsWith('^SUBSET') ? new Map() : undefined;
      if (block) blocks.push(block);
    }
    const [, key, value] = /^!subset_(\w+) = (.*)$/s.exec(line) ?? [];
    if (key && value) block?.set(key, value);
  }
  throw incompleteAnswer(STATIC_HOST);
}

function toGroup(block: ReadonlyMap<string, string>): CuratedGroup {
  const type = block.get('type');
  const value = block.get('description');
  if (!type || !value) throw unrecognizedAnswer(STATIC_HOST);
  return { type, value, gsms: block.get('sample_id')?.match(/GSM\d+/g) ?? [] };
}
