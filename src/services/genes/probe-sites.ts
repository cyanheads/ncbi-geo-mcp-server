/**
 * @fileoverview Coordinates and transcript-specific regions of Illumina methylation probes.
 * @module services/genes/probe-sites
 */

import type { FeatureAnnotation, ProbeSite } from '@/services/ncbi/types.js';

/** A probe may have coordinates even when no gene is named. */
export type Probe = { site: ProbeSite } & Pick<FeatureAnnotation, 'transcripts'>;

const MISSING = new Set(['', '0', 'NA', 'N/A', 'NaN', '---', '--', '-', '.', 'null']);

/** Bind the positions once per platform. The reference build can change between rows. */
export function probeReader(header: string[], keep: (s: string) => string) {
  const columns = header.map((name) => name.toLowerCase().replaceAll('_', ''));
  const chr = columns.indexOf('chr');
  const pos = columns.indexOf('mapinfo');
  const build = columns.indexOf('genomebuild');
  if (chr < 0 || pos < 0 || build < 0) return;
  const gene = columns.indexOf('ucscrefgenename');
  const group = columns.indexOf('ucscrefgenegroup');
  const relation = columns.indexOf('relationtoucsccpgisland');
  return (cells: string[]): Probe | undefined => {
    const chromosome = (cells[chr] ?? '').trim().replace(/^chr/i, '');
    const genomeBuild = (cells[build] ?? '').trim();
    const raw = cells[pos]?.trim() ?? '';
    const position = Number(raw);
    if (
      MISSING.has(chromosome) ||
      MISSING.has(genomeBuild) ||
      !/^\d+$/.test(raw) ||
      !Number.isSafeInteger(position) ||
      position < 1
    )
      return;
    const island = cells[relation];
    const probe: Probe = {
      site: {
        chromosome: keep(chromosome),
        genomeBuild: keep(genomeBuild),
        position,
        ...(island && !MISSING.has(island.trim()) && { island: keep(island) }),
      },
    };
    const name = cells[gene];
    const region = cells[group];
    if (!name || !region) return probe;
    const names = name.split(';').map((value) => keep(value.trim()));
    const regions = region.split(';').map((value) => keep(value.trim()));
    if (names.every((value) => MISSING.has(value))) return probe;
    const distinct = [...new Set(regions.filter((value) => !MISSING.has(value)))];
    if (distinct.length) probe.site.geneRegions = distinct;
    if (
      names.length === regions.length &&
      new Set(names).size > 1 &&
      distinct.length > 1 &&
      regions.every((value) => !MISSING.has(value))
    ) {
      probe.transcripts = { names, regions };
    }
    return probe;
  };
}
