/**
 * @fileoverview Tests for reading microRNA names and miRBase accessions, in the forms GEO's platform tables and callers write them.
 * @module tests/services/genes/microrna-names.test
 */

import { describe, expect, it } from 'vitest';
import {
  canNameGene,
  isMicroRna,
  type MicroRnaName,
  nearMicroRnas,
  readMicroRnaCell,
  readMicroRnaName,
  readMicroRnaQuery,
  readMicroRnaRowId,
} from '@/services/genes/microrna-names.js';

const nameOf = (text: string) => readMicroRnaName(text) as MicroRnaName;
const isSame = (one: string, other: string) => nameOf(one).key === nameOf(other).key;
const textsOf = (names: readonly MicroRnaName[] = []) => names.map(({ text }) => text);

describe('readMicroRnaName', () => {
  it.each([
    ['hsa-miR-21-5p', 'HSA-MIR-21-5P'],
    ['hsa-miR-21-5p', 'hsa-mir-21-5p'],
    ['hsa-miR-21-5p', 'hsa-miR21-5p'],
    ['hsa-miR-21*', 'hsa-miR-21-star'],
    ['hsa-miR-21*', 'hsa-miR-21#'],
    ['hsa-let-7a', 'HSA-LET-7A'],
    ['hsa-miR-155', 'has-miR-155'],
    ['hsa-miR-16', 'hsa-miR-0016'],
    ['ebv-miR-BART1-3p', 'ebv-miR-bart1-3p'],
    ['ath-miR159a', 'ath-miR-159a'],
  ])('takes %s and %s for one name', (one, other) => {
    expect(isSame(one, other)).toBe(true);
  });

  it.each([
    ['hsa-miR-21', 'hsa-mir-21'],
    ['hsa-miR-21', 'HSA-MIR-21'],
    ['hsa-mir-21', 'HSA-MIR-21'],
    ['hsa-miR-21', 'hsa-miR-21-5p'],
    ['hsa-miR-21-5p', 'hsa-miR-21-3p'],
    ['hsa-miR-21', 'hsa-miR-21*'],
    ['hsa-miR-21-5p', 'mmu-miR-21-5p'],
    ['hsa-miR-21-5p', 'miR-21-5p'],
    ['mmu-miR-21-5p', 'mmu-miR-21a-5p'],
    ['hsa-miR-92a-1-5p', 'hsa-miR-92a-2-5p'],
    ['mmu-miR-1982.1-3p', 'mmu-miR-1982.2-3p'],
    ['hsa-miR-103', 'hsa-miR-103-as'],
  ])('keeps %s and %s apart', (one, other) => {
    expect(isSame(one, other)).toBe(false);
  });

  it.each([
    ['hsa-miR-21', 'mature'],
    ['hsa-mir-21-5p', 'mature'],
    ['hsa-let-7a', 'mature'],
    ['hsa-mir-21', 'stem_loop'],
    ['hsa-let-7a-1', 'stem_loop'],
    ['HSA-MIR-21', 'unclear'],
  ])('reads %s as %s', (text, form) => {
    expect(nameOf(text).form).toBe(form);
  });

  it.each([
    'MIR21',
    'mir21',
    'MIRLET7B',
    'let-7',
    'let-60',
    'lin-4',
    'lin-28',
    'bantam',
    'cel-let-60',
    'miRNA',
    'miRNA-4_0',
    'miRBase',
    'hsa-miRPlus-F1253',
    'hsa-miR-21-4373090',
    'rev-has-mir-93',
    'PREDICTED_MIR88',
    'TP53',
    '',
  ])('takes %j for no microRNA', (text) => {
    expect(readMicroRnaName(text)).toBeUndefined();
  });
});

describe('isMicroRna', () => {
  it.each([
    'hsa-miR-21-5p',
    'hsa-miR-21',
    'hsa-let-7a',
    'miR-21-5p',
    'let-7b-5p',
    'HSA-MIR-21-5P',
    'hsa-miR-21-star',
    'hsa‑miR‑21‑5p',
    'mimat0000076',
    'MI0000077',
    'cel-lin-4',
  ])('is true of %s', (input) => {
    expect(isMicroRna(input)).toBe(true);
  });

  it.each([
    'hsa-mir-21',
    'mir-21',
    'miR-21',
    'MIR-21',
    'HSA-MIR-21',
    'let-7a',
    'hsa-let-7a-1',
    'MIR21',
    'MIMAT76',
  ])('leaves %s to the gene lookup', (input) => {
    expect(isMicroRna(input)).toBe(false);
  });

  it('tells a stem-loop by its accession', () => {
    expect(readMicroRnaQuery('mi0000077')).toEqual({ accession: 'MI0000077', isStemLoop: true });
    expect(readMicroRnaQuery('mimat0000076')).toEqual({
      accession: 'MIMAT0000076',
      isStemLoop: false,
    });
  });
});

describe('readMicroRnaCell', () => {
  /** Cells of GPL7723, GPL8178, GPL11038, GPL26525, GPL19924, GPL14766, GPL16384, and GPL11432. */
  it.each([
    ['hsa-miR-21/mmu-miR-21/rno-miR-21', ['hsa-miR-21', 'mmu-miR-21', 'rno-miR-21'], []],
    ['hsa-miR-320d,hsa-miR-320b', ['hsa-miR-320d', 'hsa-miR-320b'], []],
    ['dre-let-7b::hsa-let-7b', ['dre-let-7b', 'hsa-let-7b'], []],
    ['rno-miR-322-3p_mmu-miR-322-3p', ['rno-miR-322-3p', 'mmu-miR-322-3p'], []],
    ['rno-miR-20a+rno-miR-20b-5p', ['rno-miR-20a', 'rno-miR-20b-5p'], []],
    ['MIR-21*: HSA-MIR-21*', ['MIR-21*', 'HSA-MIR-21*'], []],
    ['aae-mir-1000-1 // aae-mir-1000-2', ['aae-mir-1000-1', 'aae-mir-1000-2'], []],
    ['hsa-miRPlus-D1120/mmu-miR-383', ['mmu-miR-383'], []],
    ['-/MIMAT0000748/MIMAT0003114', [], ['MIMAT0000748', 'MIMAT0003114']],
    ['"MIMAT0014261,MIMAT0014429"', [], ['MIMAT0014261', 'MIMAT0014429']],
  ])('reads %s', (cell, names, accessions) => {
    const read = readMicroRnaCell(cell);
    expect(textsOf(read?.names)).toEqual(names);
    expect(read?.accessions).toEqual(accessions);
  });

  it('does not take a stem-loop for a mature microRNA where the names beside it are of stem-loops', () => {
    // A probe of GPL570.
    const read = readMicroRnaCell('hsa-let-7a-3 /// hsa-let-7b /// hsa-mir-4763 ///');
    expect(textsOf(read?.names)).toEqual(['hsa-let-7a-3', 'hsa-mir-4763']);
  });

  it('passes over a retired name and the accession after it, which can be of another microRNA', () => {
    // GPL17982.
    const read = readMicroRnaCell(
      'mir|rno-let-7e-3p|mir|MIMAT0004706|mir|rno-let-7a-2*_v18.0|mir|MIMAT0017086',
    );
    expect(textsOf(read?.names)).toEqual(['rno-let-7e-3p']);
    expect(read?.accessions).toEqual(['MIMAT0004706']);
    expect(readMicroRnaCell('hsa-miR-801_v10.1')).toBeUndefined();
  });

  it.each([
    'cel-mir-2 // I:9372760-9372857 (-) /// cel-mir-71 // I:9379919-9380012 (-)',
    'stem-loop: hsa-let-7b',
    'mature hsa-let-7a-3p',
    'microRNA hsa-miR-17-5p',
    'hsa-miR-34a-MUT1',
    'miRBase 14.0',
    'aae-miR-1174(-0-1)T3',
    'hsa-miR-193a-3p (+++ Corrected)',
    'ref|NM_000546',
    'mir-35',
    'MIR17',
    '',
  ])('leaves %j, which says something else too', (cell) => {
    expect(readMicroRnaCell(cell)).toBeUndefined();
  });
});

describe('readMicroRnaRowId', () => {
  it.each([
    ['hsa-miR-21-star_st', ['hsa-miR-21*'], true],
    ['hsa-miR-21_st2', ['hsa-miR-21'], true],
    ['MATURE_hsa-mir-9500_at', ['hsa-miR-9500'], true],
    ['hp_hsa-mir-21_x_st', ['hsa-mir-21'], true],
    // Its name is that of a mature microRNA too, so it is not said.
    ['hp_hsa-let-7b_st', [], true],
    ['HAIRPIN_hsa-let-7b_at', [], true],
    ['hsa-miR-21*', ['hsa-miR-21*'], false],
  ])('reads %s', (id, names, isProbeSet) => {
    const read = readMicroRnaRowId(id);
    expect(textsOf(read?.names)).toEqual(names);
    expect(read?.isProbeSet).toBe(isProbeSet);
  });

  it('reads an accession and leaves any other ID', () => {
    expect(readMicroRnaRowId('MIMAT0000076_st')?.accessions).toEqual(['MIMAT0000076']);
    for (const id of ['201746_at', 'ACA10_s_st', '14qI-1_st', 'ILMN_3167151', '']) {
      expect(readMicroRnaRowId(id)).toBeUndefined();
    }
  });
});

describe('canNameGene', () => {
  it.each(['MIR21', 'TP53', 'hsa-mir-21', 'miR-21', 'hsa-miR-21', 'hsa-let-7a', 'let-7a'])(
    'takes %s for a name that NCBI can have',
    (input) => expect(canNameGene(input)).toBe(true),
  );

  // Aliases of MIR17, MIR30E, MIR139, and MIR199A1 at NCBI.
  it.each(['MIR17-5p', 'miR17-3p', 'MIR30E*', 'MIR139-3p', 'MIR-199-s'])(
    'takes %s, a strand without its species, for one too',
    (input) => expect(canNameGene(input)).toBe(true),
  );

  it.each(['hsa-miR-21-5p', 'mmu-miR-21a-3p', 'hsa-miR-21*', 'MIMAT0000076', 'MI0000077'])(
    'takes %s for none',
    (input) => expect(canNameGene(input)).toBe(false),
  );
});

describe('nearMicroRnas', () => {
  const near = (wanted: string, ...names: string[]) =>
    textsOf(nearMicroRnas(nameOf(wanted), names.map(nameOf)));

  it.each([
    ['hsa-miR-21-5p', ['hsa-miR-21', 'hsa-miR-21*', 'hsa-miR-210'], ['hsa-miR-21', 'hsa-miR-21*']],
    ['hsa-miR-21', ['hsa-miR-21-5p', 'hsa-miR-21-3p'], ['hsa-miR-21-5p', 'hsa-miR-21-3p']],
    ['mmu-miR-21-5p', ['mmu-miR-21a-5p', 'mmu-miR-21a-3p'], ['mmu-miR-21a-5p']],
    [
      'miR-21-5p',
      ['hsa-miR-21-5p', 'mmu-miR-21-5p', 'tni-miR-21'],
      ['hsa-miR-21-5p', 'mmu-miR-21-5p'],
    ],
    ['hsa-miR-21', ['MIR-21', 'HSA-MIR-21', 'MIR-21*'], ['MIR-21', 'HSA-MIR-21']],
    ['hsa-mir-21', ['hsa-miR-21', 'hsa-miR-21*'], ['hsa-miR-21', 'hsa-miR-21*']],
    ['hsa-miR-21', ['hsa-mir-21'], ['hsa-mir-21']],
    // Where the only mature name is the rarer strand's, the other strand has the name of a stem-loop.
    ['cel-miR-35-3p', ['mir-35', 'mir-35*'], ['mir-35', 'mir-35*']],
    ['hsa-miR-199a-5p', ['hsa-mir-199a', 'hsa-mir-199a*'], ['hsa-mir-199a', 'hsa-mir-199a*']],
    // GPL21572 has the names of some species with a strand and those of others without.
    ['let-7b', ['gga-let-7b', 'hsa-let-7b-5p'], ['gga-let-7b', 'hsa-let-7b-5p']],
  ])('gives what %s can also be called', (wanted, names, expected) => {
    expect(near(wanted, ...names)).toEqual(expected);
  });

  it('gives no name that is certainly another microRNA', () => {
    expect(near('hsa-miR-21-5p', 'hsa-miR-21-3p', 'mmu-miR-21a-5p')).toEqual([]);
    expect(near('hsa-miR-125a-5p', 'hsa-miR-125b-5p', 'hsa-miR-125b')).toEqual([]);
    expect(near('hsa-miR-21*', 'hsa-miR-21')).toEqual([]);
    expect(near('hsa-miR-16-1-3p', 'hsa-miR-16-2-3p')).toEqual([]);
  });
});
