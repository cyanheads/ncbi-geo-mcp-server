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
import { keyAttributes } from '@/services/geo/attributes.js';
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
    groupByAttributes(sheet, sheet.samples, keys).map(({ id, name, gsms }) => [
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
    expect(groupByAttributes(sheet, sheet.samples, ['Treatment'])[0]?.by).toEqual([
      { key: 'treatment', value: 'drug' },
    ]);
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
