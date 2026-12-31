/**
 * @fileoverview Tests for the downloads behind one matrix that no call of the tool shows on its own: which files are read, and how often.
 * @module tests/tools/matrix-file.test
 */

import { describe, expect, it } from 'vitest';
import { planRows } from '@/mcp-server/tools/gene-rows.js';
import { readDefinitions, readMatrixFile } from '@/mcp-server/tools/matrix-file.js';
import type { Gap, MatrixRef } from '@/services/ncbi/types.js';
import { useCanvas } from '../helpers/canvas.js';
import { testContext } from '../helpers/context.js';
import { HUMAN_TABLE_PATH, serveNoAnnotation } from '../helpers/expression-data.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { fixtureText, gz, lines } from '../helpers/fixtures.js';
import { countPath } from '../helpers/geo-answers.js';
import { useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';
import { MATRIX_PATH, matrixRefOf, matrixText, sampleOf } from '../helpers/staged-data.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

const GSMS = ['GSM1', 'GSM2'];
const samples = GSMS.map((gsm) => sampleOf(gsm));

/** Reads a matrix for the rows with these IDs, or whole when there are none. */
async function read(
  ref: MatrixRef,
  features: string[],
  request: Partial<Parameters<typeof readMatrixFile>[3]> = {},
) {
  const gaps: Gap[] = [];
  const ctx = testContext();
  const work = async () => {
    const plan = await planRows(ref, { genes: [], features }, new Map(), gaps, ctx);
    const asked = { isWhole: features.length === 0, needsTotals: false, ...request };
    return await readMatrixFile(ref, samples, plan, asked, gaps, ctx);
  };
  return { reading: await clock.settle(work()), gaps };
}

describe('a file that has outgrown the limit since its header was read', () => {
  it('is too large, which is not a gap', async () => {
    serveNoAnnotation(ncbi, 'GPL570');
    ncbi.missing('platforms/GPLnnn/GPL570/soft/GPL570_family.soft.gz');
    ncbi.viewer({ acc: 'GPL570' }, '^PLATFORM = GPL570\n');
    ncbi.file(MATRIX_PATH, gz(matrixText(GSMS, ['p1', 1, 2])), {
      headers: { 'content-length': String(301 * 1024 * 1024) },
    });
    const { reading, gaps } = await read(matrixRefOf(GSMS), ['p1']);
    expect(reading).toMatchObject({ status: 'too_large' });
    expect(reading).not.toHaveProperty('failure');
    expect(gaps).toEqual([]);
    // Asking again would not make it smaller.
    expect(ncbi.requests('static').filter(({ path }) => path === MATRIX_PATH)).toHaveLength(1);
  });
});

describe('column definitions', () => {
  it('are none without a sample, and nothing is asked', async () => {
    expect(await readDefinitions([], [], testContext())).toBeUndefined();
    expect(ncbi.requests()).toEqual([]);
  });
});

describe("NCBI's raw counts", () => {
  useCanvas();
  const path = countPath('GSE1', 'raw_counts');
  const { platform: _, ...ref } = matrixRefOf(GSMS, {
    source: 'ncbi_counts',
    valueType: 'raw_count',
    url: `https://ftp.ncbi.nlm.nih.gov/geo/${path}`,
  });
  const serve = () => {
    ncbi.file(HUMAN_TABLE_PATH, gz(fixtureText('genes/human-gene-table.tsv')));
    ncbi.file(path, gz(lines('GeneID\tGSM1\tGSM2', '2064\t30\t45', '7157\t100\t0')));
  };
  const downloads = () => ncbi.requests('static').filter((request) => request.path === path);

  it('give rows and library sizes in one download', async () => {
    serve();
    const { reading } = await read(ref, ['7157'], { needsTotals: true, rawCounts: ref });
    expect(reading).toEqual({
      read: expect.objectContaining({ rows: new Map([['7157', [100, 0]]]) }),
      columnTotals: new Map([
        ['GSM1', 130],
        ['GSM2', 45],
      ]),
    });
    expect(downloads()).toHaveLength(1);
  });

  it('are read once for the sizes and once for the rows when loaded whole', async () => {
    serve();
    const target = await services.staging.open(undefined, testContext());
    const { reading, gaps } = await read(ref, [], { needsTotals: true, rawCounts: ref, target });
    expect(reading).not.toHaveProperty('read');
    expect(target.tables.map(({ name, rows }) => [name, rows])).toEqual([
      ['gse1_raw_count_wide', 2],
      ['gse1_raw_count', 4],
      ['gse1_totals', 2],
    ]);
    expect(gaps).toEqual([]);
    expect(downloads()).toHaveLength(2);
  });
});
