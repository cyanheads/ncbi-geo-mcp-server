/**
 * @fileoverview Tests for the samples behind the tables of `ncbigeo_read_file`: which column is whose, what is said of the columns left, whose processing notes are given, and what is left when the samples cannot be read.
 * @module tests/tools/file-samples.test
 */

import { describe, expect, it } from 'vitest';
import { readFileTool } from '@/mcp-server/tools/definitions/read-file.tool.js';
import { testContext } from '../helpers/context.js';
import { serveGeneNames, TP53 } from '../helpers/expression-data.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { fixture, fixtureText } from '../helpers/fixtures.js';
import { summaries, summary } from '../helpers/geo-answers.js';
import { matrixFolder, type SampleSpec } from '../helpers/geo-records.js';
import { stalled, status, useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';
import { serveFile, serveStudies, tsv } from '../helpers/submitter-files.js';
import { callTool } from '../helpers/tool-calls.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

const FILE = 'GSE900_counts.txt.gz';
type Input = Parameters<typeof callTool<typeof readFileTool>>[1];
const readFile = (input: Partial<Input> = {}) =>
  clock.settle(callTool(readFileTool, { files: [FILE], ...input }));

/** GSE900, made up, with these samples and one file. */
function serveTable(body: string | Uint8Array<ArrayBuffer>, samples: SampleSpec[]): void {
  serveStudies(ncbi, { gse: 'GSE900', samples });
  serveFile(ncbi, FILE, body);
}

const rolesOf = ({ columns }: { columns: { name: string; role: string }[] }) =>
  Object.fromEntries(columns.map(({ name, role }) => [name, role]));

describe('the columns of a study’s table', () => {
  it('belong to samples by name, and those left are named beside the samples left', async () => {
    serveTable(tsv(['Gene', 'Liver 1', 'Liver 2', 'length', 'padj'], ['TP53', 5, 6, 2500, 0.01]), [
      { gsm: 'GSM901', title: 'Liver 1' },
      { gsm: 'GSM902', title: 'Liver 2' },
      { gsm: 'GSM903', title: 'Kidney 1' },
    ]);
    const { data, text, rows } = await readFile();
    expect(rolesOf(data)).toEqual({
      Gene: 'identifier',
      'Liver 1': 'sample',
      'Liver 2': 'sample',
      length: 'number',
      padj: 'statistic',
    });
    expect(data.sampleMatch).toEqual({
      rule: 'sample title',
      matched: [
        { column: 'Liver 1', gsm: 'GSM901', title: 'Liver 1' },
        { column: 'Liver 2', gsm: 'GSM902', title: 'Liver 2' },
      ],
      matchedTotal: 2,
      unmatchedColumns: ['length'],
      unmatchedColumnsTotal: 1,
      unmatchedSamples: [{ gsm: 'GSM903', title: 'Kidney 1' }],
      unmatchedSamplesTotal: 1,
    });
    expect(data.notice).toBe(
      '1 column of numbers matches no sample by name. Compare them with the titles in unmatchedSamples.',
    );
    expect(text).toContain('Number columns without a sample, 1 of 1: `length`');
    expect(rows('GSM903')).toEqual(['| GSM903 | Kidney 1 |']);
  });

  it('pairs a prefixed measure and a qualified count with the same sample', async () => {
    serveTable(tsv(['Gene', 'FPKM.IG-1_S12', 'IG-1_rawCount'], ['TP53', 0.5, 5]), [
      { gsm: 'GSM901', title: 'Donor', description: 'Library name: IG-1' },
    ]);
    const { data, text } = await readFile();
    expect(data.sampleMatch?.matched).toMatchObject([
      { column: 'FPKM.IG-1_S12', gsm: 'GSM901', measure: 'fpkm' },
      { column: 'IG-1_rawCount', gsm: 'GSM901', measure: 'rawcount' },
    ]);
    expect(text).toContain('| GSM901 | Donor | rawcount |');
  });

  it('can be several to a sample, each with its measure', async () => {
    serveTable(tsv(['Gene', 'MEG-1_Count', 'MEG-1_FPKM'], ['TP53', 5, 0.5]), [
      { gsm: 'GSM901', title: 'MEG-1' },
    ]);
    const { data, rows } = await readFile();
    expect(data.sampleMatch?.matched).toEqual([
      { column: 'MEG-1_Count', gsm: 'GSM901', title: 'MEG-1', measure: 'count' },
      { column: 'MEG-1_FPKM', gsm: 'GSM901', title: 'MEG-1', measure: 'fpkm' },
    ]);
    expect(rows('`MEG-1_Count`')[1]).toBe('| `MEG-1_Count` | GSM901 | MEG-1 | count |');
  });

  it('can have their samples in a line of accessions above the header', async () => {
    serveTable(
      tsv(
        ['', 'GSM901', '', 'GSM902', ''],
        ['ID_REF', 'AVG_Signal', 'Detection Pval', 'AVG_Signal', 'Detection Pval'],
        ['ILMN_1', 100.5, 0.01, 200.5, 0],
      ),
      [
        { gsm: 'GSM901', title: 'control' },
        { gsm: 'GSM902', title: 'treated' },
      ],
    );
    const { data } = await readFile();
    expect(data.shownColumns.slice(1)).toEqual([
      'GSM901 AVG_Signal',
      'GSM901 Detection Pval',
      'GSM902 AVG_Signal',
      'GSM902 Detection Pval',
    ]);
    expect(data.sampleMatch).toMatchObject({
      rule: 'GSM accession in the column name',
      matched: [
        { gsm: 'GSM901', measure: 'avg_signal' },
        { gsm: 'GSM901', measure: 'detection pval' },
        { gsm: 'GSM902', measure: 'avg_signal' },
        { gsm: 'GSM902', measure: 'detection pval' },
      ],
      unmatchedColumns: [],
    });
    expect(data.notice).toBeUndefined();
  });

  it('can be a whole word of one title, which the rule says', async () => {
    serveTable(tsv(['Gene', 'IGP102', 'IGP104'], ['TP53', 1, 2]), [
      { gsm: 'GSM901', title: 'prostate tissue IGP102' },
      { gsm: 'GSM902', title: 'prostate tissue IGP104' },
    ]);
    const { data, text } = await readFile();
    expect(data.sampleMatch).toMatchObject({
      rule: 'whole word of one sample title',
      matched: [{ gsm: 'GSM901' }, { gsm: 'GSM902' }],
    });
    expect(text).toContain('2 matched by whole word of one sample title');
  });

  it('are no sample’s when several share a header', async () => {
    serveTable(tsv(['Gene', 'NI', 'NI', 'INF'], ['TP53', 1, 2, 3]), [
      { gsm: 'GSM901', title: 'NI' },
      { gsm: 'GSM902', title: 'INF' },
    ]);
    const { data } = await readFile();
    expect(data.shownColumns).toEqual(['Gene', 'NI', 'NI_2', 'INF']);
    expect(data.sampleMatch).toMatchObject({
      matched: [{ column: 'INF', gsm: 'GSM902' }],
      unmatchedColumns: ['NI', 'NI_2'],
      unmatchedSamples: [{ gsm: 'GSM901', title: 'NI' }],
    });
    expect(data.notice).toMatch(/^2 columns of numbers match no sample by name\./);
  });

  it('that are left can be of samples GEO deleted, whose accessions the notice names', async () => {
    const doses = ['0point1-uM', '1-uM', 'DMSO'];
    const samples = doses.flatMap((dose, group) =>
      [1, 2, 3].map((n) => ({
        // The three samples of the 5 µM dose are gone from between these.
        gsm: `GSM${8_409_789 + 3 * group + n + (group === 2 ? 3 : 0)}`,
        title: `${dose}-dist-sample-${n}`,
      })),
    );
    serveStudies(ncbi, { gse: 'GSE272731', samples });
    serveFile(ncbi, 'GSE272731_counts.txt.gz', fixture('files/GSE272731_counts.txt'));
    const { data, text } = await readFile({ files: ['GSE272731_counts.txt.gz'] });
    expect(data.sampleMatch?.unmatchedColumns.slice(0, 3)).toEqual([
      '5-uM-dist-sample-1',
      '5-uM-dist-sample-2',
      '5-uM-dist-sample-3',
    ]);
    const skipped = ['GSM8409796', 'GSM8409797', 'GSM8409798'];
    expect(data.sampleMatch?.skippedAccessions).toEqual(skipped);
    expect(data.notice).toContain(
      `${skipped.join(', ')} fall between this study's samples and are not listed in it. Pass them to ncbigeo_get_samples to see whether GEO deleted them.`,
    );
    expect(text).toContain(`Accessions the study skips: ${skipped.join(', ')}`);
  });
});

describe('processing notes', () => {
  const samples = [
    { gsm: 'GSM901', title: 'S1', processing: ['Counts.'] },
    { gsm: 'GSM902', title: 'S2', processing: ['Counts.'] },
    { gsm: 'GSM903', title: 'S3', processing: ['Array intensities.'] },
  ];

  it('are those of the samples in the table', async () => {
    serveTable(tsv(['Gene', 'S1', 'S2'], ['TP53', 1, 2]), samples);
    const { data } = await readFile();
    expect(data.dataProcessing).toEqual([{ lines: ['Counts.'], sampleCount: 2 }]);
  });

  it('are those of the whole study when no column could be matched', async () => {
    serveTable(tsv(['Gene', 'a', 'b'], ['TP53', 1, 2]), samples);
    const { data } = await readFile();
    expect(data.dataProcessing).toEqual([
      { lines: ['Counts.'], sampleCount: 2 },
      { lines: ['Array intensities.'], sampleCount: 1 },
    ]);
  });

  it('are those of the one sample for a file of its own, which has no columns to match', async () => {
    serveStudies(ncbi, { gse: 'GSE900', samples });
    serveFile(ncbi, 'GSM903_array.txt.gz', tsv(['Gene', 'value'], ['TP53', 7]));
    const { data } = await readFile({ files: ['GSM903_array.txt.gz'] });
    expect(data.files).toMatchObject([{ name: 'GSM903_array.txt.gz', gsm: 'GSM903' }]);
    expect(data.dataProcessing).toEqual([{ lines: ['Array intensities.'], sampleCount: 1 }]);
    expect(data).not.toHaveProperty('sampleMatch');
    expect(data.shownColumns).toEqual(['Gene', 'value']);
    expect(data.gaps).toEqual([]);
  });
});

describe('a study that lists no samples', () => {
  /** GSE900 without samples, of the study it reanalyzes, and its table. */
  function serveNone(): void {
    const recordLines = [
      '!Series_sample_organism = Homo sapiens',
      '!Series_relation = Reanalysis of: GSE307589',
    ];
    serveStudies(ncbi, { gse: 'GSE900', samples: [], recordLines });
    serveFile(ncbi, FILE, tsv(['Entrez', 'S1', 'S2'], ['7157', 1, 2], ['2064', 3, 4]));
  }

  it('is no gap beside its table, and no column is said to miss a sample', async () => {
    serveNone();
    const { data, text } = await readFile();
    expect(data).toMatchObject({ totalRows: 2, matchedRows: 2, gaps: [], dataProcessing: [] });
    expect(data).not.toHaveProperty('sampleMatch');
    expect(rolesOf(data)).toEqual({ Entrez: 'identifier', S1: 'number', S2: 'number' });
    expect(data.notice).toBe(
      'GSE900 lists no samples of its own. It reanalyzes the data of GSE307589, which ncbigeo_get_samples reads.',
    );
    expect(text).not.toContain('Missing from this answer');
    expect(ncbi.requests('viewer').map(({ params }) => params.targ)).toEqual(['self']);
  });

  it('still has its genes looked up, in the organisms its record names', async () => {
    serveNone();
    serveGeneNames(ncbi, ['TP53'], [TP53]);
    const { data } = await readFile({ genes: ['TP53'] });
    expect(data.rows).toEqual([['7157', '1', '2']]);
    expect(data.geneMatches).toMatchObject([{ input: 'TP53', status: 'matched' }]);
  });

  // The sheet and the record are each kept for an hour, from when they were read.
  it('costs no row when its record is asked for again and does not come', async () => {
    serveNone();
    await clock.settle(services.records.study('GSE900', testContext()));
    await clock.advance(10 * 60_000);
    await readFile();
    await clock.advance(55 * 60_000);
    ncbi.viewer({}, [status(503)]);
    ncbi.missing(matrixFolder('GSE900').replace('matrix/', ''));
    const { data } = await readFile();
    expect(data.rows).toHaveLength(2);
    expect(data.notice).toBe('GSE900 lists no samples of its own.');
    expect(data.gaps.map(({ part }) => part)).toEqual(['study record']);
  });

  it('is named once for several of its files, beside a study with samples', async () => {
    serveNone();
    const table = tsv(['Entrez', 'S1', 'S2'], ['7157', 5, 6]);
    serveStudies(
      ncbi,
      { gse: 'GSE900', samples: [] },
      { gse: 'GSE905', samples: [{ gsm: 'GSM951', title: 'S1' }] },
    );
    for (const name of ['GSE900_more.txt.gz', 'GSE905_counts.txt.gz']) serveFile(ncbi, name, table);
    const files = [FILE, 'GSE900_more.txt.gz', 'GSE905_counts.txt.gz'];
    const { data } = await readFile({ files });
    expect(data.notice?.split('GSE900 lists no samples of its own.')).toHaveLength(2);
    expect(data.notice).not.toContain('GSE905 lists');
    expect(data.sampleMatch?.matched).toMatchObject([{ gsm: 'GSM951' }]);
  });
});

describe('samples that cannot be read', () => {
  const counts = tsv(['Gene', 'S1', 'S2'], ['TP53', 1, 2]);
  const samples = [{ gsm: 'GSM901', title: 'S1' }];

  it('are a gap, and not a table whose columns match none', async () => {
    serveTable(counts, samples);
    ncbi.file(matrixFolder('GSE900'), status(503));
    ncbi.viewer({ acc: 'GSE900' }, status(503));
    const { data, text } = await readFile();
    expect(data.rows).toEqual([['TP53', '1', '2']]);
    expect(data).not.toHaveProperty('sampleMatch');
    expect(data.gaps).toMatchObject([{ part: 'samples of GSE900' }]);
    expect(rolesOf(data)).toMatchObject({ S1: 'number', S2: 'number' });
    expect(data.notice).toBeUndefined();
    expect(text).not.toContain('Columns and their samples');
    expect(text).toContain('**Missing from this answer**\n\n- samples of GSE900:');
  });

  it('are left behind in time for the rows when they stall', async () => {
    serveTable(counts, samples);
    ncbi.file(matrixFolder('GSE900'), stalled);
    ncbi.viewer({ acc: 'GSE900' }, stalled);
    const answer = callTool(readFileTool, { files: [FILE] });
    await clock.advance(46_000);
    const { data } = await clock.settle(answer);
    expect(data.rows).toHaveLength(1);
    expect(data.gaps.map(({ part }) => part)).toEqual(['samples of GSE900']);
  });

  it('can be a study that GEO withdrew, whose files outlast it', async () => {
    serveTable(counts, samples);
    ncbi.missing(matrixFolder('GSE900'));
    const page = fixtureText('viewer/deleted.html').replace(/GSM\d+(?=")/g, 'GSE900');
    ncbi.viewer({ acc: 'GSE900' }, page);
    const { data } = await readFile();
    expect(data.rows).toHaveLength(1);
    expect(data).not.toHaveProperty('sampleMatch');
    expect(data.gaps).toEqual([
      {
        part: 'samples of GSE900',
        reason: 'Accession "GSE900" was deleted by the GEO staff on Jul 22, 2024.',
      },
    ]);
  });

  it.each([
    ['private', 'GSM961 is private until 2029-06-17.'],
    ['deleted', 'GEO deleted GSM961 on 2024-07-22.'],
    ['not-found', 'GEO has no sample GSM961.'],
  ])('can be one sample that is %s, whose file outlasts it', async (name, reason) => {
    ncbi.eutils('esummary', {}, summaries([]));
    const page = fixtureText(`viewer/${name}.html`).replace(/G(?:SE|SM)\d+(?=")/g, 'GSM961');
    ncbi.viewer({ acc: 'GSM961' }, page);
    serveFile(ncbi, 'GSM961_a.txt.gz', tsv(['Gene', 'count'], ['TP53', 7]));
    const { data } = await readFile({ files: ['GSM961_a.txt.gz'] });
    expect(data.rows).toEqual([['TP53', '7']]);
    expect(data.gaps).toEqual([{ part: 'record of GSM961', reason }]);
    expect(data.dataProcessing).toEqual([]);
  });

  it('are a gap too when one of two studies runs out of time', async () => {
    serveStudies(
      ncbi,
      { gse: 'GSE900', samples: [{ gsm: 'GSM901', processing: ['Counts.'] }] },
      { gse: 'GSE950', samples: [{ gsm: 'GSM951', processing: ['Normalized.'] }] },
    );
    ncbi.file(matrixFolder('GSE950'), stalled);
    ncbi.viewer({ acc: 'GSE950', targ: 'gsm' }, stalled);
    for (const gsm of ['GSM901', 'GSM951']) {
      serveFile(ncbi, `${gsm}_a.txt.gz`, tsv(['Gene', 'count'], ['TP53', 7]));
    }
    const answer = callTool(readFileTool, { files: ['GSM901_a.txt.gz', 'GSM951_a.txt.gz'] });
    await clock.advance(46_000);
    const { data } = await clock.settle(answer);
    expect(data.rows).toHaveLength(2);
    expect(data.dataProcessing).toEqual([{ lines: ['Counts.'], sampleCount: 1 }]);
    expect(data.gaps).toEqual([
      { part: 'record of GSM951', reason: 'It was not read in the time this call had.' },
    ]);
  });
});

describe('a sample in two studies', () => {
  it('is looked up once for its organism and its notes', async () => {
    const shared = { gsm: 'GSM901', title: 'S1', processing: ['Counts.'] };
    serveStudies(
      ncbi,
      { gse: 'GSE900', samples: [shared] },
      { gse: 'GSE950', samples: [shared, { gsm: 'GSM951', title: 'S2' }] },
    );
    ncbi.eutils(
      'esummary',
      {},
      summaries([summary('GSE900'), summary('GSE950'), summary('GSM901', { gse: '900;950' })]),
    );
    serveFile(ncbi, 'GSM901_a.txt.gz', tsv(['Gene', 'count'], ['TP53', 7]));
    const { data } = await readFile({ files: ['GSM901_a.txt.gz'] });
    expect(data.dataProcessing).toEqual([{ lines: ['Counts.'], sampleCount: 1 }]);
    expect(data.gaps).toEqual([]);
  });
});
