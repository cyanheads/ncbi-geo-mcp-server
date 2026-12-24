/**
 * @fileoverview Tests for the files a name or a size says are not a readable table.
 * @module tests/services/files/file-format.test
 */

import { describe, expect, it } from 'vitest';
import { tableProblem, unreadableKind } from '@/services/files/file-format.js';

const MB = 1024 * 1024;

describe('a name that says the file is no table', () => {
  it.each([
    ['GSE1_adata.h5ad', 'container'],
    ['GSE1_filtered_feature_bc_matrix.h5', 'container'],
    ['GSE1_seurat.rds.gz', 'container'],
    ['GSM1_matrix.mtx.gz', 'container'],
    ['GSE1_counts.RData', 'container'],
    ['GSM1_signal.bigWig', 'track'],
    ['GSM1_signal.bw', 'track'],
    ['GSM1_peaks.bedGraph.gz', 'track'],
    ['GSM1_reads.bam', 'track'],
    ['GSM1_chip.CEL.gz', 'raw_array'],
    ['GSM1_Grn.idat.gz', 'raw_array'],
    ['GSE1_RAW.tar', 'archive'],
    ['GSE1_tables.zip', 'archive'],
    ['GSE1_tables.tar.gz', 'archive'],
    ['GSE1_methods.pdf', 'document'],
    ['GSE1_methods.docx', 'document'],
    ['GSM1_slide.tiff.gz', 'other'],
    ['GSE1_transcripts.fa.gz', 'other'],
    ['GSM1_scalefactors_json.json.gz', 'other'],
  ])('%s is a %s', (name, kind) => {
    expect(unreadableKind(name)).toBe(kind);
  });
});

describe('a name that can be a table', () => {
  it.each([
    'GSE1_counts.txt.gz',
    'GSE1_counts.csv',
    'GSE1_counts.tsv.gz',
    'GSE1_table.xlsx',
    'GSE1_table.xls.gz',
    'GSM1_peaks.bed.gz',
    'GSM1_peaks.narrowPeak.gz',
    'GSM1_quant.sf.gz',
    'GSM1_genes.results.gz',
    'GSM1_htseq.counts',
    'GSM1_cufflinks.fpkm_tracking.gz',
    'GSE1_annotation.gtf.gz',
    'GSE1_counts',
    'GSE1_counts.gz',
    'GSE1_v2.0',
  ])('%s', (name) => {
    expect(unreadableKind(name)).toBeUndefined();
  });
});

describe('a size over the limit of what the file is', () => {
  it.each([
    ['GSE1_counts.txt.gz', 'TXT', 100 * MB, undefined],
    ['GSE1_counts.txt.gz', 'TXT', 100 * MB + 1, 'too_large'],
    ['GSE1_table.xlsx', 'XLSX', 30 * MB, undefined],
    ['GSE1_table.xlsx', 'XLSX', 30 * MB + 1, 'too_large'],
    ['GSE1_table.xlsm', 'XLSM', 30 * MB + 1, 'too_large'],
    // Many files named so are text, which has the higher limit.
    ['GSE1_table.xls', 'XLS', 30 * MB + 1, undefined],
    ['GSE1_table.xls', 'XLS', 100 * MB + 1, 'too_large'],
  ])('%s (%s) of %i bytes: %s', (name, type, sizeBytes, problem) => {
    expect(tableProblem({ name, type, sizeBytes })).toBe(problem);
  });

  it('is not claimed when no listing gave a size', () => {
    expect(tableProblem({ name: 'GSE1_counts.txt.gz', type: 'TXT' })).toBeUndefined();
  });

  it('says what a file is before how large it is', () => {
    expect(tableProblem({ name: 'GSE1_RAW.tar', type: 'TAR', sizeBytes: 900 * MB })).toBe(
      'archive',
    );
  });
});
