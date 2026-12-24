/**
 * @fileoverview Tests for reading SOFT text: which fields are kept, and the study and samples they make.
 * @module tests/services/geo/soft-parser.test
 */

import { describe, expect, it, vi } from 'vitest';
import {
  type Fields,
  type SoftRecord,
  sampleRecord,
  softRecords,
  softText,
  studyRecord,
} from '@/services/geo/soft-parser.js';
import { removeEmails } from '@/services/ncbi/email-addresses.js';
import { VIEWER_HOST } from '@/services/ncbi/hosts.js';
import { take } from '../../helpers/context.js';
import { fixtureText } from '../../helpers/fixtures.js';

// The function itself, with its calls counted.
vi.mock(import('@/services/ncbi/email-addresses.js'), async (load) => {
  const { removeEmails, ...others } = await load();
  return { ...others, removeEmails: vi.fn(removeEmails) };
});

const read = (text: string) => take(softRecords(text.split('\n')));

/** The one record of a text. */
async function only(text: string): Promise<SoftRecord> {
  const [record] = await read(text);
  return record as SoftRecord;
}

const study = async (...lines: string[]) => {
  const text = ['^SERIES = GSE1', '!Series_title = T', ...lines].join('\n');
  return studyRecord('GSE1', (await only(text)).fields, VIEWER_HOST);
};

const sample = async (...lines: string[]) => {
  const head = [
    '^SAMPLE = GSM1',
    '!Sample_title = T',
    '!Sample_geo_accession = GSM1',
    '!Sample_platform_id = GPL1',
  ];
  return sampleRecord((await only([...head, ...lines].join('\n'))).fields, VIEWER_HOST);
};

describe('softRecords', () => {
  it('reads each record of a text, with its own fields', async () => {
    const records = await read(fixtureText('viewer/GSE178748.gsm.txt'));
    expect(records.map(({ kind, id }) => [kind, id])).toEqual([
      ['Sample', 'GSM5396860'],
      ['Sample', 'GSM5396861'],
    ]);
    expect(records.map(({ fields }) => fields.get('description'))).toEqual([
      ['Biological replicate 1 of 5'],
      ['Biological replicate 2 of 5'],
    ]);
  });

  it('reads the definitions of a sample’s columns, whatever their names hold', async () => {
    const { columns } = await only(fixtureText('viewer/GSM21203.quick.txt'));
    expect(columns).toEqual([
      { name: 'ID_REF', definition: 'Affymetrix gene ID' },
      {
        name: 'VALUE',
        definition: "'signal' a measure of the abundance of a transcript",
      },
      {
        name: 'ABS_CALL',
        definition:
          'the call in an absolute analysis that indicates if the transcript was present (P), absent (A), marginal (M), or no call (NC)',
      },
      {
        name: 'DETECTION P-VALUE',
        definition:
          "'detection p-value', p-value that indicates the significance level of the detection call",
      },
    ]);
  });

  it('keeps a column whose definition is empty', async () => {
    const { columns } = await only('^SAMPLE = GSM1\n#VALUE = \n#CH1 =');
    expect(columns).toEqual([
      { name: 'VALUE', definition: '' },
      { name: 'CH1', definition: '' },
    ]);
  });

  it('keeps equals signs, quotes, and spaces of a value', async () => {
    const { fields } = await only(
      '^SAMPLE = GSM1\n!Sample_description = a = b;  "c"  \n!Sample_description = ',
    );
    expect(fields.get('description')).toEqual(['a = b;  "c"  ']);
  });

  it.each([
    ['a web page', fixtureText('viewer/not-found.html')],
    ['nothing', ''],
    ['fields without a record', '!Series_title = T\n!Series_geo_accession = GSE1'],
    ['a record of another kind', '^DATABASE = Geo\n!Database_name = x'],
  ])('finds no record in %s', async (_case, text) => {
    expect(await read(text)).toEqual([]);
  });

  it('ignores a line that belongs to another kind of record', async () => {
    const { fields } = await only('^SAMPLE = GSM1\n!Series_title = not mine\n!Sample_title = mine');
    expect([...fields]).toEqual([['title', ['mine']]]);
  });
});

describe('contact details', () => {
  it.each([
    ['viewer/GSE1297.self.txt'],
    ['viewer/GSE178748.gsm.txt'],
    ['viewer/GSM21203.quick.txt'],
  ])('of %s reach neither the fields nor the text made of them', async (path) => {
    const records = await read(fixtureText(path));
    const kept = records.map((record) => softText(record)).join('\n');
    expect(kept.length).toBeGreaterThan(500);
    expect(kept).not.toMatch(
      /example\.org|555-01|Example Street|Exampleton|00000|Nowhere|Example Lab|Department of|contact_(?!institute)/,
    );
  });

  it.each(['Series', 'Sample', 'Platform'])(
    'are left out of a %s, whatever they are called',
    async (kind) => {
      const names = [
        'email',
        'phone',
        'fax',
        'address',
        'city',
        'state',
        'zip/postal_code',
        'name',
      ];
      const lines = [...names, 'laboratory', 'department', 'country', 'web_link', 'new_field'].map(
        (name) => `!${kind}_contact_${name} = private`,
      );
      const { fields } = await only([`^${kind.toUpperCase()} = X1`, ...lines].join('\n'));
      expect([...fields]).toEqual([]);
    },
  );

  it('in prose are replaced, field by field', async () => {
    const mail = 'ask ada@example.org';
    const kept = 'ask [email removed]';
    const record = await sample(
      `!Sample_description = ${mail}`,
      `!Sample_data_processing = ${mail}`,
      `!Sample_growth_protocol_ch1 = ${mail}`,
      `!Sample_treatment_protocol_ch2 = ${mail}`,
      `!Sample_extract_protocol_ch1 = ${mail}`,
      `!Sample_label_protocol_ch1 = ${mail}`,
      `!Sample_hyb_protocol = ${mail}`,
      `!Sample_scan_protocol = ${mail}`,
    );
    expect(record.description).toEqual([kept]);
    expect(record.processing).toEqual([kept]);
    expect(record.protocols.map(({ text }) => text)).toEqual(Array(6).fill(kept));

    const { summary, overallDesign } = await study(
      `!Series_summary = ${mail}`,
      `!Series_overall_design = ${mail}`,
    );
    expect([summary, overallDesign]).toEqual([kept, kept]);
    const { columns } = await only(`^SAMPLE = GSM1\n#VALUE = ${mail}`);
    expect(columns).toEqual([{ name: 'VALUE', definition: kept }]);
  });

  it('in prose that samples share are looked for once in each text', async () => {
    const text = Array.from({ length: 300 }, (_, n) =>
      [
        `^SAMPLE = GSM${n}`,
        '!Sample_extract_protocol_ch1 = ask ada@example.org',
        '!Sample_growth_protocol_ch1 = ask ada@example.org',
        `!Sample_data_processing = ask ${n % 2 ? 'grace' : 'joan'}@example.org`,
        '!Sample_description = no address',
        '#VALUE = ask ada@example.org',
      ].join('\n'),
    ).join('\n');
    vi.mocked(removeEmails).mockClear();
    const records = await read(text);
    expect(vi.mocked(removeEmails).mock.calls.length).toBeLessThanOrEqual(3);
    expect(records).toHaveLength(300);
    for (const { fields, columns } of records) {
      for (const key of ['extract_protocol_ch1', 'growth_protocol_ch1', 'data_processing']) {
        expect(fields.get(key)).toEqual(['ask [email removed]']);
      }
      expect(fields.get('description')).toEqual(['no address']);
      expect(columns).toEqual([{ name: 'VALUE', definition: 'ask [email removed]' }]);
    }
  });
});

describe('softText', () => {
  it('writes a record that reads back the same', async () => {
    const record = await only(fixtureText('viewer/GSE1297.self.txt'));
    const again = await only(softText(record));
    expect([...again.fields]).toEqual([...record.fields]);
    expect([again.kind, again.id]).toEqual(['Series', 'GSE1297']);
  });
});

describe('studyRecord', () => {
  it('reads a study', async () => {
    const { fields } = await only(fixtureText('viewer/GSE1297.self.txt'));
    const { summary, ...record } = studyRecord('GSE1297', fields, VIEWER_HOST);
    expect(record).toEqual({
      accession: 'GSE1297',
      title: "Incipient Alzheimer's Disease: Microarray Correlation Analyses",
      studyTypes: ['Expression profiling by array'],
      organisms: ['Homo sapiens'],
      taxIds: [9606],
      releaseDate: '2004-07-16',
      submittedDate: '2004-04-08',
      updatedDate: '2018-08-10',
      contributors: ['Ada B Example', 'Grace Sample', 'Ada B van der Example'],
      institute: 'Example University',
      pmids: ['14769913'],
      citations: [],
      platforms: ['GPL96'],
      sampleIds: ['GSM21203', 'GSM21204', 'GSM21205'],
      superSeriesOf: [],
      subSeriesOf: [],
      reanalysisOf: [],
      reanalyzedBy: [],
      otherRelations: [],
      bioproject: 'PRJNA90219',
    });
    expect(summary?.split('\n').slice(1)).toEqual([
      'Keywords = bioinformatics',
      'Keywords: repeat sample',
    ]);
  });

  it('reads what a SuperSeries holds', async () => {
    const { fields } = await only(fixtureText('viewer/GSE196218.self.txt'));
    expect(studyRecord('GSE196218', fields, VIEWER_HOST)).toMatchObject({
      superSeriesOf: ['GSE196215', 'GSE196216', 'GSE196217'],
      subSeriesOf: [],
      overallDesign: 'Refer to individual Series',
      bioproject: 'PRJNA803904',
    });
  });

  it('reads the study it is a part of, and its SRA study', async () => {
    const record = await study(
      '!Series_relation = SubSeries of: GSE196218',
      '!Series_relation = SRA: https://www.ncbi.nlm.nih.gov/sra?term=SRP299835',
    );
    expect(record).toMatchObject({ subSeriesOf: ['GSE196218'], sraStudy: 'SRP299835' });
    expect(record).not.toHaveProperty('bioproject');
  });

  /** The fields that relation lines fill. */
  const relationsOf = async (...relations: string[]) => {
    const record = await study(...relations.map((relation) => `!Series_relation = ${relation}`));
    const { superSeriesOf, subSeriesOf, reanalysisOf, reanalyzedBy, otherRelations } = record;
    const { bioproject, sraStudy } = record;
    return {
      superSeriesOf,
      subSeriesOf,
      reanalysisOf,
      reanalyzedBy,
      otherRelations,
      ...(bioproject && { bioproject }),
      ...(sraStudy && { sraStudy }),
    };
  };
  const NO_RELATIONS = {
    superSeriesOf: [],
    subSeriesOf: [],
    reanalysisOf: [],
    reanalyzedBy: [],
    otherRelations: [],
  };

  it.each<[string, object]>([
    ['Reanalysis of: GSE307589', { reanalysisOf: ['GSE307589'] }],
    ['Reanalysis of: GSM1055800', { reanalysisOf: ['GSM1055800'] }],
    ['Reanalyzed by: GSE348474', { reanalyzedBy: ['GSE348474'] }],
    ['Reanalyzed by: GSM5255927', { reanalyzedBy: ['GSM5255927'] }],
    ['SuperSeries of: GSE119083', { superSeriesOf: ['GSE119083'] }],
    ['SubSeries of: GSE119128', { subSeriesOf: ['GSE119128'] }],
    [
      'BioProject: https://www.ncbi.nlm.nih.gov/bioproject/PRJNA362564',
      { bioproject: 'PRJNA362564' },
    ],
    ['SRA: https://www.ncbi.nlm.nih.gov/sra?term=ERP001942', { sraStudy: 'ERP001942' }],
    // An experiment is not the study's SRA accession.
    ...[
      'SRA: https://www.ncbi.nlm.nih.gov/sra?term=SRX212177',
      'Affiliated with: GSE294402',
      'Affiliated with: GSM530347',
      'ArrayExpress: http://www.ebi.ac.uk/arrayexpress/experiments/E-MTAB-1585',
    ].map((line): [string, object] => [line, { otherRelations: [line] }]),
  ])('puts the relation %j in one field', async (line, field) => {
    expect(await relationsOf(line)).toEqual({ ...NO_RELATIONS, ...field });
  });

  it('reads a relation in any case, with spaces around the accession', async () => {
    expect(await relationsOf('REANALYSIS OF:gse12  ', 'superseries of:  Gse7')).toEqual({
      ...NO_RELATIONS,
      reanalysisOf: ['GSE12'],
      superSeriesOf: ['GSE7'],
    });
  });

  // GEO writes one accession a line. A line that says more would lose it in a list of accessions.
  it.each([
    'Reanalysis of: GPL96',
    'Reanalysis of: GSE12, GSE13',
    'Reanalysis of: GSE12 (samples 1 to 4)',
    'Reanalysis of: https://www.ebi.ac.uk/ena/browser/view/PRJEB1',
    'Reanalyzed by:',
    'SuperSeries of: GSM12',
    'SubSeries of: GSE12 and GSE13',
    'BioProject: withheld',
  ])('keeps %j whole, since it names no one accession of the kind', async (line) => {
    expect(await relationsOf(line)).toEqual({ ...NO_RELATIONS, otherRelations: [line] });
  });

  it('loses no line when a record has several of a kind, and keeps their order', async () => {
    const sra = (id: string) => `SRA: https://www.ncbi.nlm.nih.gov/sra?term=${id}`;
    const bioproject = (id: string) => `BioProject: https://www.ncbi.nlm.nih.gov/bioproject/${id}`;
    const lines = [
      sra('SRX212172'),
      'Reanalysis of: GSM2',
      sra('SRP7'),
      'Reanalysis of: GSE5',
      bioproject('PRJNA1'),
      'Reanalysis of: GSM1',
      bioproject('PRJNA2'),
      sra('SRP8'),
    ];
    expect(await relationsOf(...lines)).toEqual({
      ...NO_RELATIONS,
      reanalysisOf: ['GSM2', 'GSE5', 'GSM1'],
      bioproject: 'PRJNA1',
      sraStudy: 'SRP7',
      otherRelations: [sra('SRX212172'), bioproject('PRJNA2'), sra('SRP8')],
    });
  });

  it('reads every sample from the one line a matrix file has', async () => {
    const { sampleIds } = await study('!Series_sample_id = GSM1 GSM2 GSM3 ');
    expect(sampleIds).toEqual(['GSM1', 'GSM2', 'GSM3']);
  });

  it('names the organisms of its samples, and those of its platforms only without them', async () => {
    const platform = ['!Series_platform_organism = Mus musculus', '!Series_platform_taxid = 10090'];
    expect(await study(...platform)).toMatchObject({
      organisms: ['Mus musculus'],
      taxIds: [10090],
    });
    const own = ['!Series_sample_organism = Homo sapiens', '!Series_sample_taxid = 9606'];
    expect(await study(...platform, ...own)).toMatchObject({
      organisms: ['Homo sapiens'],
      taxIds: [9606],
    });
  });

  it('leaves out what the record does not say', async () => {
    const record = await study('!Series_status = Public');
    for (const key of ['summary', 'overallDesign', 'releaseDate', 'submittedDate', 'institute']) {
      expect(record).not.toHaveProperty(key);
    }
  });

  it('fails on a record without a title, since every study has one', () => {
    const fields: Fields = new Map([['geo_accession', ['GSE1']]]);
    expect(() => studyRecord('GSE1', fields, VIEWER_HOST)).toThrow(
      "NCBI's record viewer sent an answer this server does not recognize.",
    );
  });
});

describe('sampleRecord', () => {
  it('reads both channels of a two-channel sample', async () => {
    const [first] = await read(fixtureText('viewer/GSE178748.gsm.txt'));
    const record = sampleRecord((first as SoftRecord).fields, VIEWER_HOST);
    expect(record).toMatchObject({
      gsm: 'GSM5396860',
      type: 'RNA',
      platform: 'GPL4133',
      studies: ['GSE178748'],
      dataRowCount: 45015,
      channels: [
        {
          channel: 1,
          source: 'Human breast cancer MDA-MB-231 cell line',
          organism: 'Homo sapiens',
          taxId: 9606,
          label: 'Cy5',
          molecule: 'total RNA',
        },
        {
          channel: 2,
          source: 'untreated human breast cancer MDA-MB-231 cell line',
          organism: 'Homo sapiens',
          taxId: 9606,
          label: 'Cy3',
          molecule: 'total RNA',
        },
      ],
      characteristics: [
        { channel: 1, text: 'original tissue: Breast cancer' },
        { channel: 1, text: 'cell line: MDA-MB-231' },
        { channel: 1, text: 'treatment: shCtBP2' },
        { channel: 2, text: 'original tissue: Breast cancer' },
        { channel: 2, text: 'cell line: MDA-MB-231' },
        { channel: 2, text: 'treatment: untreated' },
      ],
      files: [
        'https://ftp.ncbi.nlm.nih.gov/geo/samples/GSM5396nnn/GSM5396860/suppl/GSM5396860_CTBPsh_replicate1.txt.gz',
      ],
    });
    expect(record.protocols.map(({ name, channel }) => [name, channel])).toEqual([
      ['growth', 1],
      ['extract', 1],
      ['label', 1],
      ['growth', 2],
      ['extract', 2],
      ['label', 2],
      ['hyb', undefined],
      ['scan', undefined],
    ]);
    expect(record).not.toHaveProperty('library');
  });

  it('has a second channel only when something says so', async () => {
    const one = await sample('!Sample_channel_count = 1', '!Sample_molecule_ch2 = total RNA');
    expect(one.channels).toEqual([{ channel: 1 }]);
    const two = await sample('!Sample_channel_count = 1', '!Sample_label_ch2 = Cy3');
    expect(two.channels).toEqual([{ channel: 1 }, { channel: 2, label: 'Cy3' }]);
  });

  it('names every organism of a mixed channel, and gives no one taxonomy ID for them', async () => {
    const { channels } = await sample(
      '!Sample_organism_ch1 = Homo sapiens',
      '!Sample_organism_ch1 = Mus musculus',
      '!Sample_taxid_ch1 = 9606',
      '!Sample_taxid_ch1 = 10090',
    );
    expect(channels).toEqual([{ channel: 1, organism: 'Homo sapiens; Mus musculus' }]);
  });

  it('reads the library and the identifiers of a sequenced sample', async () => {
    const record = await sample(
      '!Sample_library_strategy = RNA-Seq',
      '!Sample_library_source = transcriptomic',
      '!Sample_library_selection = cDNA',
      '!Sample_instrument_model = Illumina HiSeq 4000',
      '!Sample_relation = BioSample: https://www.ncbi.nlm.nih.gov/biosample/SAMN42720882',
      '!Sample_relation = SRA: https://www.ncbi.nlm.nih.gov/sra?term=SRX25403916',
      '!Sample_relation = Reanalyzed by: GSE5',
    );
    expect(record.library).toEqual({
      strategy: 'RNA-Seq',
      source: 'transcriptomic',
      selection: 'cDNA',
      instrument: 'Illumina HiSeq 4000',
    });
    expect(record.identifiers).toEqual({
      srx: 'SRX25403916',
      biosample: 'SAMN42720882',
      relations: ['Reanalyzed by: GSE5'],
    });
  });

  it('lists the files of numbered fields, each as an https address, and none for NONE', async () => {
    const { files } = await sample(
      '!Sample_supplementary_file_1 = ftp://ftp.ncbi.nlm.nih.gov/geo/samples/a.gz',
      '!Sample_supplementary_file_2 = NONE',
      '!Sample_supplementary_file = ftp://ftp.example.org/b.gz',
    );
    expect(files).toEqual([
      'https://ftp.ncbi.nlm.nih.gov/geo/samples/a.gz',
      'ftp://ftp.example.org/b.gz',
    ]);
  });

  it('has no row count when the record’s is no number, and 0 when it is 0', async () => {
    expect(await sample('!Sample_data_row_count = many')).not.toHaveProperty('dataRowCount');
    expect(await sample('!Sample_data_row_count = 0')).toHaveProperty('dataRowCount', 0);
  });

  it('cannot be changed by whoever gets it, since caches share it', async () => {
    const record = await sample('!Sample_description = x');
    expect(() => record.description.push('y')).toThrow(TypeError);
    expect(() => Object.assign(record.channels[0] as object, { label: 'z' })).toThrow(TypeError);
  });
});
