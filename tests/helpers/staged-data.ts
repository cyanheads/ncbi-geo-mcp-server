/**
 * @fileoverview Small samples, sheets, and matrices of an invented study, GSE1 on GPL570, for tests of what is made of them.
 *
 * ```ts
 * const samples = [sampleOf('GSM1', { attributes: { treatment: 'drug' } }), sampleOf('GSM2')];
 * const sheet = sheetOf(samples, { attributes: [attributeOf('treatment')] });
 * ncbi.file(MATRIX_PATH, gz(matrixText(['GSM1', 'GSM2'], ['p1', 5.5, null])));
 * await services.staging.matrix(matrixRefOf(['GSM1', 'GSM2']), { samples }, new Map(), target, ctx);
 * ```
 * @module tests/helpers/staged-data
 */

import type { AttributeKey, MatrixRef, Sample, SampleSheet } from '@/services/ncbi/types.js';
import { lines } from './fixtures.js';

export function sampleOf(gsm: string, over: Partial<Sample> = {}): Sample {
  const { attributes = {}, ...rest } = over;
  return {
    gsm,
    title: `title of ${gsm}`,
    platform: 'GPL570',
    studies: ['GSE1'],
    channels: [{ channel: 1, source: 'lung', organism: 'Homo sapiens' }],
    // As the sheet service builds it: attribute names are submitters' text.
    attributes: Object.assign(Object.create(null), attributes),
    description: [],
    processing: [],
    protocols: [],
    identifiers: { relations: [] },
    files: [],
    ...rest,
  };
}

/** A characteristic of the first channel, in the column `ch1_{name}`. */
export function attributeOf(name: string, over: Partial<AttributeKey> = {}): AttributeKey {
  return {
    key: name,
    name,
    kind: 'characteristic',
    channel: 1,
    occurrence: 1,
    column: `ch1_${name}`,
    ...over,
  };
}

export function sheetOf(samples: Sample[], over: Partial<SampleSheet> = {}): SampleSheet {
  return {
    studies: ['GSE1'],
    platforms: ['GPL570'],
    organisms: ['Homo sapiens'],
    twoChannel: false,
    samples,
    attributes: [],
    sources: [{ study: 'GSE1', from: 'series_matrix', fileDate: '2024-01-02' }],
    gaps: [],
    ...over,
  };
}

/** Where the matrix of {@link matrixRefOf} is, for the router. */
export const MATRIX_PATH = 'series/GSEnnn/GSE1/matrix/GSE1_series_matrix.txt.gz';

export function matrixRefOf(sampleIds: string[], over: Partial<MatrixRef> = {}): MatrixRef {
  return {
    source: 'series_matrix',
    study: 'GSE1',
    platform: 'GPL570',
    organisms: ['Homo sapiens'],
    valueType: 'submitter',
    url: `https://ftp.ncbi.nlm.nih.gov/geo/${MATRIX_PATH}`,
    fileDate: '2024-01-02',
    sampleIds,
    ...over,
  };
}

type MatrixLine = readonly [featureId: string, ...values: (number | string | null)[]];

/** The table of a Series Matrix. A `null` is an empty cell. */
export function matrixText(sampleIds: readonly string[], ...rows: MatrixLine[]): string {
  return lines(
    '!series_matrix_table_begin',
    ['"ID_REF"', ...sampleIds.map((gsm) => `"${gsm}"`)].join('\t'),
    ...rows.map(([id, ...values]) => [`"${id}"`, ...values.map((value) => value ?? '')].join('\t')),
    '!series_matrix_table_end',
  );
}
