/**
 * @fileoverview Tests for `ncbigeo_get_samples`: the sheet of a study and of a GSM list, filters and their misses, paging, SQL tables, and samples that cannot be shown.
 * @module tests/tools/definitions/get-samples.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSamplesTool } from '@/mcp-server/tools/definitions/get-samples.tool.js';
import { useCanvas } from '../../helpers/canvas.js';
import { testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText, gz } from '../../helpers/fixtures.js';
import {
  type StudySpec,
  serveStudy,
  summaries,
  summary,
  supplFolder,
} from '../../helpers/geo-answers.js';
import { matrixFolder, type SampleSpec, softStudy } from '../../helpers/geo-records.js';
import { stalled, status, useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';
import { runTables } from '../../helpers/sra-answers.js';
import { callTool, expectFailure, type ToolCallOptions } from '../../helpers/tool-calls.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();

type Input = Parameters<typeof callTool<typeof getSamplesTool>>[1];
const getSamples = (input: Input, options?: ToolCallOptions) =>
  clock.settle(callTool(getSamplesTool, input, options));

const RETRY = 'Repeat the same call in a minute.';

const four: SampleSpec[] = [
  { gsm: 'GSM901', title: 'Liver, drug', characteristics: ['treatment: drug', 'sex: F'] },
  { gsm: 'GSM902', title: 'Liver, vehicle', characteristics: ['treatment: vehicle', 'sex: F'] },
  { gsm: 'GSM903', title: 'Liver, drug', characteristics: ['treatment: drug', 'sex: M'] },
  { gsm: 'GSM904', title: 'Liver, untreated', characteristics: ['treatment: none'] },
];
const first = four[0] as SampleSpec;

/** GSE900, made up: four samples in one matrix file. */
function serveFour(study: Partial<StudySpec> = {}): void {
  serveStudy(ncbi, { gse: 'GSE900', samples: four, ...study });
  ncbi.eutils('esummary', {}, summaries([summary('GSE900')]));
}

/** A study from its matrix fixture. */
function serveFixture(gse: string, gds = ''): void {
  const name = `${gse}_series_matrix.txt.gz`;
  ncbi.directory(matrixFolder(gse), [{ name }]);
  ncbi.file(`${matrixFolder(gse)}${name}`, gz(fixtureText(`matrix/${gse}_series_matrix.txt`)));
  ncbi.eutils('esummary', {}, summaries([summary(gse, { gds })]));
}

function serveAlzheimer(): void {
  serveFixture('GSE1297', '810');
  ncbi.file(
    'datasets/GDSnnn/GDS810/soft/GDS810.soft.gz',
    gz(fixtureText('curated/GDS810.soft.txt')),
  );
}

/** GSE178748, a two-channel study without a matrix file here, so its samples come from the record viewer. */
function serveTwoChannel(): void {
  ncbi.missing(matrixFolder('GSE178748'));
  const record = softStudy('GSE178748', ['GSM5396860', 'GSM5396861']);
  ncbi.viewer({ acc: 'GSE178748', targ: 'self' }, record);
  ncbi.viewer({ acc: 'GSE178748', targ: 'gsm' }, fixtureText('viewer/GSE178748.gsm.txt'));
  ncbi.eutils('esummary', {}, summaries([summary('GSE178748')]));
}

/** The viewer's page about an accession it cannot show. */
function servePage(name: 'private' | 'deleted' | 'not-found', accession: string): void {
  const page = fixtureText(`viewer/${name}.html`).replace(/G(?:SE|SM)\d+(?=")/g, accession);
  ncbi.viewer({ acc: accession, targ: 'self' }, page);
}

const gsmsOf = ({ samples }: { samples: { gsm: string }[] }) => samples.map(({ gsm }) => gsm);

describe('the sheet of a study', () => {
  it('has one row a sample with every attribute, and a summary of each attribute', async () => {
    serveAlzheimer();
    const { data } = await getSamples({ study: 'GSE1297' });
    expect(data).toMatchObject({
      studies: ['GSE1297'],
      sampleCount: 3,
      matched: 3,
      twoChannel: false,
      sources: [{ study: 'GSE1297', from: 'series_matrix', fileDate: '2026-10-03' }],
      unavailable: [],
      deferred: [],
      offset: 0,
      gaps: [],
    });
    expect(data).not.toHaveProperty('nextOffset');
    expect(data).not.toHaveProperty('staged');
    expect(data.notice).toBeUndefined();
    expect(data.samples[1]).toEqual({
      gsm: 'GSM21204',
      title: 'Incipient 715',
      platform: 'GPL96',
      studies: ['GSE1297'],
      channels: [
        {
          channel: 1,
          source: 'hippocampal CA1 tissue',
          organism: 'Homo sapiens',
          taxId: 9606,
          molecule: 'total RNA',
        },
      ],
      attributes: [
        { key: 'ref #', value: '715' },
        { key: 'group', value: 'Incipient' },
        { key: 'nft', value: '65.8' },
        { key: 'braak', value: '5' },
        { key: 'age', value: '101' },
        { key: 'mmse', value: '25' },
        { key: 'Sex', value: 'F' },
        { key: 'pmi', value: '1.35' },
        { key: 'curated:disease state', value: 'incipient AD' },
      ],
      description: [
        expect.stringMatching(/^Incipient AD \(MMSE 20-26\);/),
        'Keywords = bioinformatics',
      ],
    });
    expect(data.attributes.at(-1)).toEqual({
      key: 'curated:disease state',
      name: 'disease state',
      kind: 'curated',
      column: 'curated_disease_state',
      samplesWith: 3,
      varies: true,
      distinct: 2,
      values: [
        { value: 'incipient AD', count: 2 },
        { value: 'severe AD', count: 1 },
      ],
      valuesOmitted: 0,
    });
  });

  it('is a table with one row a sample in the text, and says once what every row shares', async () => {
    serveAlzheimer();
    const { text, data, rows } = await getSamples({ study: 'GSE1297' });
    expect(text.startsWith(data.dataNotice)).toBe(true);
    expect(text).toContain('| Sample | Title | `ref #` | `group` | `nft` |');
    expect(rows('GSM21203')).toHaveLength(1);
    expect(rows('GSM21203')[0]).toMatch(
      /^\| GSM21203 \| Severe 701 \| 701 \| Severe \| 21 \| 6 \|/,
    );
    expect(text).toContain('**Same in every sample shown**');
    expect(text).toContain('- Source: hippocampal CA1 tissue');
    expect(text).toContain('column `curated_disease_state`');
    for (const line of [
      '- Two channels: false',
      '- Read from: series_matrix of GSE1297 dated 2026-10-03',
      '- Unavailable samples: 0. Deferred samples: none.',
      'Showing 3 of 3 matched samples, from offset 0.',
    ]) {
      expect(text).toContain(line);
    }
  });

  it('leaves the parts of a sample out unless asked for them', async () => {
    serveFixture('GSE272731');
    const { data } = await getSamples({ study: 'GSE272731' });
    for (const part of ['protocols', 'processing', 'files', 'identifiers']) {
      expect(data.samples[0]).not.toHaveProperty(part);
    }
    expect(data).not.toHaveProperty('dataProcessing');
    expect(data.samples[0]?.library).toEqual({
      strategy: 'RNA-Seq',
      source: 'transcriptomic',
      selection: 'cDNA',
      instrument: 'Illumina HiSeq 4000',
    });
  });

  it('adds each part that include names', async () => {
    serveFixture('GSE272731');
    const known = { SRX25403916: ['SRR1'], SRX25403917: ['SRR2'], SRX25403918: ['SRR3'] };
    ncbi.eutils('efetch', { db: 'sra' }, [runTables(known)]);
    const { data, text } = await getSamples({
      study: 'GSE272731',
      include: ['protocols', 'processing', 'files', 'identifiers'],
    });
    const [sample] = data.samples;
    expect(sample?.protocols?.map(({ name, channel }) => `${name} ${channel}`)).toEqual([
      'treatment 1',
      'extract 1',
    ]);
    // Two lines of the record make one protocol.
    expect(sample?.protocols?.[1]?.text.split('\n')).toHaveLength(2);
    expect(sample?.processing).toHaveLength(5);
    expect(sample?.files).toEqual([]);
    expect(sample?.identifiers).toEqual({
      srx: 'SRX25403916',
      biosample: 'SAMN42720882',
      relations: [],
      runs: [{ srr: 'SRR1', spots: 1000, bases: 150_000, layout: 'PAIRED', sizeMb: 12 }],
    });
    expect(data.dataProcessing).toEqual([{ lines: sample?.processing, sampleCount: 3 }]);
    expect(text).toContain('**extract protocol, channel 1**, every sample shown');
    expect(text).toContain('SAMN42720882');
    // The empty list is told apart from a value that reads `none`.
    expect(text).toContain('- Files: _none_');
  });

  it("links a sample's own files", async () => {
    serveAlzheimer();
    const { data, text } = await getSamples({
      study: 'GSE1297',
      include: ['files', 'identifiers'],
      limit: 1,
    });
    const url = 'https://ftp.ncbi.nlm.nih.gov/geo/samples/GSM21nnn/GSM21203/suppl/GSM21203.cel.gz';
    expect(data.samples[0]?.files).toHaveLength(4);
    expect(data.samples[0]?.files?.[0]).toBe(url);
    expect(text).toContain(`[GSM21203.cel.gz](<${url}>)`);
    expect(data.samples[0]?.identifiers?.relations).toEqual(['Affiliated with: GSM697331']);
  });

  it('counts each processing note over all matched samples, not only this page', async () => {
    const notes = [['Aligned.', 'Counted.'], ['By hand.'], ['Aligned.', 'Counted.'], []];
    serveFour({ samples: four.map((sample, n) => ({ ...sample, processing: notes[n] ?? [] })) });
    const { data, text } = await getSamples({ study: 'GSE900', include: ['processing'], limit: 1 });
    expect(data.dataProcessing).toEqual([
      { lines: ['Aligned.', 'Counted.'], sampleCount: 2 },
      { lines: ['By hand.'], sampleCount: 1 },
    ]);
    expect(data.samples).toHaveLength(1);
    expect(text).toContain('**Data processing**, 1 sample\n');
  });

  it('says so when the submitter gave no notes and no protocols', async () => {
    serveFour();
    const { data, text } = await getSamples({
      study: 'GSE900',
      include: ['processing', 'protocols'],
    });
    expect(data.dataProcessing).toEqual([]);
    expect(text).toContain('Data processing: the submitter gave no notes.');
    expect(text).toContain('Protocols: the submitter gave none.');
  });

  it('keys the attributes of a two-channel study by channel', async () => {
    serveTwoChannel();
    const { data, text } = await getSamples({ study: 'GSE178748' });
    expect(data).toMatchObject({
      twoChannel: true,
      sources: [{ study: 'GSE178748', from: 'record_viewer' }],
    });
    expect(data.sources[0]).not.toHaveProperty('fileDate');
    expect(data.attributes.map(({ key, channel, column }) => [key, channel, column])).toEqual([
      ['ch1:original tissue', 1, 'ch1_original_tissue'],
      ['ch1:cell line', 1, 'ch1_cell_line'],
      ['ch1:treatment', 1, 'ch1_treatment'],
      ['ch2:original tissue', 2, 'ch2_original_tissue'],
      ['ch2:cell line', 2, 'ch2_cell_line'],
      ['ch2:treatment', 2, 'ch2_treatment'],
    ]);
    expect(data.samples[0]?.channels).toMatchObject([
      { channel: 1, label: 'Cy5' },
      { channel: 2, label: 'Cy3', source: 'untreated human breast cancer MDA-MB-231 cell line' },
    ]);
    expect(text).toContain('- `ch1:treatment`: shCtBP2');
    expect(text).toContain('- `ch2:treatment`: untreated');
    expect(text).toContain('- Label, channel 2: Cy3');
    expect(data.notice).toBe(
      'No attribute separates these samples. Compare their titles and descriptions.',
    );
  });
});

describe('filters', () => {
  it('keep the samples that have any of the values, for every entry', async () => {
    serveFour();
    const either = await getSamples({
      study: 'GSE900',
      where: [{ attribute: 'treatment', values: ['drug', 'vehicle'] }],
    });
    expect(gsmsOf(either.data)).toEqual(['GSM901', 'GSM902', 'GSM903']);
    expect(either.data).toMatchObject({ sampleCount: 4, matched: 3 });
    // Counted over what matched, so the value filtered out is not there.
    expect(either.data.attributes[0]?.values).toEqual([
      { value: 'drug', count: 2 },
      { value: 'vehicle', count: 1 },
    ]);
    const both = await getSamples({
      study: 'GSE900',
      where: [
        { attribute: 'treatment', values: ['drug'] },
        { attribute: 'sex', values: ['F'] },
      ],
    });
    expect(gsmsOf(both.data)).toEqual(['GSM901']);
    // The caller picked them by a value, so that they are alike is no news.
    expect(both.data.notice).toBeUndefined();
  });

  it('keeps the genotype selected by case on both surfaces', async () => {
    serveFour({
      samples: [
        { gsm: 'GSM901', characteristics: ['genotype: GG'] },
        { gsm: 'GSM902', characteristics: ['genotype: Gg'] },
        { gsm: 'GSM903', characteristics: ['genotype: gg'] },
      ],
    });
    const { data, text } = await getSamples({
      study: 'GSE900',
      where: [{ attribute: 'genotype', values: ['gg'] }],
    });
    expect(data.matched).toBe(1);
    expect(gsmsOf(data)).toEqual(['GSM903']);
    expect(text).toContain('GSM903');
    expect(text).not.toMatch(/GSM90[12]/);
  });

  it('find a value as people type and paste it', async () => {
    const accented = 'Sjögren’s'.normalize('NFC');
    serveFour({
      samples: [
        { gsm: 'GSM901', characteristics: [`Patient's group: ${accented}`, 'age: 12-24 y'] },
        { gsm: 'GSM902', characteristics: ["Patient's group: control", 'age: 25-40 y'] },
      ],
    });
    for (const [attribute, value] of [
      ["Patient's group", accented],
      ['patient’s  GROUP', "sjögren's".normalize('NFD')],
      ['age', '12–24 Y'],
      [' Age ', '12 - 24 y'.replaceAll(' - ', '−')],
    ] as const) {
      const { data } = await getSamples({
        study: 'GSE900',
        where: [{ attribute, values: [value] }],
      });
      expect(gsmsOf(data), `${attribute} = ${value}`).toEqual(['GSM901']);
    }
  });

  it.each([
    ['LIVER, VEH', ['GSM902']],
    ['hepatocytes – day', ['GSM903']],
    ['second line', ['GSM904']],
  ])('contains %j looks in titles, sources, and descriptions', async (contains, expected) => {
    serveFour({
      samples: four.map((sample) => ({
        ...sample,
        source: sample.gsm === 'GSM903' ? 'hepatocytes - day 3' : 'liver',
        ...(sample.gsm === 'GSM904' && { description: 'A second line of cells' }),
      })),
    });
    expect(gsmsOf((await getSamples({ study: 'GSE900', contains })).data)).toEqual(expected);
  });

  it('find a word with or without its accent, and return it as written', async () => {
    serveFour({
      samples: [
        { gsm: 'GSM901', title: 'CD4 naïve', characteristics: ['état: naïve'] },
        { gsm: 'GSM902', title: 'CD4 NAIVE', characteristics: ['état: Naive'] },
        { gsm: 'GSM903', title: 'CD4 memory', characteristics: ['état: memory'] },
      ],
    });
    for (const word of ['naive', 'naïve'.normalize('NFD')]) {
      const heard = await getSamples({ study: 'GSE900', contains: word });
      expect(gsmsOf(heard.data), word).toEqual(['GSM901', 'GSM902']);
      const valued = await getSamples({
        study: 'GSE900',
        where: [{ attribute: 'etat', values: [word] }],
      });
      expect(gsmsOf(valued.data), word).toEqual(['GSM901', 'GSM902']);
      expect(valued.data.attributes).toMatchObject([
        { key: 'état', values: [{ value: 'naïve' }, { value: 'Naive' }] },
      ]);
    }
  });

  it('narrow the span of an attribute with a unit to the samples they keep', async () => {
    const ages = ['65 years', '1 year', 'unknown', '80 years'];
    serveFour({
      samples: four.map((sample, n) => ({
        ...sample,
        characteristics: [...(sample.characteristics ?? []), `age: ${ages[n]}`],
      })),
    });
    const age = { study: 'GSE900', attributes: ['age'] };
    const whole = await getSamples(age);
    expect(whole.data.attributes[0]?.numeric).toEqual({
      min: 1,
      max: 80,
      unit: 'years',
      missing: 1,
    });
    expect(whole.text).toContain(
      'numbers from 1 to 80 years, samples marked as having no value: 1',
    );
    const drug = [{ attribute: 'treatment', values: ['drug'] }];
    const narrowed = await getSamples({ ...age, where: drug });
    expect(narrowed.data.attributes[0]?.numeric).toMatchObject({ min: 65, max: 65, missing: 1 });
    const heard = await getSamples({ ...age, contains: 'untreated' });
    expect(heard.data.attributes[0]?.numeric).toMatchObject({ min: 80, max: 80, missing: 0 });
  });

  it('match no sample by an invisible character alone', async () => {
    serveFour();
    const typed = String.fromCodePoint(0x200b);
    const { data } = await getSamples({ study: 'GSE900', contains: typed });
    expect(data).toMatchObject({ matched: 0, samples: [] });
    expect(data.notice).toContain('No title, source, or description contains');
  });

  it('ask which of two keys is meant when they differ only in their accents', async () => {
    serveFour({
      samples: [{ gsm: 'GSM901', characteristics: ['âge: 5', 'agé: 1'] }, { gsm: 'GSM902' }],
    });
    const answer = await getSamples({
      study: 'GSE900',
      where: [{ attribute: 'age', values: ['5'] }],
    });
    const hint = 'Use one of the keys in the message as it stands there';
    expectFailure(answer, JsonRpcErrorCode.ValidationError, 'ambiguous_attribute', hint);
    expect(answer.failure?.message).toBe('"age" can mean "âge" and "agé".');
    const { data } = await getSamples({
      study: 'GSE900',
      where: [{ attribute: 'âge', values: ['5'] }],
    });
    expect(data.matched).toBe(1);
  });

  it('name the values there are when no sample has the one asked for', async () => {
    serveFour();
    const { data, text } = await getSamples({
      study: 'GSE900',
      where: [{ attribute: 'Treatment', values: ['placebo', 'sham'] }],
    });
    expect(data).toMatchObject({ sampleCount: 4, matched: 0, samples: [] });
    expect(data.notice).toBe(
      'No sample has treatment = placebo or sham. Its values are "drug", "vehicle", "none".',
    );
    expect(text).toContain('Showing 0 of 0 matched samples');
  });

  it('list 20 values and count the rest', async () => {
    const samples = Array.from({ length: 23 }, (_, n) => ({
      gsm: `GSM${901 + n}`,
      characteristics: [`donor: d${n + 1}`],
    }));
    serveFour({ samples });
    const { data } = await getSamples({
      study: 'GSE900',
      where: [{ attribute: 'donor', values: ['x'] }],
    });
    expect(data.notice).toContain(', "d20", and 3 more.');
  });

  it('tell a filter without a value and a pair that never meets from a wrong value', async () => {
    serveFour();
    const noValue = await getSamples({
      study: 'GSE900',
      where: [{ attribute: 'sex', values: [''] }],
    });
    expect(noValue.data.notice).toBe('where names sex without a value. Its values are "F", "M".');
    const never = await getSamples({
      study: 'GSE900',
      where: [
        { attribute: 'treatment', values: ['none'] },
        { attribute: 'sex', values: ['F'] },
      ],
    });
    expect(never.data.notice).toBe(
      'Each filter matches some samples, but no sample passes all of them.',
    );
  });

  it('say which text no sample contains', async () => {
    serveFour();
    const { data } = await getSamples({ study: 'GSE900', contains: 'kidney' });
    expect(data.notice).toBe('No title, source, or description contains "kidney".');
  });

  it('refuse an attribute the sheet lacks, and list those it has', async () => {
    serveFour();
    const answer = await getSamples({
      study: 'GSE900',
      where: [{ attribute: 'dose', values: ['1'] }],
    });
    const hint = 'Use an attribute key from the message.';
    expectFailure(answer, JsonRpcErrorCode.ValidationError, 'unknown_attribute', hint);
    expect(answer.failure?.message).toBe(
      'These samples have no attribute "dose". Their attributes are "treatment", "sex".',
    );
  });

  it('ask which channel is meant when both have the attribute', async () => {
    serveTwoChannel();
    const answer = await getSamples({
      study: 'GSE178748',
      where: [{ attribute: 'treatment', values: ['untreated'] }],
    });
    const hint = 'starting with ch1: or ch2:';
    expectFailure(answer, JsonRpcErrorCode.ValidationError, 'ambiguous_attribute', hint);
    expect(answer.failure?.message).toBe(
      '"treatment" can mean "ch1:treatment" and "ch2:treatment".',
    );
    const { data } = await getSamples({
      study: 'GSE178748',
      where: [{ attribute: 'ch2:treatment', values: ['untreated'] }],
    });
    expect(data.matched).toBe(2);
  });

  it('are not applied when they are blank, and neither is any other blank input', async () => {
    serveFour();
    const plain = await getSamples({ study: 'GSE900' });
    const blank = await getSamples({
      study: 'GSE900',
      samples: ['', ' '],
      where: [{ attribute: '', values: [''] }],
      contains: ' ',
      include: [''],
      canvas_id: '',
    });
    expect(gsmsOf(plain.data)).toEqual(['GSM901', 'GSM902', 'GSM903', 'GSM904']);
    expect(blank).toMatchObject({ data: plain.data, text: plain.text });
    const empty = await getSamples({ study: 'GSE900', samples: [], where: [], include: [] });
    expect(empty.data).toEqual(plain.data);
  });
});

describe('the attributes to return', () => {
  /** The keys of each sample, of the summary, and of the table's columns. */
  const keysOf = ({ data, text }: Awaited<ReturnType<typeof getSamples>>) => ({
    samples: data.samples.map(({ attributes }) => attributes.map(({ key }) => key)),
    summary: data.attributes.map(({ key }) => key),
    columns: [...(/^\| Sample \| Title \|.*$/m.exec(text)?.[0] ?? '').matchAll(/`([^`]+)`/g)].map(
      ([, key]) => key,
    ),
  });

  it('are those named, in that order and each once, on every part of the answer', async () => {
    serveAlzheimer();
    const answer = await getSamples({
      study: 'GSE1297',
      attributes: ['nft', ' SEX ', 'curated:disease state', 'NFT', 'ref \\#'],
    });
    const named = ['nft', 'Sex', 'curated:disease state', 'ref #'];
    expect(keysOf(answer)).toEqual({
      samples: [named, named, named],
      summary: named,
      columns: named,
    });
    expect(answer.data.samples[1]?.attributes[0]).toEqual({ key: 'nft', value: '65.8' });
    expect(answer.text).not.toContain('braak');
    expect(answer.data.notice).toBeUndefined();
  });

  it('leave a sample that has none of them with an empty list', async () => {
    serveFour();
    const { data, rows } = await getSamples({ study: 'GSE900', attributes: ['sex'] });
    expect(data.samples.map(({ attributes }) => attributes)).toEqual([
      [{ key: 'sex', value: 'F' }],
      [{ key: 'sex', value: 'F' }],
      [{ key: 'sex', value: 'M' }],
      [],
    ]);
    expect(rows('GSM904')).toEqual(['| GSM904 | Liver, untreated |  |']);
    expect(data.attributes).toMatchObject([{ key: 'sex', samplesWith: 3 }]);
  });

  it('do not limit what where, contains, and the notices see', async () => {
    serveFour({
      samples: four.map((sample) => ({
        ...sample,
        characteristics: [...(sample.characteristics ?? []), 'organ: liver'],
      })),
    });
    const { data } = await getSamples({
      study: 'GSE900',
      attributes: ['sex'],
      where: [{ attribute: 'treatment', values: ['drug'] }],
      contains: 'liver',
    });
    expect(gsmsOf(data)).toEqual(['GSM901', 'GSM903']);
    // All samples share the organ, and other attributes still separate them.
    const alike = await getSamples({ study: 'GSE900', attributes: ['organ'] });
    expect(alike.data.attributes).toMatchObject([{ key: 'organ', varies: false }]);
    expect(alike.data.notice).toBeUndefined();
    const missed = await getSamples({
      study: 'GSE900',
      attributes: ['sex'],
      where: [{ attribute: 'treatment', values: ['placebo'] }],
    });
    expect(missed.data).toMatchObject({ matched: 0, samples: [] });
    expect(missed.data.notice).toBe(
      'No sample has treatment = placebo. Its values are "drug", "vehicle", "none".',
    );
  });

  it.each([
    ['an unknown one', ['dose']],
    ['an unknown one among known ones', ['sex', 'dose', 'treatment']],
    ['an invisible character', ['sex', String.fromCodePoint(0x200b)]],
  ])('cannot be %s', async (_what, attributes) => {
    serveFour();
    const answer = await getSamples({ study: 'GSE900', attributes });
    const hint = 'Use an attribute key from the message.';
    expectFailure(answer, JsonRpcErrorCode.ValidationError, 'unknown_attribute', hint);
    expect(answer.failure?.message).toContain('Their attributes are "treatment", "sex".');
  });

  it('are the whole sheet when none is named, or only blanks are', async () => {
    serveFour();
    const plain = await getSamples({ study: 'GSE900' });
    for (const attributes of [[], ['', ' ']]) {
      const blank = await getSamples({ study: 'GSE900', attributes });
      expect(blank).toMatchObject({ data: plain.data, text: plain.text });
    }
    expect(keysOf(plain).summary).toEqual(['treatment', 'sex']);
  });

  it('are not checked against samples of which none could be read', async () => {
    servePage('deleted', 'GSM901');
    ncbi.eutils('esummary', {}, summaries([]));
    const { data } = await getSamples({ samples: ['GSM901'], attributes: ['sex'] });
    expect(data).toMatchObject({
      sampleCount: 0,
      attributes: [],
      unavailable: [{ gsm: 'GSM901', state: 'deleted' }],
    });
  });

  it('name their channel in a two-channel study when both have them', async () => {
    serveTwoChannel();
    const both = ['ch2:treatment', 'ch1:treatment'];
    const { data } = await getSamples({ study: 'GSE178748', attributes: both });
    expect(data.attributes.map(({ key }) => key)).toEqual(both);
    const bare = await getSamples({ study: 'GSE178748', attributes: ['treatment'] });
    const hint = 'starting with ch1: or ch2:';
    expectFailure(bare, JsonRpcErrorCode.ValidationError, 'ambiguous_attribute', hint);
  });
});

describe('a list of samples', () => {
  /** Two studies that write one attribute two ways, and an index that knows their samples. */
  function serveTwoStudies(): void {
    serveStudy(ncbi, { gse: 'GSE900', samples: four });
    const other = [
      { gsm: 'GSM951', characteristics: ['Treatment: drug', 'dose: 5'] },
      { gsm: 'GSM952', characteristics: ['Treatment: vehicle', 'dose: 0'] },
    ];
    serveStudy(ncbi, { gse: 'GSE905', samples: other });
    ncbi.eutils(
      'esummary',
      {},
      summaries([
        summary('GSE900'),
        summary('GSE905'),
        ...four.map(({ gsm }) => summary(gsm, { gse: '900' })),
        ...other.map(({ gsm }) => summary(gsm, { gse: '905' })),
      ]),
    );
  }

  it('reads samples of several studies into one sheet, with one key for two spellings', async () => {
    serveTwoStudies();
    const { data, text } = await getSamples({
      samples: ['gsm951', 'GSM901', 'GSM902', 'GSM901'],
    });
    expect(data).toMatchObject({ studies: ['GSE900', 'GSE905'], sampleCount: 3, matched: 3 });
    // In the order asked for, each once.
    expect(data.samples.map(({ gsm, studies }) => [gsm, studies])).toEqual([
      ['GSM951', ['GSE905']],
      ['GSM901', ['GSE900']],
      ['GSM902', ['GSE900']],
    ]);
    expect(data.attributes[0]).toMatchObject({
      key: 'treatment',
      spellings: ['Treatment'],
      samplesWith: 3,
      values: [
        { value: 'drug', count: 2 },
        { value: 'vehicle', count: 1 },
      ],
    });
    expect(text).toContain('  - also written Treatment');
    expect(text).toContain('An empty cell means that the record gives no value.');
  });

  it('narrows a study to the samples listed', async () => {
    serveFour();
    const { data } = await getSamples({ study: 'GSE900', samples: ['GSM904', 'GSM902'] });
    expect(data).toMatchObject({ sampleCount: 4, matched: 2, unavailable: [] });
    expect(gsmsOf(data)).toEqual(['GSM902', 'GSM904']);
  });

  it('tells withheld, deleted, unknown, and foreign samples apart, and shows the rest', async () => {
    serveTwoStudies();
    servePage('private', 'GSM961');
    servePage('deleted', 'GSM962');
    servePage('not-found', 'GSM963');
    const missing = [
      { gsm: 'GSM961', state: 'private', date: '2029-06-17' },
      { gsm: 'GSM962', state: 'deleted', date: '2024-07-22' },
      { gsm: 'GSM963', state: 'not_found' },
    ];
    const asked = ['GSM901', 'GSM961', 'GSM962', 'GSM963'];
    const alone = await getSamples({ samples: asked });
    expect(gsmsOf(alone.data)).toEqual(['GSM901']);
    expect(alone.data.unavailable).toEqual(missing);
    expect(alone.rows('GSM961')).toEqual(['| GSM961 | private | 2029-06-17 |']);
    expect(alone.text).toContain('- Unavailable samples: 3.');

    const ofStudy = await getSamples({ study: 'GSE900', samples: [...asked, 'GSM951'] });
    expect(gsmsOf(ofStudy.data)).toEqual(['GSM901']);
    expect(ofStudy.data.unavailable).toEqual([
      ...missing,
      { gsm: 'GSM951', state: 'not_in_study' },
    ]);
  });

  it('is an answer that says why when none can be read', async () => {
    ncbi.eutils('esummary', {}, summaries([]));
    servePage('private', 'GSM961');
    const { data } = await getSamples({
      samples: ['GSM961'],
      where: [{ attribute: 'sex', values: ['F'] }],
    });
    expect(data).toMatchObject({ studies: [], sampleCount: 0, matched: 0, samples: [] });
    expect(data.notice).toBe('No sample could be read. unavailable says why.');
  });

  it('says so when the study lists none of them', async () => {
    serveTwoStudies();
    const { data } = await getSamples({ study: 'GSE900', samples: ['GSM951'] });
    expect(data.notice).toBe(
      'GSE900 lists none of these samples. unavailable says what GEO has on them.',
    );
  });

  it('does not say that a study lacks a sample whose record could not be read', async () => {
    serveFour({ samples: [first], listed: ['GSM901', 'GSM902'] });
    ncbi.viewer({ acc: 'GSE900', targ: 'gsm' }, status(503));
    const { data } = await getSamples({ study: 'GSE900', samples: ['GSM902'] });
    expect(data.unavailable).toEqual([{ gsm: 'GSM902', state: 'unknown' }]);
    expect(data.gaps).not.toEqual([]);
    expect(data.notice).toBe('None of these samples could be read. unavailable and gaps say why.');
  });

  it('reads the first 500, and hands back the rest for the next call', async () => {
    const samples = Array.from({ length: 502 }, (_, n) => ({ gsm: `GSM${1001 + n}` }));
    serveStudy(ncbi, { gse: 'GSE900', samples });
    const indexed = samples.map(({ gsm }) => summary(gsm, { gse: '900' }));
    ncbi.eutils('esummary', {}, summaries([summary('GSE900'), ...indexed]));
    const { data, text } = await getSamples({ samples: samples.map(({ gsm }) => gsm) });
    expect(data).toMatchObject({ matched: 500, deferred: ['GSM1501', 'GSM1502'] });
    expect(data.notice).toContain(
      '2 samples were not read in this call. Pass deferred as samples in the next one.',
    );
    expect(text).toContain('Deferred samples: GSM1501, GSM1502.');
  });
});

describe('a study that lists no samples', () => {
  const NONE = 'GSE900 lists no samples of its own.';

  /** GSE900 without samples: its relations, and the files in its folder. */
  function serveNone(relations: string[] = [], files: string[] = []): void {
    const recordLines = relations.map((relation) => `!Series_relation = ${relation}`);
    serveStudy(ncbi, { gse: 'GSE900', samples: [], recordLines });
    if (files.length > 0) {
      ncbi.directory(
        supplFolder('GSE900'),
        files.map((name) => ({ name })),
      );
    }
    ncbi.eutils('esummary', {}, summaries([summary('GSE900'), summary('GSM951', { gse: '905' })]));
  }

  it('says so, with no gap, and names the data it reanalyzes and where its tables are', async () => {
    serveNone(['Reanalysis of: GSE307589'], ['GSE900_values.txt.gz', 'GSE900_plots.pdf.gz']);
    const { data, text } = await getSamples({ study: 'GSE900' });
    expect(data).toEqual({
      studies: ['GSE900'],
      sampleCount: 0,
      matched: 0,
      twoChannel: false,
      samples: [],
      attributes: [],
      sources: [],
      unavailable: [],
      deferred: [],
      offset: 0,
      gaps: [],
      dataNotice: data.dataNotice,
      notice: `${NONE} It reanalyzes the data of GSE307589, which ncbigeo_get_samples reads. Its tables are in submitterTables of ncbigeo_get_study: read them with ncbigeo_read_file.`,
    });
    expect(text).toContain('Samples read: 0. Matched: 0.');
    expect(ncbi.requests('viewer').map(({ params }) => params.targ)).toEqual(['self']);
  });

  it.each<[string, Omit<Input, 'study'>]>([
    ['where', { where: [{ attribute: 'treatment', values: ['drug'] }] }],
    ['contains', { contains: 'liver' }],
    ['attributes', { attributes: ['treatment'] }],
    ['include', { include: ['protocols', 'processing', 'files', 'identifiers'] }],
    ['an offset past the end', { offset: 50 }],
    [
      'every filter at once',
      { where: [{ attribute: 'sex', values: [] }], contains: 'x', attributes: ['age'], offset: 1 },
    ],
  ])('says the same with %s', async (_, input) => {
    serveNone();
    const { data } = await getSamples({ study: 'GSE900', ...input });
    expect(data).toMatchObject({ sampleCount: 0, matched: 0, samples: [], gaps: [], notice: NONE });
    expect(data).not.toHaveProperty('nextOffset');
  });

  it('says the same of samples it is asked for, and how to read them', async () => {
    serveNone(['Reanalysis of: GSM951']);
    const { data } = await getSamples({
      study: 'GSE900',
      samples: ['GSM951'],
      where: [{ attribute: 'sex', values: ['F'] }],
    });
    expect(data).toMatchObject({ sampleCount: 0, matched: 0, gaps: [] });
    expect(data.unavailable).toEqual([{ gsm: 'GSM951', state: 'not_in_study' }]);
    expect(data.notice).toBe(
      `${NONE} It reanalyzes the data of GSM951, which ncbigeo_get_samples reads. Leave study out to read samples of other studies.`,
    );
  });

  it('does not offer to read a sample GEO does not show', async () => {
    serveNone();
    servePage('not-found', 'GSM961');
    const { data } = await getSamples({ study: 'GSE900', samples: ['GSM961'] });
    expect(data.unavailable).toEqual([{ gsm: 'GSM961', state: 'not_found' }]);
    expect(data.notice).toBe(NONE);
  });

  const accessions = (kind: 'GSE' | 'GSM', count: number) =>
    Array.from({ length: count }, (_, n) => `${kind}${100 + n}`);

  it.each([
    [
      accessions('GSM', 5),
      'GSM100, GSM101, GSM102, GSM103, GSM104, which ncbigeo_get_samples reads.',
    ],
    [
      accessions('GSM', 6),
      '6 samples, which ncbigeo_get_samples reads: ncbigeo_get_study lists them in reanalysisOf.',
    ],
    [
      [...accessions('GSE', 1), ...accessions('GSM', 5)],
      '1 study and 5 samples, which ncbigeo_get_samples reads: ncbigeo_get_study lists them in reanalysisOf.',
    ],
    [
      accessions('GSE', 6),
      '6 studies, which ncbigeo_get_samples reads: ncbigeo_get_study lists them in reanalysisOf.',
    ],
  ])('names up to five accessions it reanalyzes, and counts more: %j', async (used, said) => {
    serveNone(used.map((accession) => `Reanalysis of: ${accession}`));
    const { data } = await getSamples({ study: 'GSE900' });
    expect(data.notice).toBe(`${NONE} It reanalyzes the data of ${said}`);
  });

  it('sends the caller to the parts of a SuperSeries', async () => {
    serveNone(['SuperSeries of: GSE901', 'SuperSeries of: GSE902']);
    const { data } = await getSamples({ study: 'GSE900' });
    expect(data.notice).toBe(
      `${NONE} It is a SuperSeries: open its parts, GSE901, GSE902, with ncbigeo_get_study.`,
    );
  });

  it('does not say what files it has when they cannot be listed', async () => {
    serveNone();
    ncbi.file(supplFolder('GSE900'), [status(503)]);
    const { data } = await getSamples({ study: 'GSE900' });
    expect(data.notice).toBe(`${NONE} Its files could not be listed: try ncbigeo_list_files.`);
    expect(data.gaps).toEqual([
      {
        part: 'supplementary files',
        reason: "NCBI's file server answered with HTTP status 503.",
      },
    ]);
  });

  it('is not what a study is whose samples the viewer does not send', async () => {
    serveStudy(ncbi, { gse: 'GSE900', samples: [], listed: ['GSM901'] });
    ncbi.eutils('esummary', {}, summaries([summary('GSE900')]));
    const answer = await getSamples({ study: 'GSE900' });
    expectFailure(answer, JsonRpcErrorCode.ServiceUnavailable, 'upstream_unavailable', RETRY);
    expect(answer.failure?.data.retryable).toBe(true);
  });

  describe('with SQL tables', () => {
    useCanvas();

    it('has nothing to stage, and names no table', async () => {
      serveNone();
      const { data, text } = await getSamples({ study: 'GSE900', stage: true });
      expect(data).not.toHaveProperty('staged');
      expect(data.notice).toBe(`${NONE} Nothing was staged.`);
      expect(text).not.toContain('gse900_samples');
    });
  });
});

describe('pages', () => {
  const many = Array.from({ length: 1002 }, (_, n) => ({
    gsm: `GSM${1001 + n}`,
    characteristics: [`donor: d${n}`],
  }));

  it('of one row walk the whole sheet, each sample once', async () => {
    serveFour();
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data }: Awaited<ReturnType<typeof getSamples>> = await getSamples({
        study: 'GSE900',
        limit: 1,
        offset,
      });
      expect(data).toMatchObject({ matched: 4, offset });
      expect(data.attributes[0]?.samplesWith).toBe(4);
      seen.push(...gsmsOf(data));
      offset = data.nextOffset;
    }
    expect(seen).toEqual(['GSM901', 'GSM902', 'GSM903', 'GSM904']);
  });

  it('end at the last row, and say so past it', async () => {
    serveFour();
    const last = await getSamples({ study: 'GSE900', offset: 3 });
    expect(gsmsOf(last.data)).toEqual(['GSM904']);
    expect(last.data).not.toHaveProperty('nextOffset');
    const past = await getSamples({ study: 'GSE900', offset: 4 });
    expect(past.data).toMatchObject({ matched: 4, samples: [] });
    expect(past.data).not.toHaveProperty('nextOffset');
    expect(past.data.notice).toBe('offset 4 is past the last of 4 matched samples.');
  });

  it('hold at most 1,000 rows, and say so for a larger limit', async () => {
    serveFour({ samples: many });
    const { data, text } = await getSamples({ study: 'GSE900', limit: 1000, value_limit: 1 });
    expect(data.samples).toHaveLength(1000);
    expect(data.nextOffset).toBe(1000);
    expect(data.notice).toBeUndefined();
    expect(text).toContain('Next page: offset 1000.');
    const over = await getSamples({ study: 'GSE900', limit: 2000, value_limit: 3000 });
    expect(over.data.samples).toHaveLength(1000);
    expect(over.data.attributes[0]).toMatchObject({ distinct: 1002, valuesOmitted: 2 });
    expect(over.data.notice).toBe(
      'limit was 2000 and 1000 was used, the most one call returns. value_limit was 3000 and 1000 was used, the most one call returns.',
    );
  });

  describe('with clamping off', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    it.each(['limit', 'value_limit'])('%s over the cap is refused', async (field) => {
      vi.stubEnv('NCBIGEO_CLAMP_LIMITS', 'false');
      vi.resetModules();
      const strict = await import('@/mcp-server/tools/definitions/get-samples.tool.js');
      const { failure } = await callTool(strict.getSamplesTool, { study: 'GSE900', [field]: 1001 });
      expect(failure?.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(failure?.message).toContain('1000');
      expect(ncbi.requests()).toHaveLength(0);
    });
  });
});

describe('stage', () => {
  describe('on a deployment with SQL tables', () => {
    const canvas = useCanvas();

    it('loads every matched sample, whatever the page, with one column an attribute', async () => {
      serveAlzheimer();
      const { data, text } = await getSamples({ study: 'GSE1297', stage: true, limit: 1 });
      expect(data.samples).toHaveLength(1);
      expect(data.staged).toMatchObject({
        tables: [
          {
            name: 'gse1297_samples',
            kind: 'table',
            rows: 3,
            description:
              'One row per sample of GSE1297. Attribute columns are text as the submitter wrote it, letter case and accents included. TRY_CAST(column AS DOUBLE) gives a number, or NULL for a value such as 56 years.',
          },
        ],
        replaced: [],
      });
      const { canvasId } = data.staged as { canvasId: string };
      expect(data.staged?.next).toContain(`ncbigeo_dataframe_describe with canvas_id ${canvasId}`);
      expect(text).toContain(`\`${canvasId}\``);
      const sql =
        'SELECT gsm, ch1_group, ch1_nft, curated_disease_state FROM gse1297_samples ORDER BY gsm';
      expect(await canvas.rows({ canvasId }, sql)).toEqual([
        { gsm: 'GSM21203', ch1_group: 'Severe', ch1_nft: '21', curated_disease_state: 'severe AD' },
        {
          gsm: 'GSM21204',
          ch1_group: 'Incipient',
          ch1_nft: '65.8',
          curated_disease_state: 'incipient AD',
        },
        {
          gsm: 'GSM21205',
          ch1_group: 'Incipient',
          ch1_nft: '12',
          curated_disease_state: 'incipient AD',
        },
      ]);
    });

    it('loads every attribute, also when the answer returns one, as the whole study', async () => {
      serveFour();
      const { data } = await getSamples({ study: 'GSE900', attributes: ['sex'], stage: true });
      expect(data.attributes.map(({ key }) => key)).toEqual(['sex']);
      expect(data.staged?.tables.map(({ name }) => name)).toEqual(['gse900_samples']);
      const target = { canvasId: data.staged?.canvasId ?? '' };
      const sql = 'SELECT ch1_treatment, ch1_sex FROM gse900_samples ORDER BY gsm LIMIT 1';
      expect(await canvas.rows(target, sql)).toEqual([{ ch1_treatment: 'drug', ch1_sex: 'F' }]);
    });

    it('replaces its own table the second time, and gives a selection a name of its own', async () => {
      serveFour();
      const caller = testContext();
      const whole = await getSamples({ study: 'GSE900', stage: true }, { caller });
      const canvas_id = whole.data.staged?.canvasId ?? '';
      const again = await getSamples({ study: 'GSE900', stage: true, canvas_id }, { caller });
      expect(again.data.staged).toMatchObject({
        canvasId: canvas_id,
        tables: [{ name: 'gse900_samples', rows: 4 }],
        replaced: ['gse900_samples'],
      });
      expect(again.text).toContain('Replaced: `gse900_samples`');

      const where = [{ attribute: 'treatment', values: ['drug'] }];
      const some = await getSamples({ study: 'GSE900', where, stage: true, canvas_id }, { caller });
      const [table] = some.data.staged?.tables ?? [];
      expect(table).toMatchObject({ rows: 2 });
      expect(table?.name).toMatch(/^gse900_samples_[0-9a-f]{6}$/);
      expect(await canvas.names({ canvasId: canvas_id })).toEqual(['gse900_samples', table?.name]);
      const count = 'SELECT count(*) AS n FROM gse900_samples';
      expect(await canvas.rows({ canvasId: canvas_id }, count)).toEqual([{ n: '4' }]);
    });

    it('does not call a sheet with a gap the whole study', async () => {
      serveFour({ samples: [first], listed: ['GSM901', 'GSM902'] });
      ncbi.viewer({ acc: 'GSE900', targ: 'gsm' }, status(503));
      const { data } = await getSamples({ study: 'GSE900', stage: true });
      expect(data.gaps).toContainEqual({
        part: 'samples of GSE900',
        reason: "1 of the study's 2 samples were not read.",
      });
      expect(data.staged?.tables[0]).toMatchObject({
        name: expect.stringMatching(/^gse900_samples_[0-9a-f]{6}$/),
        rows: 1,
        description: expect.stringMatching(/^One row per selected sample of GSE900\. /),
      });
    });

    it('stages nothing, and says so, when no sample matches', async () => {
      serveFour();
      const { data } = await getSamples({ study: 'GSE900', contains: 'kidney', stage: true });
      expect(data).not.toHaveProperty('staged');
      expect(data.notice).toMatch(/contains "kidney"\. Nothing was staged\.$/);
    });

    it('refuses a canvas that is gone before it asks NCBI anything', async () => {
      const answer = await getSamples({ study: 'GSE900', stage: true, canvas_id: 'abcdefghij' });
      const hint = 'without canvas_id to get a new canvas';
      expectFailure(answer, JsonRpcErrorCode.NotFound, 'canvas_not_found', hint);
      expect(ncbi.requests()).toHaveLength(0);
    });
  });

  describe('on a deployment whose canvases are all taken', () => {
    useCanvas({ maxCanvasesPerTenant: 1 });

    it('says to pass a canvas_id or leave stage out', async () => {
      serveFour();
      await getSamples({ study: 'GSE900', stage: true });
      const answer = await getSamples({ study: 'GSE900', stage: true });
      const hint = 'Pass a canvas_id you already hold, or call again without stage.';
      expectFailure(answer, JsonRpcErrorCode.RateLimited, 'canvas_capacity_exhausted', hint);
    });
  });

  it('is refused at once on a deployment without SQL tables', async () => {
    const answer = await getSamples({ study: 'GSE900', stage: true });
    const hint = 'Call again without stage and page the results instead.';
    expectFailure(answer, JsonRpcErrorCode.ServiceUnavailable, 'canvas_unavailable', hint);
    expect(ncbi.requests()).toHaveLength(0);
  });

  it('is what canvas_id is for: without it the ID is not used, and the notice says so', async () => {
    serveFour();
    const { data } = await getSamples({ study: 'GSE900', canvas_id: 'abcdefghij' });
    expect(data.matched).toBe(4);
    expect(data.notice).toBe('canvas_id was not used, since stage is not true.');
  });
});

describe('text a submitter wrote', () => {
  it('stays in its cell of the table and is returned as written', async () => {
    const value = 'a | b \\| c <b>x</b> ![i](https://evil.example/i.png)';
    const title = '[click](https://evil.example) | row';
    const hidden = `in${String.fromCodePoint(0x200b)}visible${String.fromCodePoint(0x2028)}line`;
    serveFour({
      samples: [
        { gsm: 'GSM901', title, characteristics: [`__proto__: ${value}`, 'a|b\\: 1'] },
        { gsm: 'GSM902', title: hidden, characteristics: ['__proto__: plain', 'a|b\\: 2'] },
      ],
    });
    const { data, text, rows } = await getSamples({ study: 'GSE900' });
    expect(data.samples.map((sample) => sample.title)).toEqual([title, hidden]);
    expect(data.samples[0]?.attributes).toEqual([
      { key: '__proto__', value },
      { key: 'a|b\\', value: '1' },
    ]);
    // Two samples are two rows, with as many cells each as the header has.
    const cells = (row = '') => row.split(/(?<!\\)\|/).length;
    const header = text.split('\n').find((line) => line.startsWith('| Sample | Title |'));
    expect(header).toContain('| `__proto__` | `a\\|b\\` |');
    expect(rows('GSM901').map(cells)).toEqual([cells(header)]);
    expect(rows('GSM902').map(cells)).toEqual([cells(header)]);
    // Inside a code span nothing is live, so what is left has to be escaped.
    const live = text.replace(/`[^`\n]*`/g, '');
    expect(live).not.toMatch(/(?<!\\)\[(?:i|click)\]\(https:\/\/evil/);
    expect(live).not.toMatch(/(?<!\\)<b>/);
    const picked = await getSamples({
      study: 'GSE900',
      where: [{ attribute: '__proto__', values: ['plain'] }],
    });
    expect(gsmsOf(picked.data)).toEqual(['GSM902']);
  });
});

describe('a host that does not answer', () => {
  it('costs the curated groups when it is the search index', async () => {
    serveAlzheimer();
    ncbi.eutils('esummary', {}, [status(500)]);
    const { data, text } = await getSamples({ study: 'GSE1297' });
    expect(data.matched).toBe(3);
    expect(data.attributes.map(({ kind }) => kind)).not.toContain('curated');
    expect(data.gaps).toMatchObject([{ part: 'curated groups of GSE1297' }]);
    expect(text).toContain('- curated groups of GSE1297: ');
  });

  it('is replaced by the record viewer when it is the file server', async () => {
    serveFour();
    ncbi.file(matrixFolder('GSE900'), status(503));
    const { data } = await getSamples({ study: 'GSE900' });
    expect(gsmsOf(data)).toEqual(['GSM901', 'GSM902', 'GSM903', 'GSM904']);
    expect(data.sources).toEqual([{ study: 'GSE900', from: 'record_viewer' }]);
  });

  it('leaves samples unknown, never not found, when their state cannot be looked up', async () => {
    ncbi.eutils('esummary', {}, [status(500)]);
    ncbi.viewer({ acc: 'GSM901' }, status(503));
    ncbi.missing('samples/GSMnnn/GSM901/');
    const { data } = await getSamples({ samples: ['GSM901'] });
    expect(data.unavailable).toEqual([{ gsm: 'GSM901', state: 'unknown' }]);
    expect(data.gaps.map(({ part }) => part)).toEqual(['sample index', 'sample states']);
  });

  it('is an error when nothing else has the samples', async () => {
    ncbi.missing(matrixFolder('GSE900'));
    ncbi.missing(matrixFolder('GSE900').replace('matrix/', ''));
    ncbi.viewer({ acc: 'GSE900' }, status(503));
    ncbi.eutils('esummary', {}, summaries([summary('GSE900')]));
    const answer = await getSamples({ study: 'GSE900' });
    expectFailure(answer, JsonRpcErrorCode.ServiceUnavailable, 'upstream_unavailable', RETRY);
  });
});

describe('failures', () => {
  it('asks for a study or samples when neither is given, or both are blank', async () => {
    const hint = 'Pass study with a GSE accession, or samples with GSM accessions.';
    for (const input of [{}, { study: '', samples: [] }, { study: ' ', samples: [''] }]) {
      const answer = await getSamples(input);
      expectFailure(answer, JsonRpcErrorCode.ValidationError, 'no_target', hint);
    }
  });

  it.each([
    [{ study: 'GSM901' }, '"GSM901" is not a GSE accession.'],
    [{ samples: ['GSM901', 'GSE900'] }, '"GSE900" is not a GSM accession.'],
  ])('refuses %j', async (input, message) => {
    const answer = await getSamples(input);
    const hint = 'Pass a GSE in study, such as GSE164073, and GSMs in samples';
    expectFailure(answer, JsonRpcErrorCode.ValidationError, 'invalid_accession', hint);
    expect(answer.failure?.message).toBe(message);
    expect(ncbi.requests()).toHaveLength(0);
  });

  it.each([
    ['private', 'accession_private', 'on the date in the message', 'Jun 17, 2029'],
    ['deleted', 'accession_deleted', "using the paper's PMID", 'Jul 22, 2024'],
    ['not-found', 'accession_not_found', 'Check the digits', 'Could not find'],
  ] as const)('of a study that is %s name it', async (page, reason, hint, inMessage) => {
    servePage(page, 'GSE900');
    ncbi.missing(matrixFolder('GSE900'));
    ncbi.eutils('esummary', {}, summaries([]));
    const answer = await getSamples({ study: 'GSE900' });
    expectFailure(answer, JsonRpcErrorCode.NotFound, reason, hint);
    expect(answer.failure?.message).toContain(inMessage);
  });

  it('passes on how long to wait when NCBI limits requests', async () => {
    ncbi.missing(matrixFolder('GSE900'));
    ncbi.missing(matrixFolder('GSE900').replace('matrix/', ''));
    ncbi.viewer({ acc: 'GSE900' }, status(429, { 'retry-after': '45' }));
    ncbi.eutils('esummary', {}, summaries([summary('GSE900')]));
    const answer = await getSamples({ study: 'GSE900' });
    expectFailure(answer, JsonRpcErrorCode.RateLimited, 'rate_limited', 'seconds in retryAfter');
    expect(answer.failure?.data.retryAfter).toBe(45);
  });

  it('ends after 50 seconds', async () => {
    serveFour();
    ncbi.missing(matrixFolder('GSE900'));
    ncbi.viewer({ acc: 'GSE900', targ: 'gsm' }, stalled);
    const answer = callTool(getSamplesTool, { study: 'GSE900' });
    await clock.advance(5_000);
    await clock.advance(45_000);
    expectFailure(
      await answer,
      JsonRpcErrorCode.Timeout,
      'call_timed_out',
      'pass fewer accessions',
    );
  });

  it('stops asking when the caller cancels', async () => {
    serveFour();
    ncbi.file(`${matrixFolder('GSE900')}GSE900_series_matrix.txt.gz`, stalled);
    const caller = new AbortController();
    const answer = callTool(getSamplesTool, { study: 'GSE900' }, { signal: caller.signal });
    await clock.advance(3_000);
    const sent = ncbi.requests().length;
    caller.abort(new Error('The user stopped it.'));
    expect((await clock.settle(answer)).failure).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
      message: expect.stringContaining('was aborted'),
    });
    await clock.advance(10_000);
    expect(ncbi.requests()).toHaveLength(sent);
  });
});
