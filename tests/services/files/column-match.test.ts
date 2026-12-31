/**
 * @fileoverview Tests for which column of a submitter's table belongs to which sample, and which stay without one.
 * @module tests/services/files/column-match.test
 */

import { describe, expect, it } from 'vitest';
import { matchColumns, matchTable } from '@/services/files/column-match.js';
import type { Sample, SampleSheet } from '@/services/ncbi/types.js';
import { columnOf, geneColumn, tableOf } from '../../helpers/open-tables.js';
import { sampleOf, sheetOf } from '../../helpers/staged-data.js';

/** A study whose samples have these titles, from GSM11 on. */
const titled = (...titles: string[]): SampleSheet =>
  sheetOf(titles.map((title, index) => sampleOf(`GSM${11 + index}`, { title })));

const described = (...samples: [title: string, over: Partial<Sample>][]): SampleSheet =>
  sheetOf(samples.map(([title, over], index) => sampleOf(`GSM${11 + index}`, { title, ...over })));

/** Each matched column with its sample. */
const pairs = (headers: string[], sheet: SampleSheet) =>
  matchColumns(headers, sheet).matched.map(({ column, gsm }) => [column, gsm]);

const suppl = (gsm: string, name: string) =>
  `ftp://ftp.ncbi.nlm.nih.gov/geo/samples/GSMnnn/${gsm}/suppl/${name}`;

describe('each rule', () => {
  it('matches a GSM anywhere in the header', () => {
    const sheet = titled('a', 'b', 'c');
    const match = matchColumns(['GSM12', 'gsm11_counts', 'log2(GSM13)'], sheet);
    expect(match).toEqual({
      rule: 'GSM accession in the column name',
      matched: [
        { column: 'GSM12', gsm: 'GSM12', title: 'b' },
        { column: 'gsm11_counts', gsm: 'GSM11', title: 'a', measure: 'counts' },
        { column: 'log2(GSM13)', gsm: 'GSM13', title: 'c' },
      ],
      unmatchedColumns: [],
      unmatchedSamples: [],
    });
  });

  it('matches the sample title, whatever its case', () => {
    const match = matchColumns(['WT_1', 'ko_1'], titled('KO_1', 'wt_1'));
    expect(match).toMatchObject({
      rule: 'sample title',
      matched: [
        { column: 'WT_1', gsm: 'GSM12', title: 'wt_1' },
        { column: 'ko_1', gsm: 'GSM11', title: 'KO_1' },
      ],
    });
  });

  // GSE164073: the titles are Cornea_mock_1 and so on, and the descriptions hold the headers.
  it('matches a line of the description', () => {
    const sheet = described(
      ['Cornea_mock_1', { description: ['MW1_cornea_mock_1'] }],
      ['Cornea_mock_2', { description: ['processed data file:\nMW2_cornea_mock_2'] }],
    );
    const match = matchColumns(['MW1_cornea_mock_1', 'MW2_cornea_mock_2'], sheet);
    expect(match).toMatchObject({
      rule: 'line of the sample description',
      matched: [{ gsm: 'GSM11' }, { gsm: 'GSM12' }],
      unmatchedSamples: [],
    });
  });

  it('matches what follows the first colon of a description line', () => {
    const sheet = described(
      ['liver, fed', { description: ['Library name: Li1'] }],
      ['liver, fasted', { description: ['Library name: Li2: repeat'] }],
    );
    expect(pairs(['Li1', 'Li2: repeat'], sheet)).toEqual([
      ['Li1', 'GSM11'],
      ['Li2: repeat', 'GSM12'],
    ]);
    // The second colon starts nothing.
    expect(pairs(['repeat'], sheet)).toEqual([]);
  });

  // GSE260865: GSM8125815_Cmatrix_CA01.txt.gz.
  it('matches the stem of a sample’s own file', () => {
    const sheet = described(
      ['Cohort A, 1', { files: [suppl('GSM11', 'GSM11_Cmatrix_CA01.txt.gz')] }],
      ['Cohort A, 2', { files: [suppl('GSM12', 'GSM12_Cmatrix%20CA02.bed'), 'NONE'] }],
    );
    const match = matchColumns(['Cmatrix_CA01', 'Cmatrix CA02'], sheet);
    expect(match.rule).toBe('name of the sample file');
    expect(match.matched.map(({ gsm }) => gsm)).toEqual(['GSM11', 'GSM12']);
  });

  it('reads a file name with a percent sign that encodes nothing', () => {
    const sheet = described(['a', { files: [suppl('GSM11', 'GSM11_50%_dose.txt.gz')] }]);
    expect(pairs(['50%_dose'], sheet)).toEqual([['50%_dose', 'GSM11']]);
  });

  it.each([
    ['WT.rep.1', 'WT rep 1'],
    ['WT rep-1', 'WT_rep_1'],
    ['X5uM_rep1', '5uM rep1'],
    ['WT__1_', 'WT-1'],
  ])('reads separators alike and drops an added X: %s is %s', (header, title) => {
    const match = matchColumns([header], titled(title, 'other'));
    expect(match).toMatchObject({ matched: [{ column: header, gsm: 'GSM11' }] });
    expect(match.rule).toBe('sample title, with spaces, dots, dashes, and underscores read alike');
  });

  it('reads descriptions and file names loosely too', () => {
    const sheet = described(
      ['a', { description: ['Library name: Li 1'], files: [suppl('GSM11', 'GSM11_x-1.txt')] }],
      ['b', { description: ['Library name: Li 2'], files: [suppl('GSM12', 'GSM12_x-2.txt')] }],
    );
    expect(matchColumns(['Li.1', 'Li.2'], sheet)).toMatchObject({
      rule: 'line of the sample description, with spaces, dots, dashes, and underscores read alike',
      matched: [{ gsm: 'GSM11' }, { gsm: 'GSM12' }],
    });
    expect(matchColumns(['x.1', 'x.2'], sheet)).toMatchObject({
      rule: 'name of the sample file, with spaces, dots, dashes, and underscores read alike',
      matched: [{ gsm: 'GSM11' }, { gsm: 'GSM12' }],
    });
  });
});

describe('a measure at the end of a header', () => {
  // GSE361211 has MEG-1_Count and MEG-1_FPKM.
  it('gives one sample a column per measure', () => {
    const { matched, unmatchedColumns } = matchColumns(
      ['MEG-1_Count', 'MEG-1_FPKM', 'MEG-2_Count', 'MEG-2_FPKM'],
      titled('MEG-1', 'MEG-2'),
    );
    expect(matched).toEqual([
      { column: 'MEG-1_Count', gsm: 'GSM11', title: 'MEG-1', measure: 'count' },
      { column: 'MEG-1_FPKM', gsm: 'GSM11', title: 'MEG-1', measure: 'fpkm' },
      { column: 'MEG-2_Count', gsm: 'GSM12', title: 'MEG-2', measure: 'count' },
      { column: 'MEG-2_FPKM', gsm: 'GSM12', title: 'MEG-2', measure: 'fpkm' },
    ]);
    expect(unmatchedColumns).toEqual([]);
  });

  it.each(['S1.tpm', 'S1 (FPKM)', 'S1.sorted.bam', 'S1-RPKM', 'S1 counts', 'S1_cpm'])(
    'is split off %s',
    (header) => {
      const title = header.startsWith('S1.sorted') ? 'S1.sorted' : 'S1';
      expect(matchColumns([header], titled(title, 'S2')).matched).toMatchObject([
        { column: header, gsm: 'GSM11' },
      ]);
    },
  );

  it('is not split off a word that only ends like one', () => {
    expect(matchColumns(['S1recounts', 'S1_discount'], titled('S1', 'S2')).matched).toEqual([]);
  });

  // GSE35401 and GSE32453, from Illumina's BeadStudio.
  it('can be one of those of Illumina arrays', () => {
    const { matched, unmatchedColumns } = matchColumns(
      [
        '4158_H.AVG_Signal',
        '4158_H.Detection Pval',
        '4158_H.Avg_NBEADS',
        '4158_H.BEAD_STDERR',
        'PrEC-1_Signal',
      ],
      titled('4158_H', 'PrEC-1'),
    );
    expect(matched.map(({ gsm, measure }) => [gsm, measure])).toEqual([
      ['GSM11', 'avg_signal'],
      ['GSM11', 'detection pval'],
      ['GSM11', 'avg_nbeads'],
      ['GSM11', 'bead_stderr'],
      ['GSM12', 'signal'],
    ]);
    expect(unmatchedColumns).toEqual([]);
  });

  it('is kept where the title has it as well', () => {
    expect(matchColumns(['S1_tpm'], titled('S1_TPM', 'S2')).matched).toEqual([
      { column: 'S1_tpm', gsm: 'GSM11', title: 'S1_TPM', measure: 'tpm' },
    ]);
  });

  it('is no sample when it is the whole header', () => {
    expect(matchColumns(['count', 'TPM'], titled('S1', 'S2')).matched).toEqual([]);
  });
});

describe('measure and sample number in a column name', () => {
  it('prefers whole sample names to measure-stripped alternatives even for short names', () => {
    expect(pairs(['S1', 'FPKM.S1'], titled('S1', 'FPKM.S1'))).toEqual([
      ['S1', 'GSM11'],
      ['FPKM.S1', 'GSM12'],
    ]);
    expect(pairs(['WT_count', 'KO_count'], titled('WT', 'KO', 'count.WT'))).toEqual([
      ['WT_count', 'GSM11'],
      ['KO_count', 'GSM12'],
    ]);
  });

  it('leaves a qualifier in the title when the longer name exists', () => {
    const sheet = titled('DNCB1_raw', 'DNCB1');
    expect(pairs(['DNCB1_raw_count'], sheet)).toEqual([['DNCB1_raw_count', 'GSM11']]);
    expect(matchColumns(['DNCB1_raw_count', 'DNCB1_rawCount'], sheet).matched).toMatchObject([
      { gsm: 'GSM11', measure: 'count' },
      { gsm: 'GSM12', measure: 'rawcount' },
    ]);
    expect(pairs(['DNCB1_raw_count', 'count.DNCB1_raw'], sheet)).toEqual([]);
    const descriptions = described(['donor', { description: ['Library name: DNCB1_raw'] }]);
    expect(matchColumns(['DNCB1_raw_count'], descriptions).matched[0]?.measure).toBe('count');
    const stems = described(['donor', { files: [suppl('GSM11', 'GSM11_DNCB1_raw.txt')] }]);
    expect(matchColumns(['DNCB1_raw_count'], stems).matched[0]?.measure).toBe('count');
  });

  it('counts a qualified measure once across spelling variants', () => {
    expect(pairs(['raw_count.S1', 'S1_rawCount'], titled('S1'))).toEqual([]);
  });

  it('separates measures from either end and keeps qualifiers', () => {
    const headers = ['FPKM.DNCB1', 'count.DNCB1', 'DNCB1_rawCount', 'DNCB1_normalized_count'];
    const result = matchColumns(headers, titled('DNCB1'));
    expect(result.matched.map(({ gsm, measure }) => [gsm, measure])).toEqual([
      ['GSM11', 'fpkm'],
      ['GSM11', 'count'],
      ['GSM11', 'rawcount'],
      ['GSM11', 'normalized_count'],
    ]);
  });

  it.each(['_S12', '_s12_L001', '_S12_L001_R1_001', '_S12_L002_R2_001'])(
    'tries a column without %s only after its full name',
    (suffix) => {
      const name = `IG-1${suffix}`;
      expect(pairs([name], titled('IG-1', name))).toEqual([[name, 'GSM12']]);
      expect(pairs([name], described(['donor', { description: ['IG-1'] }]))).toEqual([
        [name, 'GSM11'],
      ]);
    },
  );

  it('combines measure, sample number and a leading X on the sample side', () => {
    const sheet = described(['donor', { description: ['Library name: X22MY2'] }]);
    expect(pairs(['expectedCounts_22MY2_S5'], sheet)).toEqual([
      ['expectedCounts_22MY2_S5', 'GSM11'],
    ]);
  });

  it('keeps an exact match when a second sample title starts with a measure', () => {
    expect(pairs(['DNCB1', 'FPKM.DNCB1'], titled('DNCB1', 'FPKM.DNCB1'))).toEqual([
      ['DNCB1', 'GSM11'],
      ['FPKM.DNCB1', 'GSM12'],
    ]);
  });

  it('does not collapse sample numbers, numeric names or genes into another sample', () => {
    expect(pairs(['patient_S1', 'patient_S2'], titled('patient'))).toEqual([]);
    expect(pairs(['Count_1', 'TPM1_KO'], titled('1', 'KO'))).toEqual([]);
    expect(pairs(['Count_1', 'TPM1_KO'], titled('Count_1', 'TPM1_KO'))).toHaveLength(2);
  });
});

describe('a whole word of one title', () => {
  // GSE54516: 99 patients, each named at the end of a title.
  it('is the last thing tried, and says so', () => {
    const match = matchColumns(
      ['IGP102', 'igp103'],
      titled('qRT-PCR data of prostate tissue IGP102', 'qRT-PCR data of prostate tissue IGP103'),
    );
    expect(match).toMatchObject({
      rule: 'whole word of one sample title',
      matched: [
        { column: 'IGP102', gsm: 'GSM11' },
        { column: 'igp103', gsm: 'GSM12' },
      ],
    });
  });

  it('can be several words, in brackets or before a comma, with a measure after it', () => {
    const sheet = titled('Cortex 1 [Cor18Ir]', 'day 3, liver', 'spleen (day 14)');
    expect(pairs(['Cor18Ir_counts', 'day 3', 'Day 14'], sheet)).toEqual([
      ['Cor18Ir_counts', 'GSM11'],
      ['day 3', 'GSM12'],
      ['Day 14', 'GSM13'],
    ]);
  });

  it.each([
    ['part of a word', 'IGP10', ['tissue IGP102', 'other']],
    ['joined to another by a dash', 'UT-SCC-43A', ['cells UT-SCC-43A-Snail', 'other']],
    ['joined to another by a plus sign', 'siA', ['cells siA+drug', 'other']],
    ['of two characters', 'KO', ['liver KO', 'liver WT']],
    ['in two titles', 'liver', ['liver one', 'liver two']],
    ['in a description alone', 'IGP102', []],
  ])('is not one that is %s', (_name, header, titles) => {
    const sheet =
      titles.length > 0
        ? titled(...titles)
        : described(['a', { description: ['tissue of IGP102 again'] }], ['b', {}]);
    expect(matchColumns([header], sheet).matched).toEqual([]);
  });

  it('counts for nothing when one of the columns fits two titles, or two columns one title', () => {
    expect(pairs(['IGP102', 'tissue'], titled('tissue IGP102', 'tissue IGP103'))).toEqual([]);
    expect(pairs(['IGP102', 'tumor'], titled('tumor IGP102', 'normal IGP103'))).toEqual([]);
  });

  it('never moves a column that an equal name matched', () => {
    const match = matchColumns(['WT_1', 'KO_1'], titled('WT_1', 'liver KO_1'));
    expect(match).toMatchObject({
      rule: 'whole word of one sample title',
      matched: [
        { column: 'WT_1', gsm: 'GSM11' },
        { column: 'KO_1', gsm: 'GSM12' },
      ],
    });
    const twice = matchColumns(['WT_1', 'KO_1'], titled('WT_1', 'liver KO_1', 'liver WT_1'));
    expect(twice).toMatchObject({
      rule: 'sample title',
      matched: [{ column: 'WT_1', gsm: 'GSM11' }],
    });
  });
});

describe('a rule that would match two', () => {
  it('is dropped when one column fits two samples', () => {
    const match = matchColumns(['WT', 'KO'], titled('WT', 'wt', 'KO'));
    expect(match.matched).toEqual([]);
    expect(match.rule).toBeUndefined();
    expect(match.unmatchedColumns).toEqual(['WT', 'KO']);
    expect(match.unmatchedSamples).toHaveLength(3);
  });

  it('is dropped when one sample fits two columns of one measure', () => {
    // GSM11 as a mean and as its replicate.
    expect(matchColumns(['GSM11_a', 'GSM11_b', 'GSM12'], titled('x', 'y')).matched).toEqual([]);
  });

  it('gives way to a later rule that fits', () => {
    const sheet = described(
      ['tumor', { description: ['T1'] }],
      ['tumor', { description: ['T2'] }],
      ['normal', { description: ['N1'] }],
    );
    // By title, `tumor` would be two samples.
    expect(matchColumns(['T1', 'T2', 'N1'], sheet)).toMatchObject({
      rule: 'line of the sample description',
      matched: [{ gsm: 'GSM11' }, { gsm: 'GSM12' }, { gsm: 'GSM13' }],
    });
  });

  it('is dropped when a header names two samples by GSM', () => {
    expect(matchColumns(['GSM11_vs_GSM12'], titled('a', 'b')).matched).toEqual([]);
  });
});

describe('a later rule', () => {
  it('takes over when it matches more columns and changes none', () => {
    const match = matchColumns(['WT_1', 'KO.1'], titled('WT_1', 'KO 1'));
    expect(match).toMatchObject({
      rule: 'sample title, with spaces, dots, dashes, and underscores read alike',
      matched: [
        { column: 'WT_1', gsm: 'GSM11' },
        { column: 'KO.1', gsm: 'GSM12' },
      ],
    });
  });

  it('does not take over when it would move a matched column', () => {
    const sheet = described(
      ['A', { description: ['B'] }],
      ['x', { description: ['A'] }],
      ['y', { description: ['C'] }],
    );
    // By title only A matches; by description A, B, and C do, with A another sample's.
    expect(matchColumns(['A', 'B', 'C'], sheet)).toMatchObject({
      rule: 'sample title',
      matched: [{ column: 'A', gsm: 'GSM11' }],
      unmatchedColumns: ['B', 'C'],
    });
  });

  it('does not take over with as many matches', () => {
    const sheet = described(['A', { description: ['B'] }], ['B', { description: ['A'] }]);
    expect(matchColumns(['A', 'B'], sheet)).toMatchObject({
      rule: 'sample title',
      matched: [
        { column: 'A', gsm: 'GSM11' },
        { column: 'B', gsm: 'GSM12' },
      ],
    });
  });
});

describe('a separator between a letter and a digit', () => {
  it.each([
    ['CON2', 'CON 2'],
    ['G547 N', 'G547N'],
    ['cKO1', 'cKO-1'],
    ['WT_1_A', 'WT1a'],
    ['X3_h1', '3h 1'],
    ['T2 (TPM)', 'T_2'],
  ])('is all that parts %s from %s', (header, title) => {
    const match = matchColumns([header], titled(title, 'other'));
    expect(match.matched).toMatchObject([{ column: header, gsm: 'GSM11' }]);
    expect(match.rule).toBe(
      'sample title, with or without a space, dot, dash, or underscore between a letter and a digit',
    );
  });

  // GSE188186: the titles are `Control female 2` and so on.
  it('is set aside in descriptions and file names too', () => {
    const inDescription = described(['a', { description: ['CON 2'] }], ['b', {}]);
    expect(pairs(['CON2'], inDescription)).toEqual([['CON2', 'GSM11']]);
    const inFile = described(['a', { files: [suppl('GSM11', 'GSM11_CON_2.txt.gz')] }], ['b', {}]);
    expect(pairs(['CON2'], inFile)).toEqual([['CON2', 'GSM11']]);
  });

  it('counts where it tells two samples apart, or stands between two digits', () => {
    expect(pairs(['S1a', 'T1'], titled('S1 a', 'S 1a', 'T 1'))).toEqual([]);
    expect(pairs(['S11'], titled('S1-1', 'other'))).toEqual([]);
    expect(pairs(['S1_1'], titled('S11', 'other'))).toEqual([]);
  });
});

describe('the name of an alignment file', () => {
  it.each([
    'S1.bam',
    'S1_sorted.bam',
    'S1Aligned.sortedByCoord.out.bam',
    'S1.STARAligned.sortedByCoord.out.bam',
    '/data/run-2/S1.sorted.dedup.bam',
    'X.data.run.star_jobs.S1.STARAligned.sortedByCoord.out.bam',
  ])('names its sample: %s', (header) => {
    expect(matchColumns([header], titled('S1', 'other')).matched).toEqual([
      { column: header, gsm: 'GSM11', title: 'S1', measure: 'bam' },
    ]);
  });

  it('that holds no name is no sample’s', () => {
    expect(pairs(['.bam', '/data/.bam', 'sorted.bam'], titled('data', 'other'))).toEqual([]);
  });
});

describe('a near match stays unmatched', () => {
  it.each([
    ['WTa', 'WT_a'],
    ['WT_1', 'WT_10'],
    ['WT_1', 'WT_1_liver'],
    ['WT', 'WT rep1'],
    ['Sample1', 'Sample01'],
    ['S1-1', 'S11'],
    ['WT+1', 'WT 1'],
    ['Xist', 'ist'],
  ])('%s is not %s', (header, title) => {
    const match = matchColumns([header], titled(title, 'other'));
    expect(match.matched).toEqual([]);
    expect(match.unmatchedColumns).toEqual([header]);
    expect(match.unmatchedSamples).toEqual([
      { gsm: 'GSM11', title },
      { gsm: 'GSM12', title: 'other' },
    ]);
  });

  it('a GSM of another study, or digits that only start like one, is no sample', () => {
    expect(pairs(['GSM99', 'GSM111', 'XGSM11'], titled('a', 'b'))).toEqual([]);
  });

  it('an empty title or description matches nothing', () => {
    expect(pairs([' ', '_'], described(['', { description: ['', ': '] }]))).toEqual([]);
  });
});

describe('accession numbers a study skips', () => {
  // GSE272731 lists GSM8409790–95 and from GSM8409799 on; its table has three columns more than it has samples.
  const sheet = (...numbers: number[]) =>
    sheetOf(numbers.map((number) => sampleOf(`GSM${number}`, { title: `sample ${number}` })));

  it('are listed when columns stay unmatched', () => {
    const match = matchColumns(['5-uM-dist-sample-1'], sheet(8409799, 8409794, 8409795));
    expect(match.skippedAccessions).toEqual(['GSM8409796', 'GSM8409797', 'GSM8409798']);
  });

  it('are left out when every column is matched', () => {
    const match = matchColumns(['sample 1', 'sample 4'], sheet(1, 4));
    expect(match).not.toHaveProperty('skippedAccessions');
  });

  it('are left out when the study skips none, or more than 50', () => {
    expect(matchColumns(['x'], sheet(1, 2, 3))).not.toHaveProperty('skippedAccessions');
    expect(matchColumns(['x'], sheet(1, 52)).skippedAccessions).toHaveLength(50);
    expect(matchColumns(['x'], sheet(1, 53))).not.toHaveProperty('skippedAccessions');
  });

  it('are left out for samples of several studies, and for none', () => {
    const several = { ...sheet(1, 4), studies: ['GSE1', 'GSE2'] };
    expect(matchColumns(['x'], several)).not.toHaveProperty('skippedAccessions');
    expect(matchColumns(['x'], sheetOf([]))).toEqual({
      matched: [],
      unmatchedColumns: ['x'],
      unmatchedSamples: [],
    });
  });
});

describe('the columns of a table', () => {
  it('get the role sample when they match, whatever they held, and the rest keep theirs', () => {
    const table = tableOf([
      geneColumn(),
      columnOf('S1', { sum: 10 }),
      columnOf('S2', { type: 'text', role: 'text' }),
      columnOf('log2FC', { role: 'statistic' }),
      columnOf('Length'),
    ]);
    const { table: matched, match } = matchTable(table, titled('S1', 'S2'));
    expect(matched.columns.map(({ name, role }) => [name, role])).toEqual([
      ['Gene', 'identifier'],
      ['S1', 'sample'],
      ['S2', 'sample'],
      ['log2FC', 'statistic'],
      ['Length', 'number'],
    ]);
    expect(matched.columns[1]).toEqual({
      name: 'S1',
      type: 'number',
      role: 'sample',
      missing: 0,
      sum: 10,
    });
    // Not the statistic, which no sample would explain.
    expect(match.unmatchedColumns).toEqual(['Length']);
    // The table given is not changed.
    expect(table.columns[1]?.role).toBe('number');
  });

  it('are never a sample when they identify the rows', () => {
    const { match } = matchTable(tableOf([geneColumn('S1'), columnOf('S2')]), titled('S1', 'S2'));
    expect(match.matched.map(({ column }) => column)).toEqual(['S2']);
    expect(match.unmatchedSamples).toEqual([{ gsm: 'GSM11', title: 'S1' }]);
  });

  it('are never a sample under a name that does not tell them apart', () => {
    const table = tableOf([geneColumn(), columnOf('WT'), columnOf('WT_2')], {
      unclearNames: new Set(['WT', 'WT_2']),
    });
    // The second column headed WT is not the sample titled WT_2.
    const { match } = matchTable(table, titled('KO', 'WT_2'));
    expect(match.matched).toEqual([]);
    expect(match.unmatchedColumns).toEqual(['WT', 'WT_2']);
  });

  // GSE156242 heads two columns DIM_NI1-3, and by their order the first is DIM_NI1-2.
  it('are no sample’s when two of them share its name, and the others keep theirs', () => {
    const table = tableOf([geneColumn(), columnOf('WT_1'), columnOf('WT_3'), columnOf('WT_3_2')], {
      unclearNames: new Set(['WT_3', 'WT_3_2']),
    });
    const { match } = matchTable(table, titled('WT_1', 'WT_2', 'WT_3'));
    expect(match.matched.map(({ column }) => column)).toEqual(['WT_1']);
    expect(match.unmatchedColumns).toEqual(['WT_3', 'WT_3_2']);
    expect(match.unmatchedSamples).toContainEqual({ gsm: 'GSM13', title: 'WT_3' });
  });

  it('count as unmatched when they are mostly numbers and hold some text', () => {
    const table = tableOf([
      geneColumn(),
      columnOf('IGP102', {
        type: 'text',
        role: 'text',
        textCells: { count: 2, examples: ['Undetermined'] },
      }),
      columnOf('Description', { type: 'text', role: 'text' }),
    ]);
    expect(matchTable(table, titled('a', 'b')).match.unmatchedColumns).toEqual(['IGP102']);
  });

  it('list skipped accessions only when columns of numbers are left', () => {
    const sheet = sheetOf([sampleOf('GSM1', { title: 'S1' }), sampleOf('GSM4', { title: 'S4' })]);
    const withText = tableOf([
      geneColumn(),
      columnOf('S1'),
      columnOf('Description', { type: 'text', role: 'text' }),
    ]);
    expect(matchTable(withText, sheet).match).not.toHaveProperty('skippedAccessions');
    const withNumbers = tableOf([geneColumn(), columnOf('S1'), columnOf('S2')]);
    expect(matchTable(withNumbers, sheet).match.skippedAccessions).toEqual(['GSM2', 'GSM3']);
  });
});
