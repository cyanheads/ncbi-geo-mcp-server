/**
 * @fileoverview Tests for which matrix answers for which sample, what a missing one means, and where the values may be instead.
 * @module tests/tools/study-matrices.test
 */

import { describe, expect, it } from 'vitest';
import {
  assignSamples,
  chooseMatrices,
  distinctGaps,
  findAlternative,
  gapInMatrices,
  notInStudy,
  openStudy,
} from '@/mcp-server/tools/study-matrices.js';
import type { Gap, MatrixRef } from '@/services/ncbi/types.js';
import { outcome, testContext } from '../helpers/context.js';
import { serveArrays } from '../helpers/expression-data.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { gz } from '../helpers/fixtures.js';
import { countPath, serveStudy, summaries, summary, supplFolder } from '../helpers/geo-answers.js';
import { matrixFolder, softStudy } from '../helpers/geo-records.js';
import { status, useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';
import { matrixRefOf, sampleOf, sheetOf } from '../helpers/staged-data.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();

/** NCBI's counts of one kind for these samples. */
function countsOf(valueType: MatrixRef['valueType'], sampleIds: string[]): MatrixRef {
  const { platform: _, ...ref } = matrixRefOf(sampleIds, { source: 'ncbi_counts', valueType });
  return ref;
}

const kinds = (matrices: readonly MatrixRef[]) =>
  matrices.map(({ valueType, platform }) => platform ?? valueType);

describe('chooseMatrices', () => {
  const located = [
    countsOf('tpm', ['GSM1']),
    countsOf('fpkm', ['GSM1']),
    countsOf('raw_count', ['GSM1']),
    matrixRefOf(['GSM2'], { platform: 'GPL1' }),
    matrixRefOf(['GSM3'], { platform: 'GPL2' }),
  ];

  it('takes TPM and the Series Matrix of every platform when no kind is asked for', () => {
    expect(kinds(chooseMatrices(located, undefined))).toEqual(['tpm', 'GPL1', 'GPL2']);
  });

  it.each([
    ['fpkm', ['fpkm']],
    ['raw_count', ['raw_count']],
    ['submitter', ['GPL1', 'GPL2']],
  ] as const)('takes only %s when that is asked for', (values, expected) => {
    expect(kinds(chooseMatrices(located, values))).toEqual(expected);
  });

  it('does not fall back on another kind of count than TPM', () => {
    expect(chooseMatrices([countsOf('raw_count', ['GSM1'])], undefined)).toEqual([]);
  });
});

describe('assignSamples', () => {
  const on = (gsm: string, platform: string) => sampleOf(gsm, { platform });
  const assignedTo = (assigned: ReadonlyMap<MatrixRef, { gsm: string }[]>) =>
    [...assigned].map(([ref, samples]) => [
      ref.platform ?? ref.valueType,
      samples.map(({ gsm }) => gsm),
    ]);

  it('gives each matrix its own samples, in sheet order, and leaves out one without any', () => {
    const chosen = [
      matrixRefOf(['GSM1', 'GSM3'], { platform: 'GPL1' }),
      matrixRefOf(['GSM2'], { platform: 'GPL2' }),
      matrixRefOf(['GSM9'], { platform: 'GPL3' }),
    ];
    const selected = [on('GSM3', 'GPL1'), on('GSM2', 'GPL2'), on('GSM1', 'GPL1')];
    expect(assignedTo(assignSamples(chosen, chosen, selected))).toEqual([
      ['GPL1', ['GSM3', 'GSM1']],
      ['GPL2', ['GSM2']],
    ]);
  });

  it('gives a sample its file lacks to the matrix of its platform, to show as missing', () => {
    const chosen = [matrixRefOf(['GSM1'], { platform: 'GPL1' })];
    const selected = [on('GSM1', 'GPL1'), on('GSM2', 'GPL1')];
    expect(assignedTo(assignSamples(chosen, chosen, selected))).toEqual([
      ['GPL1', ['GSM1', 'GSM2']],
    ]);
  });

  it("gives a sequenced sample NCBI's counts left out to the counts, and an array sample to none", () => {
    const tpm = countsOf('tpm', ['GSM1']);
    const array = matrixRefOf(['GSM3'], { platform: 'GPL1' });
    const selected = [on('GSM1', 'GPL9'), on('GSM2', 'GPL9'), on('GSM3', 'GPL1')];
    expect(assignedTo(assignSamples([tpm, array], [tpm, array], selected))).toEqual([
      ['tpm', ['GSM1', 'GSM2']],
      ['GPL1', ['GSM3']],
    ]);
    // Only the counts are asked for: the array sample has values, just not of this kind.
    expect(assignedTo(assignSamples([tpm], [tpm, array], selected))).toEqual([
      ['tpm', ['GSM1', 'GSM2']],
    ]);
  });

  it('leaves out a sequenced sample when only the arrays are asked for', () => {
    const array = matrixRefOf(['GSM3'], { platform: 'GPL1' });
    const selected = [on('GSM1', 'GPL9'), on('GSM3', 'GPL1')];
    expect(assignedTo(assignSamples([array], [array], selected))).toEqual([['GPL1', ['GSM3']]]);
    expect(assignSamples([array], [array], [on('GSM1', 'GPL9')]).size).toBe(0);
  });

  it('gives a sample that two files hold to both', () => {
    const chosen = [
      matrixRefOf(['GSM1'], { platform: 'GPL1', url: 'https://example.org/1' }),
      matrixRefOf(['GSM1', 'GSM2'], { platform: 'GPL1', url: 'https://example.org/2' }),
    ];
    const selected = [on('GSM1', 'GPL1'), on('GSM2', 'GPL1')];
    expect(assignedTo(assignSamples(chosen, chosen, selected))).toEqual([
      ['GPL1', ['GSM1']],
      ['GPL1', ['GSM1', 'GSM2']],
    ]);
  });
});

describe('gapInMatrices', () => {
  const gap = (part: string): Gap => ({ part, reason: 'The host did not answer.' });
  const counts = gap('NCBI counts');
  const oneCountFile = gap('NCBI counts: GSE1_norm_counts_TPM_GRCh38.p13_NCBI.tsv.gz');
  const folder = gap('matrix files of GSE1');
  const oneFile = gap('GSE1-GPL2_series_matrix.txt.gz');
  const others = [gap('GEO2R link'), gap('platform organisms'), gap('curated groups of GSE1')];

  it.each([
    ['counts', undefined, [counts], counts],
    ['counts', 'fpkm', [oneCountFile], oneCountFile],
    ['a Series Matrix', undefined, [folder], folder],
    ['a Series Matrix', 'submitter', [oneFile], oneFile],
  ] as const)('is the one that hides %s, for values: %s', (_, values, gaps, expected) => {
    expect(gapInMatrices([...others, ...gaps], values)).toBe(expected);
  });

  it('is none when what failed could not have held the values asked for', () => {
    expect(gapInMatrices([...others, folder, oneFile], 'tpm')).toBeUndefined();
    expect(gapInMatrices([...others, counts, oneCountFile], 'submitter')).toBeUndefined();
    expect(gapInMatrices(others, undefined)).toBeUndefined();
  });
});

describe('distinctGaps', () => {
  it('names a failure that several parts met once, and two reasons for one part twice', () => {
    const [a, b] = [
      { part: 'genes', reason: 'Down.' },
      { part: 'genes', reason: 'Slow.' },
    ];
    expect(distinctGaps([a, b, { ...a }])).toEqual([a, b]);
  });
});

describe('notInStudy', () => {
  const sheet = sheetOf([sampleOf('GSM1')], { platforms: ['GPL570'] });

  it('is what a complete sheet lacks, without another request', async () => {
    const absent = notInStudy('GSE1', sheet, ['GSM1', 'GPL570', 'GSM2', 'GPL9'], testContext());
    expect(await absent).toEqual(['GSM2', 'GPL9']);
    expect(ncbi.requests()).toEqual([]);
  });

  it("asks the study's record about what a sheet with gaps lacks", async () => {
    ncbi.viewer(
      { acc: 'GSE1', targ: 'self' },
      softStudy('GSE1', ['GSM1', 'GSM2'], ['!Series_platform_id = GPL9']),
    );
    const withGap = { ...sheet, gaps: [{ part: 'samples of GSE1', reason: 'Not read.' }] };
    const asked = ['GSM1', 'GSM2', 'GSM3', 'GPL9', 'GPL8'];
    const absent = await clock.settle(notInStudy('GSE1', withGap, asked, testContext()));
    expect(absent).toEqual(['GSM3', 'GPL8']);
  });
});

describe('openStudy', () => {
  const samples = [{ gsm: 'GSM901' }];

  it("links GEO's own analysis page only when GEO offers it", async () => {
    serveArrays(ncbi, {
      gse: 'GSE900',
      samples,
      values: { GPL1: [['p1', 1]] },
      fields: { geo2r: 'yes' },
    });
    const { geo2rUrl, gaps } = await clock.settle(openStudy('GSE900', testContext()));
    expect(geo2rUrl).toBe('https://www.ncbi.nlm.nih.gov/geo/geo2r/?acc=GSE900');
    expect(gaps).toEqual([]);
    serveArrays(ncbi, { gse: 'GSE905', samples, values: { GPL1: [['p1', 1]] } });
    const other = await clock.settle(openStudy('GSE905', testContext()));
    expect(other).not.toHaveProperty('geo2rUrl');
  });
});

describe('findAlternative', () => {
  const samples = [{ gsm: 'GSM901' }];
  const ABOUT = 'This study has no matrix with values.';

  /** What the tool says of a study without values, and what could not be read on the way. */
  async function alternative() {
    const gaps: Gap[] = [];
    const found = await clock.settle(findAlternative('GSE900', ABOUT, gaps, testContext()));
    return { ...found, gaps };
  }

  function serve(recordLines: string[] = []): void {
    serveStudy(ncbi, { gse: 'GSE900', samples, withValues: false, recordLines });
    ncbi.eutils('esummary', {}, summaries([summary('GSE900')]));
  }

  it("names the submitter's readable tables, and leaves out what cannot be read", async () => {
    serve();
    ncbi.directory(supplFolder('GSE900'), [
      { name: 'GSE900_counts.csv.gz', size: '230' },
      { name: 'GSE900 fold change & p.xlsx', size: '1.5K' },
      { name: 'GSE900_RAW.tar', size: '30M' },
      { name: 'GSE900_signal.bw', size: '4K' },
      { name: 'GSE900_atlas.h5ad.gz', size: '2G' },
    ]);
    const { candidateFiles, guidance, gaps } = await alternative();
    const folder = 'https://ftp.ncbi.nlm.nih.gov/geo/series/GSEnnn/GSE900/suppl/';
    expect(candidateFiles).toEqual([
      { name: 'GSE900_counts.csv.gz', sizeBytes: 230, url: `${folder}GSE900_counts.csv.gz` },
      {
        name: 'GSE900 fold change & p.xlsx',
        sizeBytes: 1536,
        url: `${folder}GSE900%20fold%20change%20&%20p.xlsx`,
      },
    ]);
    expect(guidance).toBe(
      `${ABOUT} Read the submitter's tables in candidateFiles with ncbigeo_read_file.`,
    );
    expect(gaps).toEqual([]);
  });

  it('sends the caller to the parts of a SuperSeries, beside any table of its own', async () => {
    const parts = ['SuperSeries of: GSE901', 'SuperSeries of: GSE902'];
    serveStudy(ncbi, {
      gse: 'GSE900',
      samples,
      withValues: false,
      matrixLines: [],
      recordLines: parts.map((part) => `!Series_relation = ${part}`),
    });
    // Without a matrix file, only the study's record says what it is made of.
    ncbi.missing(matrixFolder('GSE900'));
    ncbi.directory(supplFolder('GSE900'), [{ name: 'GSE900_counts.csv.gz' }]);
    const { candidateFiles, guidance } = await alternative();
    expect(guidance).toBe(
      `${ABOUT} GSE900 is a SuperSeries: call again with one of its parts, GSE901, GSE902.`,
    );
    expect(candidateFiles).toHaveLength(1);
  });

  it('says how to list tables that are per sample', async () => {
    serve();
    ncbi.directory(supplFolder('GSE900'), [
      { name: 'GSE900_RAW.tar' },
      { name: 'filelist.txt', size: '300' },
    ]);
    const list = [
      '#Archive/File\tName\tTime\tSize\tType',
      'Archive\tGSE900_RAW.tar\t07/16/2024 10:00:00\t1000\tTAR',
      'File\tGSM901_counts.txt.gz\t07/16/2024 10:00:00\t900\tTXT',
    ];
    ncbi.file(`${supplFolder('GSE900')}filelist.txt`, `${list.join('\n')}\n`);
    const { guidance, ...rest } = await alternative();
    expect(guidance).toBe(
      `${ABOUT} Its tables are per sample: list them with ncbigeo_list_files, level: sample, and read them with ncbigeo_read_file.`,
    );
    expect(rest).toEqual({ gaps: [] });
  });

  it('does not take the barcode and gene lists beside MTX matrices for tables of values', async () => {
    serve();
    const list = [
      '#Archive/File\tName\tTime\tSize\tType',
      'Archive\tGSE900_RAW.tar\t07/16/2024 10:00:00\t1000\tTAR',
      'File\tGSM901_healthy1_cd45+_barcodes.tsv.gz\t07/16/2024 10:00:00\t900\tTSV',
      'File\tGSM901_healthy1_cd45+_genes.tsv.gz\t07/16/2024 10:00:00\t900\tTSV',
      'File\tGSM901_healthy1_cd45+_matrix.mtx.gz\t07/16/2024 10:00:00\t900\tMTX',
    ];
    ncbi.file(`${supplFolder('GSE900')}filelist.txt`, `${list.join('\n')}\n`);
    expect(await alternative()).toEqual({
      guidance: `${ABOUT} It has cell-by-gene matrices (MTX), which this server does not read: download them from the URLs that ncbigeo_list_files gives with level: sample.`,
      gaps: [],
    });
  });

  it('does not suggest the readme or say that it cannot be read', async () => {
    serve();
    ncbi.directory(supplFolder('GSE900'), [{ name: 'GSE900_README.txt', size: '128' }]);
    const result = await alternative();
    expect(result.candidateFiles).toBeUndefined();
    expect(result.guidance).toBe(ABOUT);
  });

  it('names a table of values beside an MTX matrix of the whole study, and not its lists', async () => {
    serve();
    ncbi.directory(supplFolder('GSE900'), [
      { name: 'GSE900_barcodes.tsv.gz', size: '900' },
      { name: 'GSE900_features.tsv.gz', size: '900' },
      { name: 'GSE900_matrix.mtx.gz', size: '900' },
      { name: 'GSE900_pseudobulk.csv.gz', size: '900' },
    ]);
    const { candidateFiles } = await alternative();
    expect(candidateFiles?.map(({ name }) => name)).toEqual(['GSE900_pseudobulk.csv.gz']);
  });

  // As in GSE210792.
  it('names a table of genes whose name starts no MTX matrix, and no list for the raw archive', async () => {
    serve();
    ncbi.directory(supplFolder('GSE900'), [
      { name: 'GSE900_differential_genes.csv.gz', size: '900' },
      { name: 'GSE900_features.tsv.gz', size: '900' },
      { name: 'GSE900_RAW.tar', size: '900' },
    ]);
    const list = [
      '#Archive/File\tName\tTime\tSize\tType',
      'Archive\tGSE900_RAW.tar\t07/16/2024 10:00:00\t1000\tTAR',
      'File\tGSM901_barcodes_WT.tsv.gz\t07/16/2024 10:00:00\t900\tTSV',
      'File\tGSM901_matrix_WT.mtx.gz\t07/16/2024 10:00:00\t900\tMTX',
    ];
    ncbi.file(`${supplFolder('GSE900')}filelist.txt`, `${list.join('\n')}\n`);
    const { candidateFiles } = await alternative();
    expect(candidateFiles?.map(({ name }) => name)).toEqual(['GSE900_differential_genes.csv.gz']);
  });

  it('keeps a file named genes for a table where the study has no MTX matrix', async () => {
    serve();
    ncbi.directory(supplFolder('GSE900'), [{ name: 'GSE900_genes.tsv.gz', size: '900' }]);
    const { candidateFiles } = await alternative();
    expect(candidateFiles?.map(({ name }) => name)).toEqual(['GSE900_genes.tsv.gz']);
  });

  it('does not say there is no table when the raw archive could not be listed', async () => {
    serve();
    ncbi.file(`${supplFolder('GSE900')}filelist.txt`, status(503));
    const { guidance, gaps } = await alternative();
    expect(guidance).toBe(`${ABOUT} Its files could not be listed: try ncbigeo_list_files.`);
    expect(gaps.map(({ part }) => part)).toEqual(['per-sample files']);
  });

  it('says so when the study has nothing to read', async () => {
    serve();
    const { guidance } = await alternative();
    expect(guidance).toBe(
      `${ABOUT} It has no table that ncbigeo_read_file can read either. ncbigeo_list_files lists every file it has.`,
    );
  });

  it('does not say there is no table when the files could not be listed', async () => {
    serve();
    ncbi.file(supplFolder('GSE900'), status(503));
    const { guidance, gaps } = await alternative();
    expect(guidance).toBe(`${ABOUT} Its files could not be listed: try ncbigeo_list_files.`);
    expect(gaps.map(({ part }) => part)).toContain('supplementary files');
  });

  it('names a gap when it cannot tell whether the study is a SuperSeries', async () => {
    serve();
    ncbi.missing(matrixFolder('GSE900'));
    ncbi.viewer({ acc: 'GSE900', targ: 'self' }, status(503));
    ncbi.missing(matrixFolder('GSE900').replace('matrix/', ''));
    const { gaps } = await alternative();
    expect(gaps.map(({ part }) => part)).toEqual(['study record']);
  });

  it('passes on a cancellation instead of an answer with gaps', async () => {
    serve();
    const caller = new AbortController();
    caller.abort(new Error('The user stopped it.'));
    const ctx = testContext({ signal: caller.signal });
    const failed = await clock.settle(outcome(findAlternative('GSE900', ABOUT, [], ctx)));
    expect(failed).toBeInstanceOf(Error);
  });
});

describe('a SuperSeries with matrix files', () => {
  it('is known by the header of its files, without its record', async () => {
    serveStudy(ncbi, {
      gse: 'GSE900',
      samples: [{ gsm: 'GSM901' }],
      withValues: false,
      matrixLines: [],
    });
    ncbi.eutils('esummary', {}, summaries([summary('GSE900')]));
    const path = `${matrixFolder('GSE900')}GSE900_series_matrix.txt.gz`;
    const header = [
      '!Series_title\t"Study GSE900"',
      '!Series_geo_accession\t"GSE900"',
      '!Series_sample_id\t"GSM901 "',
      '!Series_relation\t"SuperSeries of: GSE901"',
      '!Series_relation\t"SuperSeries of: GSE902"',
      '!Series_platform_taxid\t"9606"',
      '!Sample_title\t"a"',
      '!Sample_geo_accession\t"GSM901"',
      '!Sample_channel_count\t"1"',
      '!Sample_organism_ch1\t"Homo sapiens"',
      '!Sample_platform_id\t"GPL1"',
      '!Sample_data_row_count\t"0"',
      '!series_matrix_table_begin',
      '"ID_REF"\t"GSM901"',
      '!series_matrix_table_end',
    ];
    ncbi.file(path, gz(`${header.join('\n')}\n`));
    ncbi.missing(countPath('GSE900'));
    const { guidance } = await clock.settle(
      findAlternative('GSE900', 'No values.', [], testContext()),
    );
    expect(guidance).toContain('call again with one of its parts, GSE901, GSE902.');
    expect(ncbi.requests('viewer')).toEqual([]);
  });
});
