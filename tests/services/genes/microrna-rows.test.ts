/**
 * @fileoverview Tests for which microRNAs a platform's rows measure and which rows a microRNA has, over rows of GEO's own tables.
 * @module tests/services/genes/microrna-rows.test
 */

import { describe, expect, it } from 'vitest';
import { type MicroRnaQuery, readMicroRnaQuery } from '@/services/genes/microrna-names.js';
import { findMicroRna, MicroRnaColumns, tellsMicroRnas } from '@/services/genes/microrna-rows.js';
import type { PlatformAnnotation } from '@/services/ncbi/types.js';

/** What is read of a table with these rows, the ID first. */
function tableOf(...rows: string[][]): PlatformAnnotation {
  const columns = new MicroRnaColumns();
  for (const [place, row] of rows.entries()) columns.add(place, row);
  const read = columns.read();
  const byFeature = new Map(
    rows.flatMap(([featureId = ''], place) => {
      const found = read.get(place);
      const row = { featureId, geneIds: [], symbols: [], ensemblIds: [], ...found };
      return found ? [[featureId, row]] : [];
    }),
  );
  return { gpl: 'GPL1', source: 'submitter', url: '', geneColumns: [], byFeature };
}
const shown = ({ byFeature }: PlatformAnnotation) =>
  Array.from(byFeature, ([id, { microRNAs }]) => [id, ...(microRNAs ?? [])]);
const find = (table: PlatformAnnotation, input: string) =>
  findMicroRna(table, readMicroRnaQuery(input) as MicroRnaQuery);
const tells = (table: PlatformAnnotation, input: string) =>
  tellsMicroRnas(table, readMicroRnaQuery(input) as MicroRnaQuery);
const none = { featureIds: [], nearNames: [] };

describe('MicroRnaColumns', () => {
  it('takes the strand from the name of an Affymetrix probe set, whose columns name the stem-loop', () => {
    // GPL8786 and GPL16384.
    const table = tableOf(
      ['hsa-miR-21_st', 'hsa-mir-21', 'hsa-mir-21'],
      ['hsa-miR-21-star_st', 'hsa-mir-21', 'hsa-mir-21'],
      ['hsa-let-7b-star_st', 'hsa-let-7b', 'hsa-let-7b'],
      ['hsa-let-7b_st', 'hsa-let-7b', 'hsa-let-7b'],
      ['hp_hsa-mir-21_st', 'hsa-mir-21', ''],
      ['hp_hsa-let-7b_st', 'hsa-let-7b', ''],
    );
    expect(shown(table)).toEqual([
      ['hsa-miR-21_st', 'hsa-miR-21'],
      ['hsa-miR-21-star_st', 'hsa-miR-21*'],
      ['hsa-let-7b-star_st', 'hsa-let-7b*'],
      ['hsa-let-7b_st', 'hsa-let-7b'],
      ['hp_hsa-mir-21_st', 'hsa-mir-21'],
    ]);
    expect(find(table, 'hsa-let-7b').featureIds).toEqual(['hsa-let-7b_st']);
    expect(find(table, 'hsa-mir-21').featureIds).toEqual(['hp_hsa-mir-21_st']);
  });

  it('does not take the stem-loop hsa-let-7b for the microRNA that had its name', () => {
    // GPL21572.
    const table = tableOf(
      ['20500115', 'MIMAT0000063', 'hsa-let-7b-5p'],
      ['20534342', 'MI0000063', 'hsa-let-7b'],
      ['20500002', 'MIMAT0001495', 'aga-let-7'],
      ['20534002', 'MI0001600', 'aga-let-7'],
    );
    expect(find(table, 'hsa-let-7b')).toEqual({ featureIds: [], nearNames: ['hsa-let-7b-5p'] });
    expect(find(table, 'aga-let-7').featureIds).toEqual(['20500002']);
    expect(find(table, 'MI0000063').featureIds).toEqual(['20534342']);
  });

  it('keeps an old name beside a stem-loop accession where no other row has the name', () => {
    // GPL11350.
    const table = tableOf(['p1', 'hsa-let-7b', 'MI0000063'], ['p2', 'hsa-let-7b*', 'MI0000063']);
    expect(find(table, 'hsa-let-7b').featureIds).toEqual(['p1']);
  });

  it('gives each species its own column', () => {
    // GPL18058.
    const table = tableOf(['147506', 'hsa-miR-21-5p', 'mmu-miR-21-5p', 'rno-miR-21']);
    expect(shown(table)).toEqual([['147506', 'hsa-miR-21-5p', 'mmu-miR-21-5p', 'rno-miR-21']]);
  });

  it('leaves out the name a probe was designed for when it measures another microRNA now', () => {
    // GPL8178: ILMN_Gene, Search_Key, TargetMatureName, and OriginalMatureName, which more of its rows have.
    const table = tableOf(
      ['ILMN_3168410', 'hsa-miR-425*', 'hsa-miR-425*', 'hsa-miR-425*', 'hsa-miR-425'],
      ['ILMN_3167721', 'hsa-miR-425', 'hsa-miR-425', 'hsa-miR-425', 'hsa-miR-425-5p'],
      ['ILMN_3167315', 'hsa-miR-649', 'hsa-miR-649', 'hsa-miR-649', 'hsa-miR-649'],
      ['ILMN_1', '', '', '', 'hsa-miR-522'],
    );
    expect(shown(table)).toEqual([
      ['ILMN_3168410', 'hsa-miR-425*'],
      ['ILMN_3167721', 'hsa-miR-425'],
      ['ILMN_3167315', 'hsa-miR-649'],
      ['ILMN_1', 'hsa-miR-522'],
    ]);
    expect(find(table, 'hsa-miR-425').featureIds).toEqual(['ILMN_3167721']);
  });

  it('reads the row ID when no column has a name', () => {
    expect(shown(tableOf(['hsa-miR-21*', 'CAACACC'], ['p2', 'mRNA']))).toEqual([
      ['hsa-miR-21*', 'hsa-miR-21*'],
    ]);
  });

  it('knows a row without a name by its accession', () => {
    const table = tableOf(['p1', 'MIMAT0000076', 'MI0000077']);
    expect(shown(table)).toEqual([['p1', 'MIMAT0000076']]);
  });

  it('finds none in a table of genes', () => {
    const table = tableOf(
      ['1', 'MIR21', 'microRNA 21'],
      ['2', 'mir-35', 'let-7'],
      ['3', 'TP53', ''],
    );
    expect(shown(table)).toEqual([]);
    expect(tells(table, 'hsa-miR-21-5p')).toBe(false);
    expect(tells(table, 'MIMAT0000076')).toBe(false);
  });
});

describe('tellsMicroRnas', () => {
  it('needs a table that has what is asked for, a name or an accession, in most rows', () => {
    // GPL8179 has names alone, GPL10993 accessions and a few names.
    const byName = tableOf(['a', 'hsa-miR-21'], ['b', 'hsa-miR-22']);
    const byAccession = tableOf(
      ['a', 'MIMAT0000076', ''],
      ['b', 'MIMAT0000077', ''],
      ['c', 'MIMAT0000078', 'hsa-miR-23a'],
    );
    expect(tells(byName, 'hsa-miR-155-5p')).toBe(true);
    expect(tells(byName, 'MIMAT0000646')).toBe(false);
    expect(tells(byAccession, 'hsa-miR-155-5p')).toBe(false);
    expect(tells(byAccession, 'MIMAT0000646')).toBe(true);
  });

  it('says nothing of mature microRNAs from the stem-loops a table of genes names', () => {
    // GPL570.
    expect(tells(tableOf(['a', 'hsa-let-7a-3'], ['b', 'hsa-mir-21']), 'hsa-miR-155')).toBe(false);
  });

  it('takes any stem-loop for the accession of one', () => {
    const table = tableOf(['a', 'MIMAT0000076'], ['b', 'MIMAT0000077'], ['c', 'MI0000060']);
    expect(tells(table, 'MI0000681')).toBe(true);
    expect(tells(tableOf(['a', 'MIMAT0000076']), 'MI0000681')).toBe(false);
  });
});

describe('findMicroRna', () => {
  const table = tableOf(
    ['a', 'hsa-miR-21/mmu-miR-21', 'MIMAT0000076/MIMAT0000530', 'MI0000077'],
    ['b', 'hsa-miR-21*', 'MIMAT0004494', 'MI0000077'],
    ['c', 'hsa-miR-21', 'MIMAT0000076', ''],
  );

  it('gives every row with the whole name or the accession, in table order', () => {
    expect(find(table, 'hsa-miR-21')).toEqual({ featureIds: ['a', 'c'], nearNames: [] });
    expect(find(table, 'mimat0000076')).toEqual({ featureIds: ['a', 'c'], nearNames: [] });
  });

  it('gives near names in place of rows', () => {
    const nearNames = ['hsa-miR-21', 'hsa-miR-21*'];
    expect(find(table, 'hsa-miR-21-5p')).toEqual({ featureIds: [], nearNames });
    expect(find(table, 'MI0000077')).toEqual({
      featureIds: [],
      nearNames: ['hsa-miR-21', 'mmu-miR-21', 'hsa-miR-21*'],
    });
  });

  it('gives nothing for a microRNA the table does not have', () => {
    expect(find(table, 'hsa-miR-155-5p')).toEqual(none);
    expect(find(table, 'MIMAT0000646')).toEqual(none);
  });
});
