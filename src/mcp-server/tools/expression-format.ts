/**
 * @fileoverview The `content[]` text of `ncbigeo_get_expression`: a section for each matrix, with one table of statistics and one of samples and values.
 * @module mcp-server/tools/expression-format
 */

import type { ExpressionOutput, MatrixOutput } from './expression-output.js';
import type { AttributeValue } from './sample-groups.js';
import {
  blocks,
  type Cell,
  codeCell,
  copyable,
  indented,
  link,
  renderCell,
  renderDataProcessing,
  renderGaps,
  renderStaged,
  table,
} from './shared-output.js';
import { cell, inline, quoted } from './submitter-text.js';

type Feature = MatrixOutput['features'][number];
type Stats = Feature['summary'];
type Unresolved = ExpressionOutput['unresolved'][number];

const VALUE_NAMES = {
  tpm: 'TPM',
  fpkm: 'FPKM',
  raw_count: 'raw counts',
  submitter: 'submitter values',
} as const satisfies Record<MatrixOutput['valueType'], string>;

/** Attributes for a table cell, separated by line breaks inside it. */
function attributeCell(attributes: readonly AttributeValue[]): Cell {
  return {
    markdown: attributes
      .map(({ key, value }) => `${renderCell(codeCell(key))}: ${cell(value)}`)
      .join('<br>'),
  };
}

const list = (values: readonly string[]) => (values.length > 0 ? values.join(', ') : 'none');

export function renderExpression(output: ExpressionOutput): string {
  const { study, available, valuesAvailable, guidance, candidateFiles, matrices } = output;
  const { nextOffset, nextSampleOffset, unresolved, geo2rUrl, staged, gaps, dataNotice } = output;
  const next = [
    nextOffset !== undefined && `More rows: call again with offset ${nextOffset}.`,
    nextSampleOffset !== undefined &&
      `More samples: call again with sample_offset ${nextSampleOffset}.`,
  ];
  return blocks(
    dataNotice,
    `**${study}**. Values asked for are available: ${available}. This study has: ${list(valuesAvailable)}.`,
    guidance ? quoted(guidance) : '',
    candidateFiles
      ? table(
          ['Candidate file', 'Bytes'],
          candidateFiles.map(({ name, sizeBytes, url }) => [
            url ? link(name, url) : name,
            sizeBytes,
          ]),
        )
      : '',
    ...matrices.map(renderMatrix),
    next.filter(Boolean).join(' '),
    renderUnresolved(unresolved),
    geo2rUrl ? `Differential expression on GEO: ${link('GEO2R', geo2rUrl).markdown}` : '',
    renderStaged(staged),
    renderGaps(gaps),
  );
}

function renderMatrix(matrix: MatrixOutput): string {
  const { features, groups, samples, columnDefinitions, dataProcessing } = matrix;
  const name = matrix.platform ?? 'NCBI counts';
  return blocks(
    `### ${cell(name)}, ${VALUE_NAMES[matrix.valueType]}`,
    renderFacts(matrix),
    columnDefinitions ? renderDefinitions(columnDefinitions) : '',
    dataProcessing?.length === 0 ? 'Data processing: the submitter gave no notes.' : '',
    renderDataProcessing(dataProcessing ?? []),
    groups
      ? table(
          ['Group ID', 'Name', 'Attributes', 'Samples'],
          groups.map(({ id, name, by, sampleCount }) => [
            id,
            name,
            attributeCell(by ?? []),
            sampleCount,
          ]),
        )
      : '',
    renderRows(features),
    renderStatistics(matrix),
    samples ? renderSamples(matrix, samples) : '',
  );
}

function renderFacts(matrix: MatrixOutput): string {
  const { source, organisms, valueType, scale, status, statusReason, twoChannel, range } = matrix;
  const { url, fileDate, sizeBytes, annotation, commonAttributes, ungrouped } = matrix;
  const { samples, samplesSelected, samplesWithoutValues, features, totalFeatures } = matrix;
  const { featureIdExamples } = matrix;
  const file = decodeURIComponent(url.split('/').at(-1) ?? url);
  const size = sizeBytes === undefined ? '' : `, ${sizeBytes} bytes`;
  const facts = [
    `Source: ${source}. Value type: ${valueType}. Scale: ${scale}. Two channels: ${twoChannel}.`,
    `Status: ${status}${statusReason ? `. ${inline(statusReason)}` : ''}`,
    `Organisms: ${organisms.map(inline).join(', ') || 'unknown'}`,
    `File: ${link(file, url).markdown}${fileDate ? `, dated ${fileDate}` : ''}${size}`,
    range &&
      `Every value in the file: ${range.min} to ${range.max}, with ${range.missing} cells missing`,
    `Gene tables read: ${
      annotation
        .map(
          (read) => `${link(read.source, read.url).markdown}${read.date ? ` of ${read.date}` : ''}`,
        )
        .join(', ') || 'none'
    }`,
    `Samples selected: ${samplesSelected}. Without values: ${list(samplesWithoutValues)}.${samples ? ` Shown: ${samples.length}.` : ''}`,
    ungrouped && `Samples in no group: ${list(ungrouped)}`,
    totalFeatures !== undefined && `Rows found: ${totalFeatures}. Shown: ${features.length}.`,
    featureIdExamples && `Row IDs are written like: ${featureIdExamples.map(copyable).join(', ')}`,
    ...(commonAttributes.length > 0
      ? [
          `Same in every selected sample:\n${commonAttributes
            .map(({ key, value }) => `  - ${indented(copyable(key))}: ${indented(inline(value))}`)
            .join('\n')}`,
        ]
      : ['Same in every selected sample: none of the attributes returned']),
  ];
  return facts
    .filter((fact) => fact !== undefined && fact !== false)
    .map((fact) => `- ${fact}`)
    .join('\n');
}

function renderDefinitions({
  gsm,
  columns,
}: NonNullable<MatrixOutput['columnDefinitions']>): string {
  if (columns.length === 0) return `Column definitions: the record of ${gsm} gives none.`;
  return blocks(
    `**Column definitions**, from the record of ${gsm}`,
    columns
      .map(({ name, definition }) => `> - ${inline(name)}: ${inline(definition)}`)
      .map((line) => line.replaceAll('\n', '\n>   '))
      .join('\n'),
  );
}

const geneName = ({ geneId, symbol }: Feature['genes'][number]) =>
  symbol && geneId ? `${symbol} (${geneId})` : (symbol ?? `Gene ID ${geneId}`);

function renderRows(features: readonly Feature[]): string {
  const hasMicroRnas = features.some(({ microRNAs }) => microRNAs);
  const sites = features.some(({ site }) => site);
  return table(
    [
      'Row',
      'Genes',
      ...(hasMicroRnas ? ['MicroRNAs'] : []),
      ...(sites
        ? ['Chromosome', 'Position', 'Genome build', 'Gene regions', 'CpG island relation']
        : []),
      'Matched',
    ],
    features.map(({ featureId, genes, microRNAs = [], site, matched }) => [
      codeCell(featureId),
      genes.map(geneName).join(', ') || 'none named',
      ...(hasMicroRnas ? [microRNAs.join(', ') || 'none named'] : []),
      ...(sites
        ? [
            site?.chromosome,
            site?.position,
            site?.genomeBuild,
            site?.geneRegions?.join(', '),
            site?.island,
          ]
        : []),
      matched.map(({ input, as, via }) => `${input}, read as ${as}, via ${via}`).join('; '),
    ]),
  );
}

const statCells = ({ n, missing, mean, median, sd, min, max }: Stats): Cell[] => [
  n,
  missing,
  mean,
  median,
  sd,
  min,
  max,
];

function renderStatistics({ features, groups = [] }: MatrixOutput): string {
  const names = new Map(groups.map(({ id, name }) => [id, name]));
  return table(
    ['Row', 'Samples', 'n', 'Missing', 'Mean', 'Median', 'SD', 'Min', 'Max'],
    features.flatMap((feature) => [
      [codeCell(feature.featureId), 'all selected', ...statCells(feature.summary)],
      ...(feature.groups ?? []).map((group): Cell[] => {
        const name = names.get(group.id);
        return [
          codeCell(feature.featureId),
          name === undefined ? group.id : `${group.id}: ${name}`,
          ...statCells(group),
        ];
      }),
    ]),
  );
}

/** One line for each sample: who it is, and its value in each row of the matrix shown. */
function renderSamples(
  { features }: MatrixOutput,
  samples: NonNullable<MatrixOutput['samples']>,
): string {
  const keys = [...new Set(samples.flatMap(({ attributes }) => attributes.map(({ key }) => key)))];
  const hasGroups = samples.some(({ group }) => group !== undefined);
  const hasTotals = samples.some(({ columnTotal }) => columnTotal !== undefined);
  const valued = features.filter(({ values }) => values);
  return blocks(
    '**Samples**, with the value of each row',
    table(
      [
        'Sample',
        'Title',
        // Submitters often name an attribute `group`.
        ...(hasGroups ? ['Group ID'] : []),
        ...(hasTotals ? ['Column total'] : []),
        ...keys.map(codeCell),
        ...valued.map(({ featureId, genes, microRNAs = [] }) => {
          const symbols = genes.flatMap(({ symbol }) => symbol ?? []);
          const names = (symbols.length > 0 ? symbols : microRNAs).join(', ');
          return names && names !== featureId ? `${featureId} (${names})` : featureId;
        }),
      ],
      samples.map(({ gsm, title, group, columnTotal, attributes }, place) => {
        const byKey = new Map(attributes.map(({ key, value }) => [key, value]));
        return [
          gsm,
          title,
          ...(hasGroups ? [group] : []),
          ...(hasTotals ? [columnTotal] : []),
          ...keys.map((key) => byKey.get(key)),
          ...valued.map(({ values }): Cell => values?.[place] ?? { markdown: '_null_' }),
        ];
      }),
    ),
  );
}

function renderUnresolved(unresolved: readonly Unresolved[]): string {
  const hasNearNames = unresolved.some(({ nearNames }) => nearNames);
  const rows = unresolved.map(({ input, platform, reason, candidates = [], nearNames }): Cell[] => [
    codeCell(input),
    platform,
    reason,
    candidates
      .map((gene) => {
        const description = gene.description ? `, ${gene.description}` : '';
        return `${geneName(gene)}, taxonomy ID ${gene.taxId}${description}`;
      })
      .join('; '),
    ...(hasNearNames ? [nearNames?.join(', ')] : []),
  ]);
  if (rows.length === 0) return '';
  const header = ['Input', 'Platform', 'Reason', 'Candidates'];
  return blocks('**Not found**', table([...header, ...(hasNearNames ? ['Near names'] : [])], rows));
}
