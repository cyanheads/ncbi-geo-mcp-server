/**
 * @fileoverview Tests for naming, finding, matching, and counting sample attributes.
 * @module tests/services/geo/attributes.test
 */

import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  findAttribute,
  keyAttributes,
  type NamedValue,
  readCharacteristic,
  selectSamples,
  summarizeAttributes,
} from '@/services/geo/attributes.js';
import { sampleRecord, softRecords } from '@/services/geo/soft-parser.js';
import { VIEWER_HOST } from '@/services/ncbi/hosts.js';
import type { SampleSheet } from '@/services/ncbi/types.js';
import { take } from '../../helpers/context.js';
import { type SampleSpec, softSamples } from '../../helpers/geo-records.js';

/** The attributes of samples as their SOFT records give them. `curated` is by GSM. */
async function sheetOf(
  samples: SampleSpec[],
  curated: Record<string, NamedValue[]> = {},
): Promise<SampleSheet> {
  const records = await take(softRecords(softSamples('GSE9', samples).split('\r\n')));
  const read = records.map(({ fields }) => sampleRecord(fields, VIEWER_HOST));
  const keyed = keyAttributes(read, new Map(Object.entries(curated)));
  return { ...keyed, gaps: [], organisms: [], platforms: [], sources: [], studies: ['GSE9'] };
}

/** Samples of one channel, each with the given characteristics. */
const oneChannel = (...lists: string[][]) =>
  sheetOf(lists.map((characteristics, index) => ({ gsm: `GSM${index + 1}`, characteristics })));

const keys = ({ attributes }: SampleSheet) => attributes.map(({ key }) => key);
const values = ({ samples }: SampleSheet) =>
  samples.map(({ attributes }) => Object.entries(attributes));
const where = (sheet: SampleSheet, attribute: string, ...wanted: string[]) =>
  selectSamples(sheet, { where: [{ attribute, values: wanted }] }).map(({ gsm }) => gsm);
const failure = (run: () => unknown): McpError => {
  try {
    run();
  } catch (error) {
    return error as McpError;
  }
  throw new Error('Nothing failed.');
};

describe('readCharacteristic', () => {
  it.each([
    ['tissue: cornea', 'tissue', 'cornea'],
    ['time: 12:30', 'time', '12:30'],
    ['a:b: c', 'a:b', 'c'],
    ['ratio: 1: 2', 'ratio', '1: 2'],
    ['x : y', 'x', 'y'],
    ['a:  b ', 'a', ' b '],
    ['x:', 'x', ''],
    ['x: ', 'x', ''],
    ['genotype:wt', 'unnamed', 'genotype:wt'],
    ['mammary tumor', 'unnamed', 'mammary tumor'],
    [': x', 'unnamed', 'x'],
    ['er  (1=positive; 0=negative): --', 'er  (1=positive; 0=negative)', '--'],
    ['', 'unnamed', ''],
  ])('reads %j as %j with the value %j', (text, name, value) => {
    expect(readCharacteristic(text)).toEqual({ name, value });
  });
});

describe('keys of a one-channel sheet', () => {
  it('group a name by case and spacing, under its most common spelling', async () => {
    const sheet = await oneChannel(['Cell  Line: A'], ['cell line: B'], ['cell line: C']);
    expect(sheet.attributes).toEqual([
      {
        key: 'cell line',
        name: 'cell line',
        kind: 'characteristic',
        occurrence: 1,
        spellings: ['Cell  Line'],
        column: 'ch1_cell_line',
      },
    ]);
    expect(values(sheet)).toEqual([
      [['cell line', 'A']],
      [['cell line', 'B']],
      [['cell line', 'C']],
    ]);
  });

  it('keep names apart that differ in more than that', async () => {
    expect(keys(await oneChannel(['age (years): 5'], ['age: 6']))).toEqual(['age (years)', 'age']);
  });

  it('read each cell on its own when a line mixes names', async () => {
    const sheet = await oneChannel(['sex: F', 'age: 5'], ['age: 6', 'sex: M']);
    expect(values(sheet)).toEqual([
      [
        ['sex', 'F'],
        ['age', '5'],
      ],
      [
        ['sex', 'M'],
        ['age', '6'],
      ],
    ]);
  });

  it('number a name that one sample repeats, and keep both values', async () => {
    const sheet = await oneChannel(['months: 12', 'months: 14'], ['months: 9']);
    expect(values(sheet)).toEqual([
      [
        ['months', '12'],
        ['months [2]', '14'],
      ],
      [['months', '9']],
    ]);
    expect(sheet.attributes.map(({ column }) => column)).toEqual(['ch1_months', 'ch1_months_2']);
  });

  it('keep a repeat in its place beside a blank one', async () => {
    const sheet = await oneChannel(['dose: 1', 'dose: 2'], ['dose: ', 'dose: 9']);
    expect(values(sheet)[1]).toEqual([['dose [2]', '9']]);
  });

  it('leave a name alone that the submitter ended in a number', async () => {
    const sheet = await oneChannel(['m: 1', 'm: 2', 'm [2]: own']);
    expect(Object.fromEntries(values(sheet)[0] ?? [])).toEqual({
      m: '1',
      'm [3]': '2',
      'm [2]': 'own',
    });
  });

  it('give no value for a name alone, and no attribute that no sample has', async () => {
    const sheet = await oneChannel(['dose: ', 'sex: F'], ['dose:', 'sex: M']);
    expect(keys(sheet)).toEqual(['sex']);
  });

  it('take names of object members as ordinary ones', async () => {
    const sheet = await oneChannel(
      ['__proto__: p', 'constructor: c'],
      ['toString: t', 'constructor: d'],
    );
    expect(values(sheet)).toEqual([
      [
        ['__proto__', 'p'],
        ['constructor', 'c'],
      ],
      [
        ['constructor', 'd'],
        ['toString', 't'],
      ],
    ]);
    expect(sheet.samples[0]?.attributes.toString).toBeUndefined();
    expect(where(sheet, '__proto__', 'P')).toEqual(['GSM1']);
    const [proto] = summarizeAttributes(sheet, sheet.samples, 5);
    expect(proto).toMatchObject({ key: '__proto__', samplesWith: 1, varies: true });
  });

  it('list a field of the record when it separates samples, under a key no characteristic has', async () => {
    const sheet = await sheetOf([
      { gsm: 'GSM1', source: 'liver', characteristics: ['organism: human'] },
      {
        gsm: 'GSM2',
        source: 'spleen',
        organism: 'Mus musculus',
        characteristics: ['organism: mouse'],
      },
    ]);
    expect(sheet.attributes.map(({ key, kind }) => [key, kind])).toEqual([
      ['organism', 'characteristic'],
      ['source', 'field'],
      ['field:organism', 'field'],
    ]);
    expect(where(sheet, 'field:organism', 'mus musculus')).toEqual(['GSM2']);
    expect(where(sheet, 'organism', 'mouse')).toEqual(['GSM2']);
  });

  it('put curated groups under keys of their own', async () => {
    const sheet = await sheetOf([{ gsm: 'GSM1', characteristics: ['age: 5'] }, { gsm: 'GSM2' }], {
      GSM1: [
        { name: 'age', value: 'young' },
        { name: 'Age', value: '5 d' },
      ],
    });
    expect(values(sheet)[0]).toEqual([
      ['age', '5'],
      ['curated:age', 'young'],
      ['curated:age [2]', '5 d'],
    ]);
  });
});

describe('keys of a two-channel sheet', () => {
  const sheet = () =>
    sheetOf([
      {
        gsm: 'GSM1',
        characteristics: ['treatment: drug', 'cell: x'],
        second: { source: 'reference', characteristics: ['treatment: none'] },
      },
      { gsm: 'GSM2', characteristics: ['treatment: none'] },
    ]);

  it('all name their channel, once any sample has two', async () => {
    const { attributes, twoChannel, samples } = await sheet();
    expect(twoChannel).toBe(true);
    expect(samples.map(({ channels }) => channels.length)).toEqual([2, 1]);
    expect(attributes.map(({ key, channel, column }) => [key, channel, column])).toEqual([
      ['ch1:treatment', 1, 'ch1_treatment'],
      ['ch1:cell', 1, 'ch1_cell'],
      ['ch2:treatment', 2, 'ch2_treatment'],
      ['ch2:source', 2, 'source_ch2'],
      ['ch2:organism', 2, 'organism_ch2'],
    ]);
  });

  it('are found by a bare name that one channel alone has', async () => {
    expect(where(await sheet(), 'cell', 'X')).toEqual(['GSM1']);
    expect(where(await sheet(), 'CH2:Treatment', 'none')).toEqual(['GSM1']);
  });

  it('are ambiguous by a bare name that both have, and the message gives both', async () => {
    const { attributes } = await sheet();
    expect(failure(() => findAttribute(attributes, 'Treatment'))).toMatchObject({
      message: '"Treatment" can mean "ch1:treatment" and "ch2:treatment".',
      data: { reason: 'ambiguous_attribute' },
    });
  });
});

describe('findAttribute', () => {
  const find = (sheet: SampleSheet, asked: string) => findAttribute(sheet.attributes, asked).key;

  it.each([
    ['  PATIENT’S   dose ', 'curly quotes, case, and spaces'],
    ["patient's dose", 'a straight quote'],
    ["patient\\'s dose", 'a backslash from Markdown'],
  ])('finds "Patient‘s dose" by %j (%s)', async (asked) => {
    expect(find(await oneChannel(['Patient‘s dose: 1']), asked)).toBe('Patient‘s dose');
  });

  it('takes an accent in either Unicode form, and any dash', async () => {
    const sheet = await oneChannel(['Sjögren – type: 1'.normalize('NFD')]);
    expect(find(sheet, 'sjögren - type'.normalize('NFC'))).toBe('Sjögren – type'.normalize('NFD'));
  });

  it('takes a name without its accents, or with others', async () => {
    const sheet = await oneChannel(['Âge: 5', 'Ménopause – état: 1']);
    expect(find(sheet, 'age')).toBe('Âge');
    expect(find(sheet, 'AGÈ')).toBe('Âge');
    expect(find(sheet, 'menopause - etat')).toBe('Ménopause – état');
    expect(find(sheet, 'menopause \\- etat')).toBe('Ménopause – état');
  });

  it('takes the name that has the accents asked for, before one that differs in them', async () => {
    const sheet = await oneChannel(['état – x: 1', 'etat – x: 2', 'ÉTÁT – x: 3']);
    for (const [asked, key] of [
      ['ETAT – X', 'etat – x'],
      ['etat - x', 'etat – x'],
      ['État - x', 'état – x'],
      ['état \\- x', 'état – x'],
      ['étát - x', 'ÉTÁT – x'],
    ] as const) {
      expect(find(sheet, asked), asked).toBe(key);
    }
    expect(failure(() => find(sheet, 'ëtat - x'))).toMatchObject({
      message: '"ëtat - x" can mean "état – x" and "etat – x" and "ÉTÁT – x".',
      data: { reason: 'ambiguous_attribute' },
    });
  });

  it('takes the Greek letter for the micro sign, in a name and in a value', async () => {
    const [micro, mu] = [String.fromCodePoint(0xb5), String.fromCodePoint(0x3bc)];
    const sheet = await oneChannel([`dose (${micro}M): 5 ${micro}M`]);
    const where = [{ attribute: `dose (${mu}M)`, values: [`5 ${mu}M`] }];
    expect(find(sheet, `dose (${mu}M)`)).toBe(`dose (${micro}M)`);
    expect(selectSamples(sheet, { where })).toHaveLength(1);
  });

  it('takes a name copied out of Markdown', async () => {
    expect(find(await oneChannel(['ref #: 1', 'a_b: 2']), 'ref \\#')).toBe('ref #');
    expect(find(await oneChannel(['a_b (x): 2']), 'a\\_b \\(x\\)')).toBe('a_b (x)');
  });

  it('keeps a backslash that is part of a name', async () => {
    const sheet = await oneChannel(['a\\_b: 1', 'a_b: 2', 'c\\d: 3']);
    expect(find(sheet, 'a\\_b')).toBe('a\\_b');
    expect(find(sheet, 'a_b')).toBe('a_b');
    expect(find(sheet, 'c\\d')).toBe('c\\d');
    expect(failure(() => find(sheet, 'cd')).data).toEqual({ reason: 'unknown_attribute' });
  });

  it('lists what there is when a name is unknown', async () => {
    const sheet = await oneChannel(['sex: F', 'age: 5']);
    expect(failure(() => find(sheet, 'dose'))).toMatchObject({
      message: 'These samples have no attribute "dose". Their attributes are "sex", "age".',
      data: { reason: 'unknown_attribute' },
    });
    expect(failure(() => findAttribute([], 'dose')).message).toBe(
      'These samples have no attribute "dose", and no others.',
    );
  });
});

describe('selectSamples', () => {
  it('needs every filter to hold, and any value of one', async () => {
    const sheet = await oneChannel(
      ['sex: F', 'stage: 3'],
      ['sex: F', 'stage: 4'],
      ['sex: M', 'stage: 4'],
    );
    const both = [
      { attribute: 'stage', values: ['3', '4'] },
      { attribute: 'sex', values: ['f'] },
    ];
    expect(selectSamples(sheet, { where: both }).map(({ gsm }) => gsm)).toEqual(['GSM1', 'GSM2']);
    expect(where(sheet, 'sex')).toEqual([]);
    expect(selectSamples(sheet, {})).toHaveLength(3);
  });

  it('prefers a casing on the whole sheet for each requested value independently', async () => {
    const sheet = await oneChannel(
      ['genotype: gg'],
      ['genotype: Gg'],
      ['genotype: GG'],
      ['genotype: Wild'],
      [],
    );
    expect(where(sheet, 'genotype', 'gg')).toEqual(['GSM1']);
    expect(where(sheet, 'genotype', 'Gg', 'GG', 'WILD')).toEqual(['GSM2', 'GSM3', 'GSM4']);
    expect(where(sheet, 'genotype', 'gG')).toEqual(['GSM1', 'GSM2', 'GSM3']);
    expect(where(sheet, 'genotype', 'gg', 'gG')).toEqual(['GSM1', 'GSM2', 'GSM3']);
    const filter = { attribute: 'Genotype', values: ['gg'] };
    expect(selectSamples(sheet, { where: [filter], samples: ['GSM2'] })).toEqual([]);
  });

  it('matches a whole value, with typed quotes, dashes, and copied backslashes', async () => {
    const sheet = await oneChannel(
      ['dose: 5–10 mg'],
      ['dose: 5-10 mg/kg'],
      ['dose: a\\_b'],
      ['dose: a_b'],
    );
    expect(where(sheet, 'dose', '5-10  MG')).toEqual(['GSM1']);
    expect(where(sheet, 'dose', '5\\-10 mg')).toEqual(['GSM1']);
    expect(where(sheet, 'dose', 'a_b')).toEqual(['GSM4']);
    expect(where(sheet, 'dose', 'a\\_b')).toEqual(['GSM3', 'GSM4']);
  });

  it('finds text in titles, sources, and descriptions, and in no attribute', async () => {
    const sheet = await sheetOf([
      { gsm: 'GSM1', title: 'Patient’s liver, rep1' },
      { gsm: 'GSM2', source: 'LIVER biopsy' },
      { gsm: 'GSM3', description: 'taken from the liver' },
      { gsm: 'GSM4', characteristics: ['tissue: liver'] },
      { gsm: 'GSM5', second: { source: 'liver reference' } },
    ]);
    const containing = (contains: string) =>
      selectSamples(sheet, { contains }).map(({ gsm }) => gsm);
    expect(containing('Liver')).toEqual(['GSM1', 'GSM2', 'GSM3', 'GSM5']);
    expect(containing("patient's")).toEqual(['GSM1']);
  });

  it('finds a word whichever of the two has the accent, in a value and in a text', async () => {
    const sheet = await sheetOf([
      { gsm: 'GSM1', title: 'CD4 naïve', characteristics: ['state: naïve'] },
      { gsm: 'GSM2', source: 'NAIVE cells', characteristics: ['state: Naive'] },
      { gsm: 'GSM3', description: 'naïve'.normalize('NFD'), characteristics: ['state: memory'] },
      { gsm: 'GSM4', title: 'native', characteristics: ['state: naive-like'] },
    ]);
    for (const word of ['naive', 'naïve', 'NAÏVE'.normalize('NFD')]) {
      expect(where(sheet, 'state', word), word).toEqual(['GSM1', 'GSM2']);
      const containing = selectSamples(sheet, { contains: word }).map(({ gsm }) => gsm);
      expect(containing, word).toEqual(['GSM1', 'GSM2', 'GSM3']);
    }
    expect(sheet.samples[0]?.attributes.state).toBe('naïve');
  });

  it.each([
    ['a zero-width space', 0x200b],
    ['a combining accent', 0x301],
  ])('finds nothing by %s alone', async (_what, code) => {
    const sheet = await sheetOf([
      { gsm: 'GSM1', title: 'naïve', characteristics: ['state: naïve'] },
      { gsm: 'GSM2', title: 'liver' },
    ]);
    const typed = String.fromCodePoint(code);
    expect(selectSamples(sheet, { contains: typed })).toEqual([]);
    expect(where(sheet, 'state', typed)).toEqual([]);
    expect(failure(() => where(sheet, typed, 'naive')).data).toEqual({
      reason: 'unknown_attribute',
    });
  });

  it('takes accessions in any case, and keeps the order of the sheet', async () => {
    const sheet = await oneChannel([], [], []);
    const samples = ['gsm3', ' GSM1 ', 'GSM99'];
    expect(selectSamples(sheet, { samples }).map(({ gsm }) => gsm)).toEqual(['GSM1', 'GSM3']);
  });
});

describe('summarizeAttributes', () => {
  it('counts values as written, the most common first, and says how many it left out', async () => {
    const sheet = await oneChannel(['t: b'], ['t: a'], ['t: a'], ['t: A'], ['x: 1']);
    expect(summarizeAttributes(sheet, sheet.samples, 2)).toMatchObject([
      {
        key: 't',
        samplesWith: 4,
        distinct: 3,
        varies: true,
        values: [
          { value: 'a', count: 2 },
          { value: 'b', count: 1 },
        ],
        valuesOmitted: 1,
      },
      { key: 'x', samplesWith: 1, distinct: 1, varies: true, valuesOmitted: 0 },
    ]);
  });

  it('covers the given samples alone, so one value among them does not vary', async () => {
    const sheet = await oneChannel(['t: a'], ['t: a'], ['t: b']);
    const [t] = summarizeAttributes(sheet, sheet.samples.slice(0, 2), 5);
    expect(t).toMatchObject({ samplesWith: 2, distinct: 1, varies: false });
  });

  it('spans the numbers of the given samples, those of values it does not list included', async () => {
    const sheet = await oneChannel(
      ['age: 70', 'b: x'],
      ['age: 9'],
      ['age: 9'],
      ['age: NA'],
      ['b: y'],
    );
    const [age, b] = summarizeAttributes(sheet, sheet.samples, 1);
    expect(age).toMatchObject({
      values: [{ value: '9', count: 2 }],
      valuesOmitted: 2,
      samplesWith: 4,
      // The sample without an age is not counted as one with none.
      numeric: { min: 9, max: 70, missing: 1 },
    });
    expect(b).not.toHaveProperty('numeric');
    const [narrowed] = summarizeAttributes(sheet, sheet.samples.slice(1, 3), 5);
    expect(narrowed?.numeric).toEqual({ min: 9, max: 9, missing: 0 });
    const [none] = summarizeAttributes(sheet, sheet.samples.slice(3), 5);
    expect(none).not.toHaveProperty('numeric');
  });

  it('says that an attribute none of the samples has does not vary', async () => {
    const sheet = await oneChannel(['t: a'], ['u: b']);
    const [, u] = summarizeAttributes(sheet, sheet.samples.slice(0, 1), 5);
    expect(u).toMatchObject({ key: 'u', samplesWith: 0, distinct: 0, varies: false, values: [] });
  });
});
