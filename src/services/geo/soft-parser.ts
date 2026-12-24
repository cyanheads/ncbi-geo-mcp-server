/**
 * @fileoverview GEO records in SOFT text: which of their fields are read, and the study and samples those fields make.
 * @module services/geo/soft-parser
 */

import { isoDate } from '@/services/ncbi/dates.js';
import { removeEmails } from '@/services/ncbi/email-addresses.js';
import type { NcbiHost } from '@/services/ncbi/hosts.js';
import type { Channel, ColumnDefinitions, Sample, StudyRecord } from '@/services/ncbi/types.js';
import { unrecognizedAnswer } from '@/services/ncbi/upstream-errors.js';

export type RecordKind = 'Series' | 'Sample' | 'Platform';

/** The fields of one record, by key without the `!Sample_` in front. A field with several lines has several values. */
export type Fields = ReadonlyMap<string, readonly string[]>;

export interface SoftRecord {
  /** The `#NAME = definition` lines. */
  columns: ColumnDefinitions['columns'];
  fields: Fields;
  id: string;
  kind: RecordKind;
}

/** A sample before its characteristics are named across the sheet. Frozen, since caches share it. */
export interface SampleRecord extends Omit<Sample, 'attributes'> {
  /** The submitter's cells, in order: `tissue: cornea`. */
  characteristics: { channel: 1 | 2; text: string }[];
}

/** Parts several organisms of one channel, as in GEO's own summaries. No scientific name holds it. */
const ORGANISM_SEPARATOR = '; ';

/** The two channels a sample can have. */
export const CHANNELS = [1, 2] as const;

/** The organisms of the samples' channels, each once. */
export function organismsOf(samples: readonly SampleRecord[]): string[] {
  const organisms = samples.flatMap(({ channels }) =>
    channels.flatMap(({ organism }) => organism?.split(ORGANISM_SEPARATOR) ?? []),
  );
  return [...new Set(organisms)];
}

const keys = (list: string) => list.split(/\s+/);
const inBothChannels = (list: string) => keys(list).flatMap((key) => [`${key}_ch1`, `${key}_ch2`]);

/**
 * Every key that is read, and so everything a record can put into a result, a log, or an error. The submitter's
 * name, email, phone, and address have keys of their own, which are left out on purpose.
 */
const KEPT_KEYS: Readonly<Record<RecordKind, ReadonlySet<string>>> = {
  Series: new Set(
    keys(`title geo_accession status submission_date last_update_date pubmed_id citation summary overall_design type
      contributor contact_institute sample_id platform_id platform_organism platform_taxid sample_organism sample_taxid
      relation`),
  ),
  Sample: new Set([
    ...keys(`title geo_accession status submission_date last_update_date type channel_count description data_processing
      hyb_protocol scan_protocol platform_id library_strategy library_source library_selection instrument_model relation
      supplementary_file series_id data_row_count`),
    ...inBothChannels(`source_name organism taxid characteristics label molecule growth_protocol treatment_protocol
      extract_protocol label_protocol`),
  ]),
  Platform: new Set(
    keys(`title geo_accession status submission_date last_update_date technology distribution organism taxid
      description relation data_row_count`),
  ),
};

/** Fields of free text, where a submitter can have typed an email address. */
const PROSE = /^(?:summary|overall_design|description|data_processing|\w+_protocol(?:_ch[12])?)$/;

/** The key a field is kept under, or `undefined` when it is not read. Numbered file fields share one key. */
export function keptKey(kind: RecordKind, name: string): string | undefined {
  const key = name.replace(/^(supplementary_file)_\d+$/, '$1');
  return KEPT_KEYS[kind].has(key) ? key : undefined;
}

/**
 * {@link removeEmails} for the texts of one answer. The samples of a study share their protocols, so each distinct
 * text is looked through once.
 */
export function emailRemover(): (text: string) => string {
  const cleaned = new Map<string, string>();
  return (text) => {
    if (!text.includes('@')) return text;
    let clean = cleaned.get(text);
    if (clean === undefined) {
      clean = removeEmails(text);
      cleaned.set(text, clean);
    }
    return clean;
  };
}

/** Adds a value under a {@link keptKey}, prose through `clean`, an {@link emailRemover}. A blank one is no value. */
export function addValue(
  fields: Map<string, string[]>,
  key: string,
  value: string,
  clean: (text: string) => string,
): void {
  if (value.trim() === '') return;
  const kept = PROSE.test(key) ? clean(value) : value;
  const values = fields.get(key);
  if (values) values.push(kept);
  else fields.set(key, [kept]);
}

const KIND_OF_ENTITY = new Map<string, RecordKind>([
  ['SERIES', 'Series'],
  ['SAMPLE', 'Sample'],
  ['PLATFORM', 'Platform'],
]);

/** The study, sample, and platform records in SOFT text, one by one. Text that is not SOFT has none. */
export async function* softRecords(
  lines: AsyncIterable<string> | Iterable<string>,
): AsyncGenerator<SoftRecord> {
  const clean = emailRemover();
  let record: (SoftRecord & { fields: Map<string, string[]> }) | undefined;
  for await (const line of lines) {
    if (line.startsWith('^')) {
      if (record) yield record;
      const [, entity = '', id = ''] = /^\^(\w+) = (\S+)/.exec(line) ?? [];
      const kind = KIND_OF_ENTITY.get(entity);
      record = kind && { kind, id, fields: new Map(), columns: [] };
    } else if (record && line.startsWith('!')) {
      const [, kind, name = '', value = ''] = /^!([A-Z][a-z]+)_(\S+) = (.*)$/s.exec(line) ?? [];
      const key = kind === record.kind ? keptKey(record.kind, name) : undefined;
      if (key) addValue(record.fields, key, value, clean);
    } else if (record && line.startsWith('#')) {
      const [, name, definition = ''] = /^#(.+?) =(?: (.*))?$/s.exec(line) ?? [];
      if (name) record.columns.push({ name, definition: clean(definition) });
    }
  }
  if (record) yield record;
}

/** SOFT text of a record's kept fields, which {@link softRecords} reads back the same. */
export function softText({ kind, id, fields }: Omit<SoftRecord, 'columns'>): string {
  const lines = [`^${kind.toUpperCase()} = ${id}`];
  for (const [key, values] of fields) {
    for (const value of values) lines.push(`!${kind}_${key} = ${value}`);
  }
  return lines.join('\n');
}

/** `host` is the one the fields came from, named when a field every study has is missing. */
export function studyRecord(accession: string, fields: Fields, host: NcbiHost): StudyRecord {
  const status = first(fields, 'status');
  return defined({
    accession,
    title: required(fields, 'title', host),
    summary: joined(fields, 'summary'),
    overallDesign: joined(fields, 'overall_design'),
    studyTypes: all(fields, 'type'),
    organisms: either(fields, 'sample_organism', 'platform_organism'),
    taxIds: either(fields, 'sample_taxid', 'platform_taxid').map(Number),
    releaseDate: status && isoDate(status),
    submittedDate: dateOf(fields, 'submission_date'),
    updatedDate: dateOf(fields, 'last_update_date'),
    contributors: all(fields, 'contributor').map(personName),
    institute: first(fields, 'contact_institute'),
    pmids: all(fields, 'pubmed_id'),
    citations: all(fields, 'citation'),
    platforms: all(fields, 'platform_id'),
    // One line per sample in the record viewer, one line for all of them in a matrix file.
    sampleIds: all(fields, 'sample_id').flatMap((ids) => ids.match(/GSM\d+/g) ?? []),
    ...studyRelations(all(fields, 'relation')),
  });
}

/** The relations GEO writes with one accession a line, by the field that lists them. */
const ACCESSION_RELATIONS = [
  { field: 'superSeriesOf', form: /^SuperSeries of:\s*(GSE\d+)\s*$/i },
  { field: 'subSeriesOf', form: /^SubSeries of:\s*(GSE\d+)\s*$/i },
  { field: 'reanalysisOf', form: /^Reanalysis of:\s*(GS[EM]\d+)\s*$/i },
  { field: 'reanalyzedBy', form: /^Reanalyzed by:\s*(GS[EM]\d+)\s*$/i },
] as const;

/** The databases a record links to by URL, by the field for the accession in it. */
const DATABASE_LINKS = [
  { field: 'bioproject', form: /^BioProject:.*?\b(PRJ[A-Z]+\d+)/ },
  { field: 'sraStudy', form: /^SRA:.*?\b([SED]RP\d+)/ },
] as const;

type StudyRelations = Pick<
  StudyRecord,
  (typeof ACCESSION_RELATIONS | typeof DATABASE_LINKS)[number]['field'] | 'otherRelations'
>;

/** Each relation line in one field. A line that says more than its field could hold is in `otherRelations`, as written. */
function studyRelations(lines: readonly string[]): StudyRelations {
  const relations: StudyRelations = {
    superSeriesOf: [],
    subSeriesOf: [],
    reanalysisOf: [],
    reanalyzedBy: [],
    otherRelations: [],
  };
  for (const line of lines) {
    const list = ACCESSION_RELATIONS.find(({ form }) => form.test(line));
    const link = DATABASE_LINKS.find(({ field, form }) => !relations[field] && form.test(line));
    const accession = (list ?? link)?.form.exec(line)?.[1];
    if (list && accession) relations[list.field].push(accession.toUpperCase());
    else if (link && accession) relations[link.field] = accession;
    else relations.otherRelations.push(line);
  }
  return relations;
}

/**
 * A sample from its fields. `study` is the study a matrix file belongs to, whose sample lines do not name one.
 * `host` is as in {@link studyRecord}.
 */
export function sampleRecord(fields: Fields, host: NcbiHost, study?: string): SampleRecord {
  const relations = all(fields, 'relation');
  const srx = relations.find((relation) => /^SRA:.*\b[SED]RX\d/.test(relation));
  const biosample = relations.find((relation) => /^BioSample:.*\bSAM/.test(relation));
  const rowCount = first(fields, 'data_row_count');
  const library = defined({
    strategy: first(fields, 'library_strategy'),
    source: first(fields, 'library_source'),
    selection: first(fields, 'library_selection'),
    instrument: first(fields, 'instrument_model'),
  });

  return deepFreeze(
    defined({
      gsm: required(fields, 'geo_accession', host),
      title: required(fields, 'title', host),
      type: first(fields, 'type'),
      platform: required(fields, 'platform_id', host),
      studies: study ? [study] : all(fields, 'series_id'),
      channels: channelsOf(fields),
      characteristics: CHANNELS.flatMap((channel) =>
        all(fields, `characteristics_ch${channel}`).map((text) => ({ channel, text })),
      ),
      description: all(fields, 'description'),
      processing: all(fields, 'data_processing'),
      protocols: protocolsOf(fields),
      library: Object.keys(library).length > 0 ? library : undefined,
      identifiers: defined({
        srx: srx?.match(/\b[SED]RX\d+/)?.[0],
        biosample: biosample?.match(/\bSAM[A-Z]+\d+/)?.[0],
        relations: relations.filter((relation) => relation !== srx && relation !== biosample),
      }),
      files: all(fields, 'supplementary_file')
        .filter((url) => url !== 'NONE')
        .map((url) => url.replace(/^ftp:(?=\/\/ftp[^/]*\.ncbi\.nlm\.nih\.gov\/)/, 'https:')),
      dataRowCount: rowCount && /^\d+$/.test(rowCount) ? Number(rowCount) : undefined,
    }),
  );
}

function channelsOf(fields: Fields): Channel[] {
  const hasSecond =
    Number(first(fields, 'channel_count')) > 1 ||
    fields.keys().some((key) => /^(?:source_name|organism|characteristics|label)_ch2$/.test(key));
  return CHANNELS.slice(0, hasSecond ? 2 : 1).map((channel) => {
    const organisms = all(fields, `organism_ch${channel}`);
    const taxIds = all(fields, `taxid_ch${channel}`);
    return defined({
      channel,
      source: first(fields, `source_name_ch${channel}`),
      organism: organisms.length > 0 ? organisms.join(ORGANISM_SEPARATOR) : undefined,
      // One field cannot hold the IDs of a sample that mixes organisms.
      taxId: taxIds.length === 1 ? Number(taxIds[0]) : undefined,
      label: first(fields, `label_ch${channel}`),
      molecule: first(fields, `molecule_ch${channel}`),
    });
  });
}

/** Each protocol under GEO's own word for it: `growth`, `treatment`, `extract`, `label`, `hyb`, `scan`. */
function protocolsOf(fields: Fields): Sample['protocols'] {
  return [...fields].flatMap(([key, lines]) => {
    const [, name, number] = /^(\w+)_protocol(?:_ch([12]))?$/.exec(key) ?? [];
    if (!name) return [];
    const channel = CHANNELS.find((channel) => String(channel) === number);
    return [{ name, ...(channel && { channel }), text: lines.join('\n') }];
  });
}

/** GEO writes a contributor as `First,Middle,Last`, with an empty middle part when there is none. */
function personName(text: string): string {
  const parts = /^([^,]*),([^,]*),(.*)$/s.exec(text)?.slice(1);
  return parts ? parts.filter(Boolean).join(' ') : text;
}

function all(fields: Fields, key: string): string[] {
  return [...(fields.get(key) ?? [])];
}

function first(fields: Fields, key: string): string | undefined {
  return fields.get(key)?.[0];
}

function joined(fields: Fields, key: string): string | undefined {
  return fields.get(key)?.join('\n');
}

function either(fields: Fields, key: string, otherwise: string): string[] {
  return all(fields, fields.has(key) ? key : otherwise);
}

function dateOf(fields: Fields, key: string): string | undefined {
  const text = first(fields, key);
  return text && isoDate(text);
}

function required(fields: Fields, key: string, host: NcbiHost): string {
  const value = first(fields, key);
  if (value === undefined) throw unrecognizedAnswer(host);
  return value;
}

type Defined<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
};

/** The object without its `undefined` entries, for types whose optional fields are absent instead. */
function defined<T extends object>(fields: T): Defined<T> {
  const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
  return Object.fromEntries(entries) as Defined<T>;
}

/** Freezes plain objects and arrays all the way down, so that a caller cannot change what a cache holds. */
export function deepFreeze<T extends object>(value: T): T {
  for (const part of Object.values(value)) {
    if (typeof part === 'object' && part !== null) deepFreeze(part);
  }
  return Object.freeze(value);
}
