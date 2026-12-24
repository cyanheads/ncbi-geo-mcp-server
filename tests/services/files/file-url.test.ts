/**
 * @fileoverview Tests for the files a caller can name, by file name or by URL.
 * @module tests/services/files/file-url.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { isExpressionMatrix, submitterFile } from '@/services/files/file-url.js';

const GEO = 'https://ftp.ncbi.nlm.nih.gov/geo/';

describe('a file name', () => {
  it('gives the study folder its GSE stands for', () => {
    expect(submitterFile('GSE164073_Eye_count_matrix.csv.gz')).toEqual({
      name: 'GSE164073_Eye_count_matrix.csv.gz',
      type: 'CSV',
      level: 'study',
      origin: 'submitter',
      url: `${GEO}series/GSE164nnn/GSE164073/suppl/GSE164073_Eye_count_matrix.csv.gz`,
    });
  });

  it('gives the sample folder its GSM stands for, and the sample', () => {
    expect(submitterFile('GSM4996084_MW1.txt.gz')).toEqual({
      name: 'GSM4996084_MW1.txt.gz',
      type: 'TXT',
      level: 'sample',
      origin: 'submitter',
      gsm: 'GSM4996084',
      url: `${GEO}samples/GSM4996nnn/GSM4996084/suppl/GSM4996084_MW1.txt.gz`,
    });
  });

  it('is trimmed, and its accession is written in capitals as GEO does; the rest keeps its case', () => {
    expect(submitterFile('  gse12_Counts.TXT \n')).toMatchObject({
      name: 'GSE12_Counts.TXT',
      url: `${GEO}series/GSEnnn/GSE12/suppl/GSE12_Counts.TXT`,
    });
  });

  it.each([
    ['GSE1_a b#1?.txt', 'GSE1_a%20b%231%3F.txt'],
    ['GSE1_50%_done.txt', 'GSE1_50%25_done.txt'],
    ['GSE1_a+b.csv', 'GSE1_a%2Bb.csv'],
    ['GSE1-GPL570.é.txt', 'GSE1-GPL570.%C3%A9.txt'],
  ])('%s is one encoded segment of the URL', (name, encoded) => {
    expect(submitterFile(name)).toMatchObject({
      name,
      url: `${GEO}series/GSEnnn/GSE1/suppl/${encoded}`,
    });
  });
});

describe('a URL', () => {
  it.each([
    `${GEO}series/GSE164nnn/GSE164073/suppl/GSE164073_counts.csv.gz`,
    'ftp://ftp.ncbi.nlm.nih.gov/geo/series/GSE164nnn/GSE164073/suppl/GSE164073_counts.csv.gz',
    'HTTPS://FTP.NCBI.NLM.NIH.GOV/geo/series/GSE164nnn/GSE164073/suppl/GSE164073_counts.csv.gz',
    ` ${GEO}series/GSE164nnn/GSE164073/suppl/GSE164073_counts.csv.gz\n`,
  ])('%s is read over https', (url) => {
    expect(submitterFile(url)).toEqual({
      name: 'GSE164073_counts.csv.gz',
      type: 'CSV',
      level: 'study',
      origin: 'submitter',
      url: `${GEO}series/GSE164nnn/GSE164073/suppl/GSE164073_counts.csv.gz`,
    });
  });

  it('gives the sample of a sample folder', () => {
    expect(submitterFile(`${GEO}samples/GSM1nnn/GSM1234/suppl/GSM1234_a.bed.gz`)).toMatchObject({
      level: 'sample',
      gsm: 'GSM1234',
    });
  });

  it('takes the accession from the folder when the name starts with none', () => {
    expect(submitterFile(`${GEO}series/GSEnnn/GSE900/suppl/two%20words%20%5B1%5D.txt`)).toEqual({
      name: 'two words [1].txt',
      type: 'TXT',
      level: 'study',
      origin: 'submitter',
      url: `${GEO}series/GSEnnn/GSE900/suppl/two%20words%20%5B1%5D.txt`,
    });
  });

  it('keeps its own characters: an encoded percent sign stays one', () => {
    expect(submitterFile(`${GEO}series/GSEnnn/GSE1/suppl/GSE1_50%25.txt`)).toMatchObject({
      name: 'GSE1_50%.txt',
      url: `${GEO}series/GSEnnn/GSE1/suppl/GSE1_50%25.txt`,
    });
  });
});

describe('the download link of a GEO page', () => {
  const DOWNLOAD = 'https://www.ncbi.nlm.nih.gov/geo/download/';
  it.each([
    `${DOWNLOAD}?acc=GSE164073&format=file&file=GSE164073_Eye_counts.csv.gz`,
    `${DOWNLOAD}?acc=GSE164073&format=file&file=GSE164073%5FEye%5Fcounts%2Ecsv%2Egz`,
    ` ${DOWNLOAD}?file=GSE164073_Eye_counts.csv.gz&acc=gse164073 `,
  ])('%s is the file it names', (url) => {
    expect(submitterFile(url)).toEqual(submitterFile('GSE164073_Eye_counts.csv.gz'));
  });

  it('gives a count file of NCBI, for another tool', () => {
    const name = 'GSE164073_raw_counts_GRCh38.p13_NCBI.tsv.gz';
    const url = `${DOWNLOAD}?type=rnaseq_counts&acc=GSE164073&format=file&file=${name}`;
    expect(submitterFile(url)).toEqual(submitterFile(name));
  });

  it.each([
    `${DOWNLOAD}?acc=GSE164073&format=file`,
    `${DOWNLOAD}?file=GSE164073_a.csv`,
    `${DOWNLOAD}?acc=GPL570&file=GPL570_a.csv`,
    `${DOWNLOAD}?acc=GSE164073&file=..%2FGSE164073_a.csv`,
    `${DOWNLOAD}?acc=GSE164073&file=..`,
    `${DOWNLOAD}?acc=GSE164073&acc=GSE1&file=GSE164073_a.csv`,
    `${DOWNLOAD}more/?acc=GSE164073&file=GSE164073_a.csv`,
    'https://www.ncbi.nlm.nih.gov.example.org/geo/download/?acc=GSE164073&file=GSE164073_a.csv',
    'https://user@www.ncbi.nlm.nih.gov/geo/download/?acc=GSE164073&file=GSE164073_a.csv',
  ])('is refused as %s', (url) => {
    expect(() => submitterFile(url)).toThrow(
      expect.objectContaining({ data: { reason: 'invalid_file' } }),
    );
  });
});

describe('a file another tool reads', () => {
  it.each([
    [
      'GSE1297_series_matrix.txt.gz',
      `${GEO}series/GSE1nnn/GSE1297/matrix/GSE1297_series_matrix.txt.gz`,
    ],
    [
      'GSE3165-GPL887_series_matrix.txt.gz',
      `${GEO}series/GSE3nnn/GSE3165/matrix/GSE3165-GPL887_series_matrix.txt.gz`,
    ],
    [
      'GSE9-GPL2_series_matrix-1.txt.gz',
      `${GEO}series/GSEnnn/GSE9/matrix/GSE9-GPL2_series_matrix-1.txt.gz`,
    ],
    [
      'GSE164073_raw_counts_GRCh38.p13_NCBI.tsv.gz',
      `${GEO}rnaseq_counts/GSE164nnn/GSE164073_raw_counts_GRCh38.p13_NCBI.tsv.gz`,
    ],
    [
      'GSE164073_norm_counts_TPM_GRCh38.p13_NCBI.tsv.gz',
      `${GEO}rnaseq_counts/GSE164nnn/GSE164073_norm_counts_TPM_GRCh38.p13_NCBI.tsv.gz`,
    ],
  ])('%s is told as NCBI’s, by name and by URL', (name, url) => {
    const file = { name, level: 'study', origin: 'ncbi', url };
    expect(submitterFile(name)).toMatchObject(file);
    expect(submitterFile(url)).toMatchObject(file);
    expect(isExpressionMatrix(name)).toBe(true);
  });

  it.each(['GSE1_raw_counts.tsv.gz', 'GSE1_series_matrix.xlsx', 'GSE1_norm_counts_TPM.tsv'])(
    'is not %s, which a submitter wrote',
    (name) => {
      expect(isExpressionMatrix(name)).toBe(false);
      expect(submitterFile(name).origin).toBe('submitter');
    },
  );
});

describe('anything else is refused as invalid_file', () => {
  const suppl = 'series/GSE164nnn/GSE164073/suppl/';
  it.each([
    '',
    'counts.csv',
    'GSE164073',
    'GPL570_table.txt',
    'GSEx_counts.csv',
    'GSE1_../../etc/passwd',
    'GSE1_a/b.txt',
    'GSE1_a\\b.txt',
    'GSE1_a\u0000b.txt',
    'GSE1_a\nGSE2_b.txt',
    // Another host, scheme, port, or user.
    'https://example.com/geo/series/GSE164nnn/GSE164073/suppl/GSE164073_a.csv',
    'https://ftp.ncbi.nlm.nih.gov.example.com/geo/series/GSE164nnn/GSE164073/suppl/GSE164073_a.csv',
    `http://ftp.ncbi.nlm.nih.gov/geo/${suppl}GSE164073_a.csv`,
    `file:///geo/${suppl}GSE164073_a.csv`,
    `https://ftp.ncbi.nlm.nih.gov:8443/geo/${suppl}GSE164073_a.csv`,
    `https://ftp.ncbi.nlm.nih.gov:443/geo/${suppl}GSE164073_a.csv`,
    `https://user@ftp.ncbi.nlm.nih.gov/geo/${suppl}GSE164073_a.csv`,
    // A way out of the folder, written plainly or encoded.
    `${GEO}${suppl}../matrix/GSE164073_a.csv`,
    `${GEO}${suppl}%2e%2e/GSE164073_a.csv`,
    `${GEO}${suppl}a%2FGSE164073_a.csv`,
    `${GEO}${suppl}a%5CGSE164073_a.csv`,
    `${GEO}${suppl}..`,
    // More than an address.
    `${GEO}${suppl}GSE164073_a.csv?x=1`,
    `${GEO}${suppl}GSE164073_a.csv?`,
    `${GEO}${suppl}GSE164073_a.csv#x`,
    `${GEO}${suppl}GSE164073_%zz.csv`,
    // A folder, or a folder that is not the accession's.
    `${GEO}${suppl}`,
    `${GEO}series/GSE164nnn/GSE164073/soft/GSE164073_family.soft.gz`,
    `${GEO}series/GSE999nnn/GSE164073/suppl/GSE164073_a.csv`,
    `${GEO}samples/GSE164nnn/GSE164073/suppl/GSE164073_a.csv`,
    `${GEO}series/GSE164nnn/GSE164073/matrix/GSE164073_a.csv`,
    `${GEO}platforms/GPLnnn/GPL570/suppl/GPL570_a.txt`,
    `${GEO}rnaseq_counts/GSE164nnn/GSE164073_other.tsv.gz`,
  ])('%j', (input) => {
    expect(() => submitterFile(input)).toThrow(
      expect.objectContaining({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'invalid_file' },
        message: `"${input}" is not the name or URL of a supplementary file of a study or sample.`,
      }),
    );
  });
});
