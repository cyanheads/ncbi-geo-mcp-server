/**
 * @fileoverview Tests for the SRA runs `ncbigeo_get_samples` adds with `include: ["identifiers"]`: which samples have them, the three things their absence can mean, and how a page shows them.
 * @module tests/tools/sample-runs.test
 */

import { describe, expect, it } from 'vitest';
import { getSamplesTool } from '@/mcp-server/tools/definitions/get-samples.tool.js';
import { useCanvas } from '../helpers/canvas.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { serveStudy, summaries, summary } from '../helpers/geo-answers.js';
import { type Reply, stalled, status, useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';
import { plainExperiments, type RunCells, runTables } from '../helpers/sra-answers.js';
import { callTool, type ToolCallOptions } from '../helpers/tool-calls.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();

type Input = Parameters<typeof callTool<typeof getSamplesTool>>[1];
const getSamples = (input: Input = {}, options?: ToolCallOptions) =>
  clock.settle(
    callTool(getSamplesTool, { study: 'GSE900', include: ['identifiers'], ...input }, options),
  );

const sraLink = (srx = '') => (srx ? `SRA: https://www.ncbi.nlm.nih.gov/sra?term=${srx}` : '');

/** GSE900 with a sample GSM901, GSM902, … for each entry: the SRA experiments its record links. */
function serveLinked(links: string[][]): void {
  const samples = links.map((_, index) => ({ gsm: `GSM${901 + index}`, title: `T${index + 1}` }));
  const relation = (read: (own: string[]) => string) =>
    ['!Sample_relation', ...links.map((own) => `"${read(own)}"`)].join('\t');
  const matrixLines = [
    relation(() => 'BioSample: https://www.ncbi.nlm.nih.gov/biosample/SAMN42720882'),
    relation(([first]) => sraLink(first)),
    relation(([, second]) => sraLink(second)),
  ];
  serveStudy(ncbi, { gse: 'GSE900', samples, matrixLines });
  ncbi.eutils('esummary', {}, summaries([summary('GSE900')]));
}

const serveRuns = (known: Record<string, (string | RunCells)[]>) =>
  ncbi.eutils('efetch', { db: 'sra' }, [runTables(known)]);
const failRuns = (...replies: Reply[]) => ncbi.eutils('efetch', { db: 'sra' }, replies);

/** The lists SRA was asked about. */
const asked = () =>
  ncbi
    .requests('eutils')
    .filter(({ path }) => path === 'efetch.fcgi')
    .map(({ params: { id = '' } }) => id.split(','));

const plain = { spots: 1000, bases: 150_000, layout: 'PAIRED', sizeMb: 12 };

describe('runs of a page of samples', () => {
  it('are given for each sample with an experiment, and none for an array', async () => {
    serveLinked([['SRX1'], [], ['SRX3']]);
    serveRuns({
      SRX1: ['SRR11', { Run: 'SRR12', spots: '7', bases: '8', size_MB: '0', LibraryLayout: '' }],
      SRX3: ['SRR31'],
    });
    const { data, text, rows } = await getSamples();
    expect(data.samples.map(({ identifiers }) => identifiers)).toEqual([
      {
        srx: 'SRX1',
        biosample: 'SAMN42720882',
        relations: [],
        runs: [
          { srr: 'SRR11', ...plain },
          { srr: 'SRR12', spots: 7, bases: 8, sizeMb: 0 },
        ],
      },
      { biosample: 'SAMN42720882', relations: [] },
      {
        srx: 'SRX3',
        biosample: 'SAMN42720882',
        relations: [],
        runs: [{ srr: 'SRR31', ...plain }],
      },
    ]);
    expect(asked()).toEqual([['SRX1', 'SRX3']]);
    expect(data.gaps).toEqual([]);
    expect(data.notice).not.toMatch(/SRA/);

    expect(text).toContain('| Sample | Title | SRA experiment | SRA runs |');
    expect(rows('GSM901')).toEqual(['| GSM901 | T1 | SRX1 | 2 |']);
    expect(rows('GSM902')).toEqual(['| GSM902 | T2 |  |  |']);
    expect(text).toContain('| SRA run | Sample | Spots | Bases | Layout | Size (MB) |');
    expect(rows('SRR11')).toEqual(['| SRR11 | GSM901 | 1000 | 150000 | PAIRED | 12 |']);
    expect(rows('SRR12')).toEqual(['| SRR12 | GSM901 | 7 | 8 |  | 0 |']);
    expect(text).toContain('An empty cell means that SRA gives no value.');
  });

  it('name the experiment of a sample that has a second one', async () => {
    serveLinked([['SRX1', 'SRX2'], ['SRX3']]);
    serveRuns({ SRX1: ['SRR11'], SRX2: ['SRR21'], SRX3: ['SRR31'] });
    const { data, rows, text } = await getSamples();
    expect(data.samples[0]?.identifiers).toEqual({
      srx: 'SRX1',
      biosample: 'SAMN42720882',
      relations: ['SRA: https://www.ncbi.nlm.nih.gov/sra?term=SRX2'],
      runs: [
        { srr: 'SRR11', ...plain },
        { srr: 'SRR21', srx: 'SRX2', ...plain },
      ],
    });
    expect(data.samples[1]?.identifiers?.runs?.[0]).not.toHaveProperty('srx');
    expect(text).toContain('| SRA run | Sample | Experiment | Spots |');
    expect(rows('SRR11')).toEqual(['| SRR11 | GSM901 | SRX1 | 1000 | 150000 | PAIRED | 12 |']);
    expect(rows('SRR21')).toEqual(['| SRR21 | GSM901 | SRX2 | 1000 | 150000 | PAIRED | 12 |']);
    expect(rows('SRR31')).toEqual(['| SRR31 | GSM902 | SRX3 | 1000 | 150000 | PAIRED | 12 |']);
  });

  it('are asked for the rows returned, not for every matched sample', async () => {
    serveLinked([['SRX1'], ['SRX2'], ['SRX3'], ['SRX4']]);
    serveRuns({ SRX2: ['SRR2'], SRX3: ['SRR3'] });
    const { data } = await getSamples({ offset: 1, limit: 2 });
    expect(data.samples.map(({ gsm }) => gsm)).toEqual(['GSM902', 'GSM903']);
    expect(asked()).toEqual([['SRX2', 'SRX3']]);
  });

  it.each([
    ['another part is asked for', { include: ['protocols'] }],
    ['the page is empty', { offset: 9 }],
  ] satisfies [string, Input][])('cost no request when %s', async (_case, input) => {
    serveLinked([['SRX1']]);
    const { data } = await getSamples(input);
    expect(asked()).toEqual([]);
    for (const sample of data.samples) expect(sample).not.toHaveProperty('identifiers');
  });

  it('cost no request in a study of arrays', async () => {
    serveLinked([[], []]);
    const { data, text } = await getSamples();
    expect(asked()).toEqual([]);
    expect(data.samples[0]?.identifiers).not.toHaveProperty('runs');
    expect(text).not.toMatch(/SRA/);
  });

  it('are all shown for a sample with hundreds, whose own row stays short', async () => {
    const runs = Array.from({ length: 300 }, (_, index) => `SRR${5000 + index}`);
    serveLinked([['SRX1'], ['SRX2']]);
    serveRuns({ SRX1: runs, SRX2: ['SRR1'] });
    const { data, rows } = await getSamples();
    expect(data.samples[0]?.identifiers?.runs).toHaveLength(300);
    expect(rows('GSM901')).toEqual(['| GSM901 | T1 | SRX1 | 300 |']);
    expect(runs.filter((srr) => rows(srr).length === 1)).toHaveLength(300);
  });
});

describe('a sample without runs', () => {
  it('has an empty list when SRA lists none, and the notice names its experiment', async () => {
    serveLinked([['SRX1'], ['SRX8541042']]);
    serveRuns({ SRX1: ['SRR1'], SRX8541042: [] });
    const { data, rows } = await getSamples();
    expect(data.samples[1]?.identifiers?.runs).toEqual([]);
    expect(data.notice).toContain(
      'SRA lists no public run for SRX8541042. Reads can be withdrawn, or under controlled access in dbGaP.',
    );
    expect(data.gaps).toEqual([]);
    expect(rows('GSM902')).toEqual(['| GSM902 | T2 | SRX8541042 | _none_ |']);
  });

  it('has one notice for a page on which no experiment has a run', async () => {
    serveLinked([['SRX1'], ['SRX2'], []]);
    serveRuns({ SRX1: [], SRX2: [] });
    const { data } = await getSamples();
    expect(data.samples.map(({ identifiers }) => identifiers?.runs)).toEqual([[], [], undefined]);
    expect(data.notice).toContain(
      'SRA lists no public run for any of the 2 SRA experiments shown. Reads can be',
    );
  });

  it('has no list when SRA could not be read, which is said to be unknown', async () => {
    serveLinked([['SRX1'], ['SRX2'], []]);
    failRuns(status(500));
    const { data, text, rows } = await getSamples();
    expect(data.samples).toHaveLength(3);
    for (const { identifiers } of data.samples) expect(identifiers).not.toHaveProperty('runs');
    expect(data.notice).toContain(
      'The SRA runs of 2 of the 3 samples shown could not be read, so whether SRA has any is unknown. Repeat the same call, which asks only for those.',
    );
    expect(data.notice).not.toContain('no public run');
    expect(data.gaps).toEqual([
      { part: 'SRA runs', reason: "NCBI's search service answered with HTTP status 500." },
    ]);
    expect(text).toContain('- SRA runs: ');
    expect(rows('GSM901')).toEqual(['| GSM901 | T1 | SRX1 | _not read_ |']);
    expect(rows('GSM903')).toEqual(['| GSM903 | T3 |  |  |']);
  });

  it('is unknown, too, when one of its two experiments is', async () => {
    serveLinked([['SRX1', 'SRX2'], ['SRX3']]);
    const table = runTables({ SRX1: ['SRR1'], SRX2: [], SRX3: ['SRR3'] });
    failRuns(table, status(500));
    const { data } = await getSamples();
    expect(data.samples[0]?.identifiers).not.toHaveProperty('runs');
    expect(data.samples[1]?.identifiers?.runs).toHaveLength(1);
    expect(data.notice).toContain('The SRA runs of 1 of the 2 samples shown could not be read');
  });

  it('can be one of a page where the other lists were read', async () => {
    const all = plainExperiments(120);
    serveLinked(Object.keys(all).map((srx) => [srx]));
    const answers = runTables(all);
    failRuns((request) =>
      request.params.id?.includes('SRX1001') ? status(503)(request) : answers(request),
    );
    const { data } = await getSamples({ limit: 120 });
    const withRuns = data.samples.filter(({ identifiers }) => identifiers?.runs);
    expect(withRuns).toHaveLength(70);
    expect(data.notice).toContain('The SRA runs of 50 of the 120 samples shown');
  });

  it('holds back the answer for 30 seconds at most, and the gap does not blame the whole call', async () => {
    serveLinked([['SRX1']]);
    failRuns(stalled);
    let isOver = false;
    const answering = callTool(getSamplesTool, { study: 'GSE900', include: ['identifiers'] });
    answering.finally(() => {
      isOver = true;
    });
    await clock.advance(29_000);
    expect(isOver).toBe(false);
    await clock.advance(2000);
    expect(isOver).toBe(true);
    const { data } = await answering;
    expect(data.samples).toHaveLength(1);
    expect(data.gaps).toEqual([
      {
        part: 'SRA runs',
        reason: 'It took longer than the time this call keeps for it.',
      },
    ]);
  });

  it('is no answer at all once the caller has cancelled', async () => {
    serveLinked([['SRX1']]);
    failRuns(stalled);
    const caller = new AbortController();
    const answering = callTool(
      getSamplesTool,
      { study: 'GSE900', include: ['identifiers'] },
      { signal: caller.signal },
    );
    await clock.advance(5000);
    expect(asked()).toHaveLength(1);
    caller.abort(new Error('The caller left.'));
    expect((await answering).failure).toBeDefined();
  });
});

describe('with stage', () => {
  useCanvas();

  it('covers the page, while the table has every sample', async () => {
    serveLinked([['SRX1'], ['SRX2'], ['SRX3']]);
    serveRuns({ SRX1: ['SRR1'] });
    const { data } = await getSamples({ limit: 1, stage: true });
    expect(data.staged?.tables[0]?.rows).toBe(3);
    expect(data.samples[0]?.identifiers?.runs).toEqual([{ srr: 'SRR1', ...plain }]);
    expect(asked()).toEqual([['SRX1']]);
  });
});
