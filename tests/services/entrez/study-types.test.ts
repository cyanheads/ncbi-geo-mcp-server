/**
 * @fileoverview Tests for the study types GEO has, the assay names that stand for them, and the technology they share.
 * @module tests/services/entrez/study-types.test
 */

import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { commonTechnology, resolveStudyTypes } from '@/services/entrez/study-types.js';

const RNA_SEQ = 'expression profiling by high throughput sequencing';
const BINDING_SEQ = 'genome binding/occupancy profiling by high throughput sequencing';
const BISULFITE_SEQ = 'methylation profiling by high throughput sequencing';
const METHYLATION_ARRAYS = [
  'methylation profiling by array',
  'methylation profiling by genome tiling array',
];

describe('resolveStudyTypes', () => {
  it.each([
    ['RNA-seq', [RNA_SEQ]],
    ['microarray', ['expression profiling by array']],
    ['expression array', ['expression profiling by array']],
    ['ChIP-seq', [BINDING_SEQ]],
    ['ATAC-seq', [BINDING_SEQ]],
    ['DNase-seq', [BINDING_SEQ]],
    ['CUT&RUN', [BINDING_SEQ]],
    ['CUT&Tag', [BINDING_SEQ]],
    [
      'ChIP-chip',
      [
        'genome binding/occupancy profiling by array',
        'genome binding/occupancy profiling by genome tiling array',
      ],
    ],
    ['bisulfite-seq', [BISULFITE_SEQ]],
    ['WGBS', [BISULFITE_SEQ]],
    ['RRBS', [BISULFITE_SEQ]],
    ['methylation array', METHYLATION_ARRAYS],
    ['450k', METHYLATION_ARRAYS],
    ['EPIC', METHYLATION_ARRAYS],
    ['small RNA-seq', ['non coding rna profiling by high throughput sequencing']],
    ['miRNA-seq', ['non coding rna profiling by high throughput sequencing']],
    ['miRNA array', ['non coding rna profiling by array']],
    ['proteomics', ['protein profiling by mass spec', 'protein profiling by protein array']],
  ])('reads %s as GEO types', (name, types) => {
    expect(resolveStudyTypes(name)).toEqual(types);
  });

  it.each([
    ['another letter case', 'RNA-SEQ'],
    ['no hyphen', 'RNAseq'],
    ['a space for the hyphen', 'rna seq'],
    ['an en dash', 'RNA–seq'],
    ['a hyphen that does not break', 'RNA‑Seq'],
    ['spaces around it', '  RNA-seq\t'],
    ['GEO’s spelling on its site', 'Expression profiling by high throughput sequencing'],
    ['a hyphen GEO does not write', 'expression profiling by high-throughput sequencing'],
  ])('reads a type name with %s', (_, typed) => {
    expect(resolveStudyTypes(typed)).toEqual([RNA_SEQ]);
  });

  it.each(['Genome binding/occupancy profiling by SNP array', 'Third-party reanalysis', 'Other'])(
    'takes GEO’s own type %s',
    (type) => {
      expect(resolveStudyTypes(type)).toEqual([type.toLowerCase().replace('-', ' ')]);
    },
  );

  it('refuses a name GEO has no type for, and lists every name that works', () => {
    let failure: McpError | undefined;
    try {
      resolveStudyTypes('scRNA-seq');
    } catch (error) {
      failure = error as McpError;
    }
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unknown_study_type' },
    });
    const allowed = failure?.data?.allowed as string[];
    expect(allowed).toHaveLength(27);
    for (const type of [...allowed, 'RNA-seq', 'CUT&Tag', 'EPIC', 'proteomics']) {
      expect(failure?.message).toContain(type);
    }
    expect(failure?.message).toContain('"scRNA-seq" is not a GEO study type.');
  });

  it.each(['', '   ', 'constructor', '__proto__', 'expression profiling'])(
    'does not guess at %j',
    (typed) => {
      expect(() => resolveStudyTypes(typed)).toThrow('is not a GEO study type');
    },
  );
});

describe('commonTechnology', () => {
  it.each([
    ['sequencing', 'RNA-seq'],
    ['sequencing', 'WGBS'],
    ['array', 'microarray'],
    ['array', 'ChIP-chip'],
    ['array', 'EPIC'],
    ['array', 'snp genotyping by snp array'],
    ['array', 'protein profiling by protein array'],
    [undefined, 'proteomics'],
    [undefined, 'other'],
    [undefined, 'third party reanalysis'],
    [undefined, 'expression profiling by SAGE'],
    [undefined, 'expression profiling by RT-PCR'],
  ])('is %s for %s', (technology, name) => {
    expect(commonTechnology(resolveStudyTypes(name))).toBe(technology);
  });

  it('is nothing for types measured in different ways, and for no types', () => {
    expect(
      commonTechnology([...resolveStudyTypes('RNA-seq'), ...resolveStudyTypes('microarray')]),
    ).toBeUndefined();
    expect(commonTechnology([])).toBeUndefined();
  });
});
