/**
 * @fileoverview The `content[]` text of `ncbigeo_get_study`: the record, the samples in summary, and what can be read.
 * @module mcp-server/tools/study-format
 */

import { fileLink } from './file-link.js';
import {
  blocks,
  type Cell,
  link,
  renderAttributes,
  renderFiles,
  renderFileTypeTotals,
  renderGaps,
  table,
} from './shared-output.js';
import type { StudyOutput } from './study-output.js';
import { cell, quoted } from './submitter-text.js';

type Study = NonNullable<StudyOutput['study']>;
type Samples = NonNullable<StudyOutput['samples']>;
type Data = NonNullable<StudyOutput['data']>;

const list = (values: readonly (string | number)[]) =>
  values.length > 0 ? values.map((value) => cell(String(value))).join(', ') : 'none';

/** A list of `label: value` lines, without those that have no value. */
function facts(entries: readonly (readonly [label: string, value: string | undefined])[]): string {
  return entries
    .filter(([, value]) => value !== undefined)
    .map(([label, value]) => `- ${label}: ${value}`)
    .join('\n');
}

export function renderStudy(output: StudyOutput): string {
  const { outcome, guidance, releaseDate, deletedOn, candidates } = output;
  const { study, namedInArticles, samples, data, truncated, gaps, dataNotice } = output;
  return blocks(
    dataNotice,
    study ? renderRecord(study) : '',
    namedInArticles
      ? blocks(
          `PMC mentions: showing ${namedInArticles.articles.length} of ${namedInArticles.total}.`,
          table(
            ['PMCID', 'PMID', 'Title', 'Published'],
            namedInArticles.articles.map(({ pmcid, pmid, title, date }) => [
              pmcid,
              pmid,
              title,
              date,
            ]),
          ),
        )
      : '',
    facts([
      ['Outcome', outcome],
      ['Release date', releaseDate],
      ['Deleted on', deletedOn],
      ['Attribute values left out', String(truncated)],
    ]),
    guidance ? quoted(guidance) : '',
    table(
      ['Candidate', 'Title'],
      (candidates ?? []).map(({ accession, title }) => [accession, title]),
    ),
    samples ? renderSamples(samples) : '',
    data ? renderData(data) : '',
    renderGaps(gaps),
  );
}

function renderRecord(study: Study): string {
  const { accession, url, title, summary, overallDesign, platforms } = study;
  return blocks(
    `## ${cell(accession)}: ${cell(title)}`,
    summary ? blocks('**Summary**', quoted(summary)) : '',
    overallDesign ? blocks('**Overall design**', quoted(overallDesign)) : '',
    facts([
      ['Page', link(accession, url).markdown],
      ['Study types', list(study.studyTypes)],
      ['Organisms', list(study.organisms)],
      ['Taxonomy IDs', list(study.taxIds)],
      ['Samples listed', String(study.sampleCount)],
      ['Released', study.releaseDate],
      ['Submitted', study.submittedDate],
      ['Updated', study.updatedDate],
      ['PubMed IDs', list(study.pmids)],
      ['Other citations', list(study.citations)],
      ['Contributors', list(study.contributors)],
      ['Institute', study.institute && cell(study.institute)],
      ['SuperSeries of', list(study.superSeriesOf)],
      ['Part of SuperSeries', list(study.subSeriesOf)],
      ['Reanalysis of', list(study.reanalysisOf)],
      ['Reanalyzed by', list(study.reanalyzedBy)],
      ['Other relations', study.otherRelations.length > 0 ? undefined : 'none'],
      ['BioProject', study.bioproject],
      ['SRA study', study.sraStudy],
    ]),
    study.otherRelations.length > 0
      ? blocks(
          '**Other relations**, as the record writes them',
          study.otherRelations.map((line) => `- ${cell(line)}`).join('\n'),
        )
      : '',
    table(
      ['Platform', 'Title', 'Technology', 'Organisms'],
      platforms.map(({ accession, title, technology, organisms }) => [
        accession,
        title,
        technology,
        organisms.join(', ') || 'unknown',
      ]),
    ),
  );
}

function renderSamples({ count, twoChannel, attributes, library }: Samples): string {
  return blocks(
    '### Samples',
    facts([
      ['Samples read', String(count)],
      ['Two channels', String(twoChannel)],
      ['Attributes', attributes.length > 0 ? undefined : 'none'],
      ['Sequencing libraries', library.length > 0 ? undefined : 'none'],
    ]),
    renderAttributes(attributes),
    table(
      ['Library strategy', 'Library source', 'Samples'],
      library.map(({ strategy, source, samples }) => [strategy, source, samples]),
    ),
  );
}

/** The line above a table, or in place of one that is empty or could not be read. */
function heading(name: string, rows: readonly unknown[] | undefined): string {
  if (!rows) return `${name}: not known, see what is missing below.`;
  return rows.length > 0 ? `**${name}**` : `${name}: none.`;
}

/** How many samples a matrix file leaves out and, where its entry names them, which. */
function missingSamples({
  samplesMissing = [],
  samplesMissingTotal,
}: NonNullable<Data['standardMatrices']>[number]): string {
  if (samplesMissingTotal === undefined) return 'unknown';
  return samplesMissing.length > 0
    ? `${samplesMissingTotal}: ${list(samplesMissing)}`
    : String(samplesMissingTotal);
}

function renderData(data: Data): string {
  const { standardMatrices, samplesWithCounts, samplesWithoutCounts } = data;
  const { submitterTables, submitterTablesTotal, filesByType } = data;
  const { sampleFiles, singleCellEvidence, geo2rUrl } = data;
  const size = sampleFiles?.totalBytes === undefined ? '' : `, ${sampleFiles.totalBytes} bytes`;
  const noSampleFiles = filesByType ? 'none' : 'not known';
  return blocks(
    '### Data',
    heading('Standard matrices', standardMatrices),
    table(
      [
        'File',
        'Source',
        'Platform',
        'Values',
        'Has values',
        'Readable',
        'Samples',
        'Samples missing',
        'Bytes',
      ],
      (standardMatrices ?? []).map((matrix): Cell[] => [
        { markdown: fileLink(matrix.url) },
        matrix.source,
        matrix.platform,
        matrix.valueTypes.join(', ') || 'none',
        matrix.hasValues,
        matrix.readable,
        matrix.sampleCount,
        { markdown: missingSamples(matrix) },
        matrix.sizeBytes,
      ]),
    ),
    facts([
      ["Samples in NCBI's counts", samplesWithCounts && list(samplesWithCounts)],
      ["Samples NCBI's counts leave out", samplesWithoutCounts && list(samplesWithoutCounts)],
    ]),
    submitterTables
      ? `**Submitter tables**: showing ${submitterTables.length} of ${submitterTablesTotal}.`
      : heading('Submitter tables', submitterTables),
    renderFiles(submitterTables ?? []),
    heading('Submitter files by type', filesByType),
    renderFileTypeTotals(filesByType ?? []),
    facts([
      ['Files of single samples', sampleFiles ? `${sampleFiles.count}${size}` : noSampleFiles],
      ['Differential expression on GEO', geo2rUrl && link('GEO2R', geo2rUrl).markdown],
      ['Points to single cells', singleCellEvidence.length > 0 ? undefined : 'nothing'],
    ]),
    singleCellEvidence.length > 0
      ? blocks(
          '**Points to single cells**, quoted',
          singleCellEvidence.map((words) => `- ${cell(words)}`).join('\n'),
        )
      : '',
  );
}
