/**
 * @fileoverview Tests for loading a sample sheet into DuckDB: one row per sample, one text column per attribute.
 * @module tests/services/canvas/sample-sheet-stage.test
 */

import { describe, expect, it } from 'vitest';
import { tableRecords } from '@/services/canvas/table-metadata.js';
import type { Sample, SampleSheet } from '@/services/ncbi/types.js';
import { useCanvas } from '../../helpers/canvas.js';
import { laterCall, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText, gz } from '../../helpers/fixtures.js';
import { useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';
import { attributeOf, sampleOf, sheetOf } from '../../helpers/staged-data.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();
const canvas = useCanvas();

/** Stages each selection on one canvas, each in a call of its own. */
async function stage(...loads: [sheet: SampleSheet, selected?: Sample[]][]) {
  const ctx = testContext({ toolName: 'ncbigeo_get_samples' });
  const { canvasId } = await services.staging.open(undefined, ctx);
  const targets = [];
  for (const [sheet, selected] of loads) {
    const target = { canvasId, tables: [], replaced: [] };
    const call = laterCall(ctx, { toolName: 'ncbigeo_get_samples' });
    await clock.settle(services.staging.samples(sheet, selected, target, call));
    targets.push({ ...target, name: (target.tables[0] as unknown as { name: string }).name });
  }
  return { canvasId, ctx, targets };
}

describe('a whole sheet', () => {
  it("of a real study has the submitter's attributes as columns of text", async () => {
    const folder = 'series/GSE1nnn/GSE1297/matrix/';
    ncbi.viewer({ acc: 'GSE1297', targ: 'self' }, fixtureText('viewer/GSE1297.self.txt'));
    ncbi.eutils('esummary', { db: 'gds' }, { result: { uids: [] } });
    ncbi.directory(folder, [{ name: 'GSE1297_series_matrix.txt.gz', size: '1.5M' }]);
    ncbi.file(
      `${folder}GSE1297_series_matrix.txt.gz`,
      gz(fixtureText('matrix/GSE1297_series_matrix.txt')),
    );
    const sheet = await clock.settle(services.sheets.sheet('GSE1297', testContext()));
    const staged = await stage([sheet]);
    expect(staged.targets[0]).toMatchObject({
      tables: [{ name: 'gse1297_samples', kind: 'table', rows: sheet.samples.length }],
      replaced: [],
    });
    const columns =
      'gsm, title, platform, source_ch1, organism_ch1, label_ch1, ch1_group, ch1_nft, ch1_sex';
    const first = `SELECT ${columns} FROM gse1297_samples WHERE gsm = 'GSM21203'`;
    expect(await canvas.rows(staged, first)).toEqual([
      {
        gsm: 'GSM21203',
        title: 'Severe 701',
        platform: 'GPL96',
        source_ch1: 'hippocampal CA1 tissue',
        organism_ch1: 'Homo sapiens',
        label_ch1: null,
        ch1_group: 'Severe',
        // Text, so that 21 and 65.8 are as the submitter wrote them.
        ch1_nft: '21',
        ch1_sex: 'M',
      },
    ]);
  });

  it('keeps the channels of a two-channel array apart, and absent values null', async () => {
    const sample = sampleOf('GSM1', {
      description: ['line one', 'line two'],
      channels: [
        { channel: 1, source: 'tumor', label: 'Cy5' },
        { channel: 2, source: 'reference', label: 'Cy3', molecule: 'total RNA' },
      ],
      attributes: { treatment: 'drug', 'ch2:treatment': 'none' },
    });
    const bare = sampleOf('GSM2', { channels: [{ channel: 1 }] });
    const sheet = sheetOf([sample, bare], {
      twoChannel: true,
      attributes: [
        attributeOf('treatment'),
        attributeOf('treatment', { key: 'ch2:treatment', channel: 2, column: 'ch2_treatment' }),
      ],
    });
    const staged = await stage([sheet]);
    expect(await canvas.rows(staged, 'SELECT * FROM gse1_samples ORDER BY gsm')).toEqual([
      {
        gsm: 'GSM1',
        title: 'title of GSM1',
        platform: 'GPL570',
        studies: 'GSE1',
        source_ch1: 'tumor',
        organism_ch1: null,
        label_ch1: 'Cy5',
        molecule_ch1: null,
        source_ch2: 'reference',
        organism_ch2: null,
        label_ch2: 'Cy3',
        molecule_ch2: 'total RNA',
        description: 'line one\nline two',
        ch1_treatment: 'drug',
        ch2_treatment: 'none',
      },
      expect.objectContaining({
        gsm: 'GSM2',
        source_ch1: null,
        source_ch2: null,
        description: null,
        ch1_treatment: null,
        ch2_treatment: null,
      }),
    ]);
  });

  it('stages an attribute named like a property of every object, and fields only once', async () => {
    const sheet = sheetOf(
      [sampleOf('GSM1', { attributes: { constructor: 'c', __proto__x: 'p' } }), sampleOf('GSM2')],
      {
        attributes: [
          attributeOf('constructor'),
          attributeOf('__proto__x', { column: 'ch1_proto_x' }),
          attributeOf('source', { kind: 'field', column: 'source_ch1' }),
        ],
      },
    );
    const staged = await stage([sheet]);
    const read =
      'SELECT gsm, ch1_constructor, ch1_proto_x, source_ch1 FROM gse1_samples ORDER BY 1';
    expect(await canvas.rows(staged, read)).toEqual([
      { gsm: 'GSM1', ch1_constructor: 'c', ch1_proto_x: 'p', source_ch1: 'lung' },
      { gsm: 'GSM2', ch1_constructor: null, ch1_proto_x: null, source_ch1: 'lung' },
    ]);
  });

  it('keeps a record with the spelling of each attribute', async () => {
    const attributes = [
      attributeOf('Disease State', { key: 'disease state', column: 'ch1_disease_state' }),
    ];
    const { canvasId, ctx } = await stage([sheetOf([sampleOf('GSM1')], { attributes })]);
    const records = await tableRecords(canvasId, ['gse1_samples'], ctx);
    expect(records.get('gse1_samples')).toEqual({
      identity: expect.any(String),
      kind: 'table',
      labels: [['ch1_disease_state', 'Disease State']],
      sourceTool: 'ncbigeo_get_samples',
      study: 'GSE1',
      platform: 'GPL570',
      sourceDate: '2024-01-02',
      size: expect.objectContaining({ columnCount: 10, otherChars: 0, rowCount: 1 }),
    });
  });

  it('names no platform and no date in the record when the samples have several', async () => {
    const sheet = sheetOf([sampleOf('GSM1')], {
      platforms: ['GPL96', 'GPL97'],
      sources: [
        { study: 'GSE1', from: 'series_matrix', fileDate: '2024-01-02' },
        { study: 'GSE1', from: 'series_matrix', fileDate: '2024-01-03' },
      ],
    });
    const { canvasId, ctx } = await stage([sheet]);
    const record = (await tableRecords(canvasId, ['gse1_samples'], ctx)).get('gse1_samples');
    expect(record).not.toHaveProperty('platform');
    expect(record).not.toHaveProperty('sourceDate');
  });
});

describe('a part of a sheet', () => {
  const [one, two, three] = ['GSM1', 'GSM2', 'GSM3'].map((gsm) => sampleOf(gsm)) as [
    Sample,
    Sample,
    Sample,
  ];
  const sheet = sheetOf([one, two, three]);

  it('has a name of its own and leaves the whole sheet in place', async () => {
    const staged = await stage([sheet], [sheet, [one]], [sheet, [one, two, three]], [sheet]);
    const [whole, part, complete, again] = staged.targets;
    expect(part?.name).toMatch(/^gse1_samples_[0-9a-f]{6}$/);
    // A selection that happens to hold every sample is still a selection.
    expect(complete?.name).toMatch(/^gse1_samples_[0-9a-f]{6}$/);
    expect(new Set([whole?.name, part?.name, complete?.name]).size).toBe(3);
    expect(again?.replaced).toEqual(['gse1_samples']);
    const rows = await canvas.rows(staged, `SELECT gsm FROM ${part?.name}`);
    expect(rows).toEqual([{ gsm: 'GSM1' }]);
    expect(await canvas.rows(staged, 'SELECT count(*)::INT AS n FROM gse1_samples')).toEqual([
      { n: 3 },
    ]);
    const records = await tableRecords(staged.canvasId, [part?.name ?? ''], staged.ctx);
    expect(records.get(part?.name ?? '')).toMatchObject({ narrowedBy: '1 selected samples' });
  });

  it('is replaced by the same samples in another order', async () => {
    const staged = await stage([sheet, [one, two]], [sheet, [two, one]]);
    expect(staged.targets[1]?.replaced).toEqual([staged.targets[0]?.name]);
  });

  it('of several studies carries the name of none, and its list in the hash', async () => {
    const both = { studies: ['GSE1', 'GSE2'] };
    const staged = await stage([sheetOf([one, two], both)], [sheetOf([one, three], both)]);
    const names = staged.targets.map(({ name }) => name);
    expect(names).toEqual([
      expect.stringMatching(/^samples_[0-9a-f]{6}$/),
      expect.stringMatching(/^samples_[0-9a-f]{6}$/),
    ]);
    expect(names[0]).not.toBe(names[1]);
  });

  it('of several studies names the studies of each sample, all of them for one they share', async () => {
    const samples = [
      sampleOf('GSM1', { studies: ['GSE1'] }),
      sampleOf('GSM2', { studies: ['GSE2'] }),
      sampleOf('GSM3', { studies: ['GSE1', 'GSE2'] }),
      sampleOf('GSM4', { studies: ['GSE2'] }),
    ];
    const sheet = sheetOf(samples, { studies: ['GSE1', 'GSE2'] });
    const staged = await stage([sheet, samples]);
    const count = `SELECT studies, count(*)::INT AS n FROM ${staged.targets[0]?.name} GROUP BY studies ORDER BY studies`;
    expect(await canvas.rows(staged, count)).toEqual([
      { studies: 'GSE1', n: 1 },
      { studies: 'GSE1 GSE2', n: 1 },
      { studies: 'GSE2', n: 2 },
    ]);
  });

  it('can be empty', async () => {
    const staged = await stage([sheet, []]);
    expect(staged.targets[0]?.tables).toEqual([expect.objectContaining({ rows: 0 })]);
    expect(await canvas.rows(staged, `SELECT * FROM ${staged.targets[0]?.name}`)).toEqual([]);
  });
});
