/**
 * @fileoverview Tests for telling the lists that label an MTX matrix from tables of values, by names as GEO has them.
 * @module tests/tools/mtx-labels.test
 */

import { describe, expect, it } from 'vitest';
import { mtxLabels } from '@/mcp-server/tools/mtx-labels.js';
import { fileType } from '@/services/ncbi/static-listing.js';
import type { RemoteFile } from '@/services/ncbi/types.js';

const file = (name: string): RemoteFile => ({
  name,
  type: fileType(name),
  level: 'study',
  origin: 'submitter',
});

/** Those of `names` that label a matrix, when these are all files of the study. */
const labelsAmong = (...names: string[]) => {
  const files = names.map(file);
  return files.filter(mtxLabels(files)).map(({ name }) => name);
};

describe('a list that labels an MTX matrix', () => {
  it.each([
    // The study's accession, the sample's, and a name of the submitter's before the word.
    ['GSE348358_GSM8124395_young_features.tsv.gz', 'GSE348358_GSM8124395_young_matrix.mtx.gz'],
    ['GSM1_S1_genes.tsv.gz', 'GSM1_S1_matrix.mtx.gz'],
    ['GSM1_S1.features.tsv.gz', 'GSM1_S1_matrix.mtx.gz'],
    ['GSM1-S1-genes.txt', 'GSM1-S1-matrix.mtx'],
    ['GSM1_S1genes.csv', 'GSM1_S1matrix.mtx.gz'],
    ['GSM1_s1_Genes.TSV.gz', 'GSM1_S1_Matrix.MTX.gz'],
    ['GSM1_S1_feature.tsv.gz', 'GSM1_S1_matrix.mtx.gz'],
    // The matrix has no word of its own.
    ['GSM9075556_Stamp_X_05_features.tsv.gz', 'GSM9075556_Stamp_X_05.mtx.gz'],
    ['GSM1_filtered_feature_bc_matrix_features.tsv.gz', 'GSM1_filtered_feature_bc_matrix.mtx.gz'],
    // One list for every sample, with nothing but the study before the word, or nothing at all.
    ['GSE270205_genes.tsv.gz', 'GSM8336799_young_WT_matrix.mtx.gz'],
    ['genes.tsv.gz', 'GSM1_S1_matrix.mtx.gz'],
    // The sample's name after the word.
    ['GSM8995498_features_WT.tsv.gz', 'GSM8995498_matrix_WT.mtx.gz'],
    ['GSM7421804_barcodes-H1.tsv.gz', 'GSM7421804_matrix-H1.mtx.gz'],
    ['GSM8191409_barcodes-WT_.tsv.gz', 'GSM8191409_matrix-WT.mtx.gz'],
    ['GSM8749921_Case1_featuresFU.tsv.gz', 'GSM8749921_Case1_matrixFU.mtx.gz'],
    ['GSM8253484_genes.tsv_egfp_1dpa.tsv.gz', 'GSM8253484_matrix.mtx_egfp_1dpa.mtx.gz'],
    ['GSE317310_20034_features_raw.tsv.gz', 'GSE317310_20034_matrix_raw.mtx.gz'],
    // The set split-pipe writes.
    ['GSE271203_E12.5_all_genes.csv.gz', 'GSE271203_E12.5_DGE.mtx.gz'],
    ['GSE303813_hESC_all_genes.csv.gz', 'GSE303813_hESC_count_matrix.mtx.gz'],
    // Barcodes label a matrix whatever it is called.
    ['GSM8002991_Slide_1_C_barcodes.tsv.gz', 'GSM8002991_slide1_C_matrix.mtx.gz'],
    ['GSM7598095_1_Buffer_GEX_barcode.tsv.gz', 'GSM7598096_other_matrix.mtx.gz'],
    ['GSE236057_FinalCells_Barcodes.tsv.gz', 'GSE236057_FinalCells_Counts.mtx.gz'],
  ])('is %s beside %s', (label, matrix) => {
    expect(labelsAmong(label, matrix)).toEqual([label]);
  });
});

describe('a table beside an MTX matrix', () => {
  it.each([
    [
      'GSE210792_Pentamer_positive_pentamer_negative_differential_genes.csv.gz',
      'GSE210792_Pentamer_positive_matrix.mtx.gz',
    ],
    ['GSM6069404_CTR.F0D_rep1.genes.results.txt.gz', 'GSM6069404_CTR.F0D_rep1.matrix.mtx.gz'],
    ['GSM1_gene_counts.txt.gz', 'GSM1_counts.mtx.gz'],
    ['GSM1_genes_counts.txt.gz', 'GSM1_counts.mtx.gz'],
    ['GSE280967_feature_reference.csv.gz', 'GSE280967_d21_matrix.mtx.gz'],
    ['GSE1_barcodes_metadata.csv.gz', 'GSE1_matrix.mtx.gz'],
    ['GSE1_DE_all_genes.csv.gz', 'GSE1_matrix.mtx.gz'],
    ['GSE1_all_genes.csv.gz', 'GSE1_matrix.mtx.gz'],
    ['GSM1_features.tsv.gz', 'matrix.mtx.gz'],
    ['GSM1_features.tsv.gz', 'GSM2_matrix.mtx.gz'],
    // One sample's name starts another's.
    ['GSM1_S1_genes.tsv.gz', 'GSM1_S10_matrix.mtx.gz'],
    ['GSE1_cell_metadata.csv.gz', 'GSE1_DGE.mtx.gz'],
    // Not a text file, so it is no list of Cell Ranger's.
    ['GSE1_genes.xlsx', 'GSE1_matrix.mtx.gz'],
  ])('is %s beside %s', (table, matrix) => {
    expect(labelsAmong(table, matrix)).toEqual([]);
  });

  it('is every list where the study has no MTX matrix', () => {
    expect(labelsAmong('GSE1_barcodes.tsv.gz', 'GSE1_genes.tsv.gz', 'GSE1_matrix.h5')).toEqual([]);
  });
});

it('finds the matrix of each sample among those of thousands', () => {
  const names = Array.from({ length: 3_000 }, (_, n) => `GSM${7_000_000 + n}_S${n}`);
  const lists = names.map((name) => `${name}_genes.tsv.gz`);
  const matrices = names.slice(1).map((name) => `${name}_matrix.mtx.gz`);
  expect(labelsAmong(...lists, ...matrices)).toEqual(lists.slice(1));
});
