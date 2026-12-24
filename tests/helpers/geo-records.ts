/**
 * @fileoverview GEO records made to order, in the two forms GEO serves them: a Series Matrix header and SOFT text.
 *
 * ```ts
 * const samples = [{ gsm: 'GSM1', characteristics: ['sex: F'] }, { gsm: 'GSM2', characteristics: ['sex: M'] }];
 * ncbi.directory(matrixFolder('GSE9'), [{ name: 'GSE9_series_matrix.txt.gz' }]);
 * ncbi.file(`${matrixFolder('GSE9')}GSE9_series_matrix.txt.gz`, gz(seriesMatrix('GSE9', samples)));
 * ncbi.viewer({ acc: 'GSE9', targ: 'gsm' }, softSamples('GSE9', samples));
 * ```
 *
 * Every record carries the contact lines a real one has, with {@link CONTACTS} in them. None of those may reach a result.
 * @module tests/helpers/geo-records
 */

/** What the contact lines hold. */
export const CONTACTS = {
  name: 'Ada,B,Example',
  email: 'ada.example@example.org',
  phone: '555-0100',
  address: '1 Example Street',
  city: 'Exampleton',
  'zip/postal_code': '00000',
} as const;

export interface ChannelSpec {
  characteristics?: string[];
  organism?: string;
  source?: string;
}

export interface SampleSpec extends ChannelSpec {
  description?: string;
  gsm: string;
  platform?: string;
  processing?: string[];
  /** The second channel of a two-channel sample. */
  second?: ChannelSpec;
  /** The studies its SOFT record names, when they are more than the one it is served in. */
  studies?: string[];
  title?: string;
}

/** The folder of a study's matrix files, under the static host's root. */
export function matrixFolder(gse: string): string {
  return `series/GSE${gse.slice(3, -3)}nnn/${gse}/matrix/`;
}

/** Text with the line endings the record viewer sends. */
export function crlf(text: string): string {
  return text.replaceAll('\n', '\r\n');
}

const cell = (text: string) => `"${text.replaceAll('"', '""')}"`;

const channelsOf = (sample: SampleSpec): (ChannelSpec | undefined)[] => [sample, sample.second];

/**
 * A Series Matrix file, unpacked. `listed` is every sample of the study when this file has only some of them.
 * `lines` go before the table, and `table: false` ends the file there.
 */
export function seriesMatrix(
  gse: string,
  samples: readonly SampleSpec[],
  options: { lines?: string[]; listed?: string[]; platform?: string; table?: boolean } = {},
): string {
  const { lines = [], listed = samples.map(({ gsm }) => gsm), platform = 'GPL1' } = options;
  const row = (key: string, read: (sample: SampleSpec) => string | undefined) =>
    [`!Sample_${key}`, ...samples.map((sample) => cell(read(sample) ?? ''))].join('\t');
  /** The nth entry of every sample is one line, blank for those that have fewer. */
  const rows = (key: string, listOf: (sample: SampleSpec) => string[] | undefined) =>
    Array.from(
      { length: Math.max(0, ...samples.map((each) => listOf(each)?.length ?? 0)) },
      (_, n) => row(key, (sample) => listOf(sample)?.[n]),
    );
  const isTwoChannel = samples.some(({ second }) => second);
  return [
    `!Series_title\t${cell(`Study ${gse}`)}`,
    `!Series_geo_accession\t${cell(gse)}`,
    `!Series_sample_id\t${cell(`${listed.join(' ')} `)}`,
    ...Object.entries(CONTACTS).map(([key, value]) => `!Series_contact_${key}\t${cell(value)}`),
    `!Series_platform_taxid\t"9606"`,
    '',
    row('title', ({ gsm, title }) => title ?? `title of ${gsm}`),
    row('geo_accession', ({ gsm }) => gsm),
    row('channel_count', ({ second }) => (second ? '2' : '1')),
    ...([1, 2] as const).slice(0, isTwoChannel ? 2 : 1).flatMap((n) => {
      const channel = (sample: SampleSpec) => channelsOf(sample)[n - 1];
      const organism = (sample: SampleSpec) =>
        channel(sample) && (channel(sample)?.organism ?? 'Homo sapiens');
      return [
        row(`source_name_ch${n}`, (sample) => channel(sample)?.source),
        row(`organism_ch${n}`, organism),
        ...rows(`characteristics_ch${n}`, (sample) => channel(sample)?.characteristics),
      ];
    }),
    row('description', ({ description }) => description),
    ...rows('data_processing', ({ processing }) => processing),
    row('platform_id', (sample) => sample.platform ?? platform),
    ...Object.entries(CONTACTS).map(([key, value]) => row(`contact_${key}`, () => value)),
    row('data_row_count', () => '3'),
    ...lines,
    ...(options.table === false
      ? []
      : ['!series_matrix_table_begin', '"ID_REF"\t"x"', '"p1"\t1', '!series_matrix_table_end']),
    '',
  ].join('\n');
}

const contactLines = (kind: string) =>
  Object.entries(CONTACTS).map(([key, value]) => `!${kind}_contact_${key} = ${value}`);

/** The samples of a study as the record viewer streams them. */
export function softSamples(gse: string, samples: readonly SampleSpec[]): string {
  const text = samples.flatMap((sample) => {
    const { gsm, title, description, processing = [], platform = 'GPL1', studies = [gse] } = sample;
    return [
      `^SAMPLE = ${gsm}`,
      `!Sample_title = ${title ?? `title of ${gsm}`}`,
      `!Sample_geo_accession = ${gsm}`,
      `!Sample_channel_count = ${sample.second ? 2 : 1}`,
      ...channelsOf(sample).flatMap((channel, index) =>
        channel
          ? [
              ...(channel.source ? [`!Sample_source_name_ch${index + 1} = ${channel.source}`] : []),
              `!Sample_organism_ch${index + 1} = ${channel.organism ?? 'Homo sapiens'}`,
              ...(channel.characteristics ?? []).map(
                (text) => `!Sample_characteristics_ch${index + 1} = ${text}`,
              ),
            ]
          : [],
      ),
      ...(description ? [`!Sample_description = ${description}`] : []),
      ...processing.map((line) => `!Sample_data_processing = ${line}`),
      `!Sample_platform_id = ${platform}`,
      ...contactLines('Sample'),
      ...studies.map((study) => `!Sample_series_id = ${study}`),
      '!Sample_data_row_count = 3',
    ];
  });
  return crlf(`${text.join('\n')}\n`);
}

/** A study's own record as the record viewer sends it. */
export function softStudy(gse: string, samples: readonly string[], lines: string[] = []): string {
  const text = [
    `^SERIES = ${gse}`,
    `!Series_title = Study ${gse}`,
    `!Series_geo_accession = ${gse}`,
    ...samples.map((gsm) => `!Series_sample_id = ${gsm}`),
    ...contactLines('Series'),
    ...lines,
  ];
  return crlf(`${text.join('\n')}\n`);
}
