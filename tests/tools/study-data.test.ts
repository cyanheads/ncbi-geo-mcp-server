/**
 * @fileoverview Tests for what a study is said to have to read: its standard matrices and the samples they leave out, which files are tables, the wording that points to single cells, and its sequencing libraries.
 * @module tests/tools/study-data.test
 */

import { describe, expect, it } from 'vitest';
import {
  countedSamples,
  isReadableTable,
  libraryGroups,
  singleCellEvidence,
  standardMatrices,
  valueTables,
} from '@/mcp-server/tools/study-data.js';
import type {
  MatrixHeader,
  MatrixRef,
  RemoteFile,
  Sample,
  SampleSheet,
  StudyRecord,
} from '@/services/ncbi/types.js';

const MB = 1024 * 1024;

const studyWith = (fields: Partial<StudyRecord> = {}): StudyRecord => ({
  accession: 'GSE900',
  citations: [],
  contributors: [],
  organisms: [],
  platforms: [],
  pmids: [],
  sampleIds: [],
  studyTypes: [],
  subSeriesOf: [],
  superSeriesOf: [],
  reanalysisOf: [],
  reanalyzedBy: [],
  otherRelations: [],
  taxIds: [],
  title: 'A study',
  ...fields,
});

const sampleWith = (gsm: string, fields: Partial<Sample> = {}): Sample => ({
  gsm,
  attributes: {},
  channels: [],
  description: [],
  files: [],
  identifiers: { relations: [] },
  platform: 'GPL1',
  processing: [],
  protocols: [],
  studies: ['GSE900'],
  title: gsm,
  ...fields,
});

const sheetOf = (...samples: Sample[]): SampleSheet => ({
  attributes: [],
  gaps: [],
  organisms: [],
  platforms: [],
  samples,
  sources: [],
  studies: ['GSE900'],
  twoChannel: false,
});

const file = (name: string, type: string, fields: Partial<RemoteFile> = {}): RemoteFile => ({
  name,
  type,
  level: 'study',
  origin: 'submitter',
  ...fields,
});

const counts = (valueType: MatrixRef['valueType'], sampleIds: string[]): MatrixRef => ({
  source: 'ncbi_counts',
  study: 'GSE900',
  organisms: ['Homo sapiens'],
  valueType,
  sampleIds,
  compressedBytes: 1_200,
  url: `https://example.org/${valueType}`,
});

describe('standardMatrices', () => {
  const header = (platform: string, sampleIds: string[], rowCount = 100): MatrixHeader => ({
    platform,
    sampleIds,
    rowCount,
    sampleOrganisms: [],
    study: 'GSE900',
    studyTaxIds: [],
    superSeriesOf: [],
    url: `https://example.org/${platform}/${sampleIds[0]}`,
  });

  it("lists NCBI's counts first, each held against every sample of the study", () => {
    const study = studyWith({ sampleIds: ['GSM1', 'GSM2', 'GSM3'] });
    const files = [counts('raw_count', ['GSM1', 'GSM3']), counts('tpm', ['GSM1', 'GSM2', 'GSM3'])];
    const matrices = standardMatrices(study, files, [header('GPL1', ['GSM1'], 0)], undefined);
    expect(matrices.map(({ source }) => source)).toEqual([
      'ncbi_counts',
      'ncbi_counts',
      'series_matrix',
    ]);
    expect(matrices[0]).toEqual({
      source: 'ncbi_counts',
      valueTypes: ['raw_count'],
      hasValues: true,
      readable: true,
      sampleCount: 2,
      samplesMissingTotal: 1,
      sizeBytes: 1_200,
      url: 'https://example.org/raw_count',
    });
    expect(matrices[1]?.samplesMissingTotal).toBe(0);
  });

  it('holds a Series Matrix against the samples of its platform, which can fill several files', () => {
    const sheet = sheetOf(
      sampleWith('GSM1'),
      sampleWith('GSM2'),
      sampleWith('GSM3'),
      sampleWith('GSM4', { platform: 'GPL2' }),
    );
    const files = [header('GPL1', ['GSM1']), header('GPL1', ['GSM2']), header('GPL2', ['GSM4'])];
    const matrices = standardMatrices(studyWith(), [], files, sheet);
    // GSM3 is in neither file of its platform. GSM2 is in the other one, so the first does not lack it.
    expect(matrices.map(({ samplesMissing }) => samplesMissing)).toEqual([['GSM3'], ['GSM3'], []]);
    expect(matrices.map(({ samplesMissingTotal }) => samplesMissingTotal)).toEqual([1, 1, 0]);
    expect(matrices.map(({ sampleCount }) => sampleCount)).toEqual([1, 1, 1]);
  });

  it('does not call anything missing when the samples are not known', () => {
    const [matrix] = standardMatrices(studyWith(), [], [header('GPL1', ['GSM1'])], undefined);
    expect(matrix).not.toHaveProperty('samplesMissing');
    expect(matrix).not.toHaveProperty('samplesMissingTotal');
    expect(matrix).not.toHaveProperty('sizeBytes');
  });

  it('does not call a Series Matrix complete while a sample of the study could not be read', () => {
    // Whether GSM3 is on GPL1 is not known.
    const study = studyWith({ sampleIds: ['GSM1', 'GSM2', 'GSM3'] });
    const sheet = sheetOf(sampleWith('GSM1'), sampleWith('GSM2'));
    const [counted, matrix] = standardMatrices(
      study,
      [counts('tpm', ['GSM1', 'GSM2'])],
      [header('GPL1', ['GSM1', 'GSM2'])],
      sheet,
    );
    expect(matrix).not.toHaveProperty('samplesMissing');
    expect(matrix).not.toHaveProperty('samplesMissingTotal');
    // The counts are held against the study's own list, which names it.
    expect(counted?.samplesMissingTotal).toBe(1);
  });

  it('does not call a sample missing that a file nobody could read may hold', () => {
    const sheet = sheetOf(
      sampleWith('GSM1'),
      sampleWith('GSM2'),
      sampleWith('GSM3', { platform: 'GPL2' }),
    );
    const files = [header('GPL1', ['GSM1']), header('GPL2', ['GSM3'])];
    const matrices = standardMatrices(studyWith(), [], files, sheet, { hasUnreadHeader: true });
    expect(matrices[0]).not.toHaveProperty('samplesMissing');
    expect(matrices[0]).not.toHaveProperty('samplesMissingTotal');
    // Nothing of GPL2 is missing, whatever the other file holds.
    expect(matrices[1]).toMatchObject({ samplesMissing: [], samplesMissingTotal: 0 });
  });

  it('keeps a matrix with an empty table, and says that it has no values', () => {
    const [matrix] = standardMatrices(studyWith(), [], [header('GPL1', ['GSM1'], 0)], undefined);
    expect(matrix).toMatchObject({
      hasValues: false,
      readable: false,
      valueTypes: [],
      sampleCount: 1,
    });
  });

  it('says that one over the read limit holds values and cannot be read', () => {
    const large = { ...header('GPL1', ['GSM1']), compressedBytes: 301 * 2 ** 20 };
    const [matrix] = standardMatrices(studyWith(), [], [large], undefined);
    expect(matrix).toMatchObject({ hasValues: true, readable: false, valueTypes: ['submitter'] });
    const largest = { ...large, compressedBytes: 300 * 2 ** 20 };
    expect(standardMatrices(studyWith(), [], [largest], undefined)[0]?.readable).toBe(true);
  });

  it('is empty for a study without any', () => {
    expect(standardMatrices(studyWith(), [], [], undefined)).toEqual([]);
  });
});

describe('countedSamples', () => {
  const study = studyWith({ sampleIds: ['GSM4', 'GSM1', 'GSM2', 'GSM3', 'GSM5'] });
  const all = (sampleIds: string[]) =>
    (['tpm', 'fpkm', 'raw_count'] as const).map((valueType) => counts(valueType, sampleIds));

  it('names the shorter side once, whole and in the order of the study', () => {
    expect(countedSamples(study, all(['GSM1', 'GSM4']))).toEqual({
      samplesWithCounts: ['GSM4', 'GSM1'],
    });
    expect(countedSamples(study, all(['GSM3', 'GSM2', 'GSM1']))).toEqual({
      samplesWithoutCounts: ['GSM4', 'GSM5'],
    });
  });

  it('names the ones left out when both sides are as long', () => {
    const four = studyWith({ sampleIds: ['GSM1', 'GSM2', 'GSM3', 'GSM4'] });
    expect(countedSamples(four, all(['GSM1', 'GSM2']))).toEqual({
      samplesWithoutCounts: ['GSM3', 'GSM4'],
    });
  });

  it('names neither when no sample is left out, or no count file is there', () => {
    expect(countedSamples(study, all(['GSM1', 'GSM2', 'GSM3', 'GSM4', 'GSM5']))).toEqual({});
    expect(countedSamples(study, [])).toEqual({});
  });

  it('names neither when the files leave out different samples', () => {
    const files = [counts('tpm', ['GSM1']), counts('raw_count', ['GSM2'])];
    expect(countedSamples(study, files)).toEqual({});
    const whole = [counts('tpm', study.sampleIds), counts('raw_count', ['GSM2'])];
    expect(countedSamples(study, whole)).toEqual({});
  });

  it('leaves out a sample of the file that the study no longer lists', () => {
    expect(countedSamples(study, all(['GSM1', 'GSM99']))).toEqual({ samplesWithCounts: ['GSM1'] });
  });
});

describe('isReadableTable', () => {
  it.each([
    ['counts.csv.gz', 'CSV', {}, true],
    ['counts.xlsx', 'XLSX', {}, true],
    ['counts.csv.gz', 'CSV', { sizeBytes: 100 * MB }, true],
    ['counts.csv.gz', 'CSV', { sizeBytes: 100 * MB + 1 }, false],
    ['counts.xlsx', 'XLSX', { sizeBytes: 30 * MB + 1 }, false],
    ['object.rds', 'RDS', {}, false],
    ['matrix.h5', 'H5', {}, false],
    ['RAW.tar', 'TAR', {}, false],
    // The table is NCBI's own, which has a place among the standard matrices.
    ['norm_counts.tsv.gz', 'TSV', { origin: 'ncbi' }, false],
  ] as const)('of %s (%s, %j) is %s', (name, type, fields, expected) => {
    expect(isReadableTable(file(name, type, fields))).toBe(expected);
  });
});

describe('tables of values', () => {
  it('keeps readmes readable but leaves them out of suggestions', () => {
    const documents = [
      'GSE1_README.txt',
      'GSE1_read_me.tsv.gz',
      'GSE1_Comp_ReadMe_notes.xlsx',
      'read-me.txt',
    ];
    const data = ['GSE1_reads.txt', 'GSE1_read_counts.txt', 'GSE1_spreadmeasurements.txt'];
    const files = [...documents, ...data].map((name) =>
      file(name, name.endsWith('xlsx') ? 'XLSX' : 'TXT'),
    );
    expect(files.every(isReadableTable)).toBe(true);
    expect(valueTables(files, files).map(({ name }) => name)).toEqual(data);
  });
});

describe('singleCellEvidence', () => {
  const inSummary = (summary: string) =>
    singleCellEvidence(studyWith({ summary }), undefined, []).join('; ');

  it.each([
    ['We did scRNA-seq of islets.', 'scRNA-seq'],
    ['scRNAseq and snRNASeq', 'scRNAseq, snRNASeq'],
    ['Nuclei went through sn-RNA sequencing.', 'sn-RNA sequencing'],
    ['snATAC-seq peaks', 'snATAC-seq'],
    ['Single-cell RNA sequencing of livers', 'Single-cell RNA sequencing'],
    ['by single nucleus RNA-seq', 'single nucleus RNA-seq'],
    ['single-nuclei multiome sequencing', 'single-nuclei multiome sequencing'],
    ['Single-cell multi-omic analysis of livers', 'Single-cell multi-omic'],
    ['single-cell multiomics of livers', 'single-cell multiomics'],
    ['a single-cell transcriptomics atlas', 'single-cell transcriptomics'],
    ['libraries from 10X Genomics', '10X Genomics'],
    ['aligned with Cell Ranger 7.0 and cellranger-atac', 'Cell Ranger, cellranger'],
  ])('quotes %j', (text, quoted) => {
    expect(inSummary(text)).toBe(`summary: ${quoted}`);
  });

  it.each([
    'Tissue was dissociated into a single cell suspension.',
    'Clones were grown from single cells.',
    'a single-cell clone of the knockout',
    'We measured snRNA and snoRNA.',
    'a single nucleotide polymorphism',
    'the 10x dilution of genomics-grade water',
  ])('finds nothing in %j', (text) => {
    expect(inSummary(text)).toBe('');
  });

  it('says where each phrase stands, once whatever its case', () => {
    const study = studyWith({
      title: 'scRNA-seq of islets',
      summary: 'ScRNA-Seq was compared with bulk RNA-seq. scRNA-seq won.',
      overallDesign: 'Cell Ranger, then cell ranger again',
    });
    expect(singleCellEvidence(study, undefined, [])).toEqual([
      'title: scRNA-seq',
      'summary: ScRNA-Seq',
      'overall design: Cell Ranger',
    ]);
  });

  it('counts the samples that point to it by their library or their processing', () => {
    const single = { source: 'transcriptomic single cell' };
    const sheet = sheetOf(
      sampleWith('GSM1', { library: single, processing: ['cellranger count', 'then Seurat'] }),
      sampleWith('GSM2', { library: single, processing: ['CellRanger mkfastq'] }),
      sampleWith('GSM3', { library: { source: 'transcriptomic' }, processing: ['STAR'] }),
      sampleWith('GSM4', { library: { source: 'genomic single cell' } }),
    );
    expect(singleCellEvidence(studyWith(), sheet, [])).toEqual([
      'library source: transcriptomic single cell (2 samples)',
      'library source: genomic single cell (1 sample)',
      'data processing: cellranger (2 samples)',
    ]);
  });

  it('names the formats made for cells, and not those that hold anything', () => {
    const files = [
      file('a.mtx.gz', 'MTX'),
      file('b.mtx.gz', 'MTX'),
      file('c.h5ad', 'H5AD'),
      file('d.rds', 'RDS'),
      file('e.hdf5', 'HDF5'),
      file('f.csv', 'CSV'),
    ];
    expect(singleCellEvidence(studyWith(), undefined, files)).toEqual(['files: MTX, H5AD']);
    expect(singleCellEvidence(studyWith(), sheetOf(), files.slice(3))).toEqual([]);
  });
});

describe('libraryGroups', () => {
  it('counts samples by strategy and source, the most common first', () => {
    const rna = { strategy: 'RNA-Seq', source: 'transcriptomic' };
    const sheet = sheetOf(
      sampleWith('GSM1', { library: { strategy: 'ATAC-seq', source: 'genomic' } }),
      sampleWith('GSM2', { library: { ...rna, instrument: 'Illumina NovaSeq 6000' } }),
      sampleWith('GSM3', { library: { ...rna, instrument: 'NextSeq 2000' } }),
      sampleWith('GSM4', { library: { strategy: 'RNA-Seq' } }),
    );
    expect(libraryGroups(sheet)).toEqual([
      { strategy: 'RNA-Seq', source: 'transcriptomic', samples: 2 },
      { strategy: 'ATAC-seq', source: 'genomic', samples: 1 },
      { strategy: 'RNA-Seq', samples: 1 },
    ]);
  });

  it('leaves out samples without a library, such as arrays', () => {
    const sheet = sheetOf(
      sampleWith('GSM1'),
      sampleWith('GSM2', { library: { instrument: 'Illumina HiSeq 2500' } }),
    );
    expect(libraryGroups(sheet)).toEqual([]);
  });
});
