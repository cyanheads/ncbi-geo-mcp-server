/**
 * @fileoverview The 27 types GEO tags studies with, the assay names people use for them, and the technology each implies. Pure functions.
 * @module services/entrez/study-types
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { plainText } from '@/services/ncbi/plain-text.js';

/** The values of GEO's `GTYP` field, as its index spells them. */
const STUDY_TYPES = [
  'expression profiling by array',
  'expression profiling by genome tiling array',
  'expression profiling by high throughput sequencing',
  'expression profiling by mpss',
  'expression profiling by rt pcr',
  'expression profiling by sage',
  'expression profiling by snp array',
  'genome binding/occupancy profiling by array',
  'genome binding/occupancy profiling by genome tiling array',
  'genome binding/occupancy profiling by high throughput sequencing',
  'genome binding/occupancy profiling by snp array',
  'genome variation profiling by array',
  'genome variation profiling by genome tiling array',
  'genome variation profiling by high throughput sequencing',
  'genome variation profiling by snp array',
  'methylation profiling by array',
  'methylation profiling by genome tiling array',
  'methylation profiling by high throughput sequencing',
  'methylation profiling by snp array',
  'non coding rna profiling by array',
  'non coding rna profiling by genome tiling array',
  'non coding rna profiling by high throughput sequencing',
  'protein profiling by mass spec',
  'protein profiling by protein array',
  'snp genotyping by snp array',
  'third party reanalysis',
  'other',
] as const;

export type StudyType = (typeof STUDY_TYPES)[number];

/** Assay names, and the types they stand for. Single-cell names are left out, since GEO has no such type. */
const ALIASES: readonly { names: readonly string[]; types: readonly StudyType[] }[] = [
  { names: ['RNA-seq'], types: ['expression profiling by high throughput sequencing'] },
  { names: ['microarray', 'expression array'], types: ['expression profiling by array'] },
  {
    names: ['ChIP-seq', 'ATAC-seq', 'DNase-seq', 'CUT&RUN', 'CUT&Tag'],
    types: ['genome binding/occupancy profiling by high throughput sequencing'],
  },
  {
    names: ['ChIP-chip'],
    types: [
      'genome binding/occupancy profiling by array',
      'genome binding/occupancy profiling by genome tiling array',
    ],
  },
  {
    names: ['bisulfite-seq', 'WGBS', 'RRBS'],
    types: ['methylation profiling by high throughput sequencing'],
  },
  {
    names: ['methylation array', '450k', 'EPIC'],
    types: ['methylation profiling by array', 'methylation profiling by genome tiling array'],
  },
  {
    names: ['small RNA-seq', 'miRNA-seq'],
    types: ['non coding rna profiling by high throughput sequencing'],
  },
  { names: ['miRNA array'], types: ['non coding rna profiling by array'] },
  {
    names: ['proteomics'],
    types: ['protein profiling by mass spec', 'protein profiling by protein array'],
  },
];

/** A type name with its letter case, spaces, and hyphens set aside: `RNA-Seq`, `rna seq`, and `RNAseq` are one. */
function typeKey(name: string): string {
  return plainText(name).toLowerCase().replace(/[ -]/g, '');
}

const TYPES_BY_KEY: ReadonlyMap<string, readonly StudyType[]> = new Map([
  ...STUDY_TYPES.map((type) => [typeKey(type), [type]] as const),
  ...ALIASES.flatMap(({ names, types }) => names.map((name) => [typeKey(name), types] as const)),
]);

/** The GEO types a `study_type` stands for, any one of which matches. Fails with `unknown_study_type`. */
export function resolveStudyTypes(studyType: string): readonly StudyType[] {
  const types = TYPES_BY_KEY.get(typeKey(studyType));
  if (types) return types;
  const aliases = ALIASES.map(({ names, types }) => `${names.join(', ')} (${types.join(' or ')})`);
  throw validationError(
    `"${studyType}" is not a GEO study type. The types are: ${STUDY_TYPES.join('; ')}. These names also work: ${aliases.join('; ')}.`,
    { reason: 'unknown_study_type', allowed: [...STUDY_TYPES] },
  );
}

/**
 * The technology every one of `types` is measured with, for telling apart the samples of a study with several
 * types. `undefined` when the types differ in it or name another.
 */
export function commonTechnology(types: readonly StudyType[]): 'sequencing' | 'array' | undefined {
  if (types.length === 0) return;
  if (types.every((type) => type.endsWith(' high throughput sequencing'))) return 'sequencing';
  if (types.every((type) => type.endsWith(' array'))) return 'array';
  return;
}
