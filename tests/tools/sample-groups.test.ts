/**
 * @fileoverview Tests for groups of samples: from attribute values, and from a caller's own lists.
 * @module tests/tools/sample-groups.test
 */

import { describe, expect, it } from 'vitest';
import {
  groupByAttributes,
  listedGroups,
  problemInGroups,
  readGroups,
} from '@/mcp-server/tools/sample-groups.js';
import { keyAttributes, selectSamples } from '@/services/geo/attributes.js';
import { sampleRecord, softRecords } from '@/services/geo/soft-parser.js';
import { VIEWER_HOST } from '@/services/ncbi/hosts.js';
import type { SampleSheet } from '@/services/ncbi/types.js';
import { type SampleSpec, softSamples } from '../helpers/geo-records.js';

/** A sheet of samples with these characteristics, read from their records as the server reads them. */
async function sheetOf(samples: SampleSpec[]): Promise<SampleSheet> {
  const records = [];
  for await (const { fields } of softRecords(softSamples('GSE900', samples).split('\r\n'))) {
    records.push(sampleRecord(fields, VIEWER_HOST));
  }
  const keyed = keyAttributes(records, new Map());
  return {
    studies: ['GSE900'],
    platforms: ['GPL1'],
    organisms: [],
    sources: [],
    gaps: [],
    ...keyed,
  };
}

const withCells = (...cells: string[][]) =>
  sheetOf(cells.map((characteristics, n) => ({ gsm: `GSM${n + 1}`, characteristics })));

describe('groupByAttributes', () => {
  const groupsOf = (sheet: SampleSheet, ...keys: string[]) =>
    groupByAttributes(sheet, sheet.samples, keys).groups.map(({ id, name, gsms }) => [
      id,
      name,
      [...gsms],
    ]);

  it('leaves a sample that lacks one of the attributes out of every group', async () => {
    const sheet = await withCells(
      ['treatment: drug', 'sex: F'],
      ['treatment: none', 'sex: F'],
      ['treatment: drug'],
      ['treatment: drug', 'sex: F'],
    );
    expect(groupsOf(sheet, 'treatment', 'sex')).toEqual([
      ['g1', 'drug / F', ['GSM1', 'GSM4']],
      ['g2', 'none / F', ['GSM2']],
    ]);
    expect(groupByAttributes(sheet, sheet.samples, ['Treatment']).groups[0]?.by).toEqual([
      { key: 'treatment', value: 'drug' },
    ]);
  });

  it('counts the spellings of a value as one, by the most common of them', async () => {
    const sheet = await withCells(
      ['tissue: lymph  node', 'sex: Male'],
      ['tissue: lymph node', 'sex: Male'],
      ['tissue: lymph node', 'sex: female'],
      ['tissue: kidney', 'sex: Male'],
      ['tissue: kidney', 'sex: Male '],
    );
    const { groups, spellings } = groupByAttributes(sheet, sheet.samples, ['tissue', 'sex']);
    expect(groups.map(({ by, gsms }) => [by?.map(({ value }) => value), [...gsms]])).toEqual([
      [
        ['kidney', 'Male'],
        ['GSM4', 'GSM5'],
      ],
      [['lymph node', 'female'], ['GSM3']],
      [
        ['lymph node', 'Male'],
        ['GSM1', 'GSM2'],
      ],
    ]);
    expect(spellings).toEqual([
      { key: 'tissue', values: ['lymph node', 'lymph  node'] },
      { key: 'sex', values: ['Male', 'Male '] },
    ]);
  });

  it('keeps values apart that differ in letter case, and names them', async () => {
    // GSE291534 has these three genotypes. The sources of GSE1009 are `Kidney` once and `kidney` five times.
    const sheet = await withCells(
      ['genotype: Gg', 'source: kidney'],
      ['genotype: GG', 'source: Kidney'],
      ['genotype: gg', 'source: kidney'],
      ['genotype: Gg', 'source: liver'],
      ['genotype: Gg ', 'source: kidney'],
    );
    const one = groupByAttributes(sheet, sheet.samples, ['genotype']);
    expect(Object.fromEntries(one.groups.map(({ name, gsms }) => [name, [...gsms]]))).toEqual({
      GG: ['GSM2'],
      Gg: ['GSM1', 'GSM4', 'GSM5'],
      gg: ['GSM3'],
    });
    expect(one.spellings).toEqual([{ key: 'genotype', values: ['Gg', 'Gg '] }]);
    expect(one.casings).toEqual([{ key: 'genotype', values: ['Gg', 'GG', 'gg'] }]);

    const crossed = groupByAttributes(sheet, sheet.samples, ['genotype', 'source']);
    expect(crossed.groups).toHaveLength(4);
    expect(crossed.casings).toEqual([
      { key: 'genotype', values: ['Gg', 'GG', 'gg'] },
      { key: 'source', values: ['kidney', 'Kidney'] },
    ]);
  });

  it('holds the samples that where selects with the name of the group', async () => {
    const sheet = await withCells(['dose: 5 µM'], ['dose: 5 μM'], ['dose: 50 µM']);
    const { groups } = groupByAttributes(sheet, sheet.samples, ['dose']);
    for (const { by = [], gsms } of groups) {
      const where = by.map(({ key, value }) => ({ attribute: key, values: [value] }));
      expect(selectSamples(sheet, { where }).map(({ gsm }) => gsm)).toEqual([...gsms]);
    }
    expect(groups).toHaveLength(2);
  });

  it('joins values that differ only by an accent, and keeps signs and letters apart', async () => {
    const sheet = await withCells(
      ['state: naïve', 'cell: MØ', 'rule: ≠ 5'],
      ['state: naive', 'cell: Mo', 'rule: = 5'],
      ['state: naïve', 'cell: mø', 'rule: = 5'],
    );
    const { groups, spellings } = groupByAttributes(sheet, sheet.samples, ['state']);
    expect(groups.map(({ name, gsms }) => [name, [...gsms]])).toEqual([
      ['naïve', ['GSM1', 'GSM2', 'GSM3']],
    ]);
    expect(spellings).toEqual([{ key: 'state', values: ['naïve', 'naive'] }]);
    expect(groupsOf(sheet, 'cell')).toHaveLength(3);
    expect(groupsOf(sheet, 'rule')).toHaveLength(2);
  });

  it('names no spelling when each value has one', async () => {
    const sheet = await withCells(['sex: F'], ['sex: M'], ['sex: F']);
    const { spellings, casings } = groupByAttributes(sheet, sheet.samples, ['sex']);
    expect([spellings, casings]).toEqual([[], []]);
  });

  it('orders numbers by size, alone and inside text', async () => {
    const sheet = await withCells(
      ['dose: 10', 'time: 24 h'],
      ['dose: 9.5', 'time: 6 h'],
      ['dose: -1', 'time: 0 h'],
    );
    expect(groupsOf(sheet, 'dose').map(([, name]) => name)).toEqual(['-1', '9.5', '10']);
    expect(groupsOf(sheet, 'time').map(([, name]) => name)).toEqual(['0 h', '6 h', '24 h']);
  });

  it('refuses an attribute the sheet lacks', async () => {
    const sheet = await withCells(['sex: F']);
    expect(() => groupsOf(sheet, 'dose')).toThrow('no attribute "dose"');
  });
});

describe("a caller's own groups", () => {
  it('drops blank entries, and reads accessions in any case, each once', () => {
    const groups = readGroups([
      { name: ' ', samples: ['', ' '] },
      { name: 'case', samples: ['gsm1', 'GSM1', '', 'GSM2'] },
    ]);
    expect(groups).toEqual([{ name: 'case', samples: ['GSM1', 'GSM2'] }]);
    expect(listedGroups(groups)).toEqual([
      { id: 'g1', name: 'case', gsms: new Set(['GSM1', 'GSM2']) },
    ]);
  });

  it.each([
    [[{ name: '', samples: ['GSM1'] }], 'The group of GSM1 has no name.'],
    [[{ name: 'case', samples: [] }], 'The group "case" lists no samples.'],
    [
      [
        { name: 'case', samples: ['GSM1', 'GSM2'] },
        { name: 'control', samples: ['GSM2'] },
      ],
      'In more than one group: GSM2.',
    ],
    [[{ name: 'case', samples: ['GSM1'] }], undefined],
  ])('names what keeps %j from being used', (groups, problem) => {
    expect(problemInGroups(groups)).toBe(problem);
  });
});
