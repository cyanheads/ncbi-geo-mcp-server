/**
 * @fileoverview Tests for reading NCBI's human gene table, over a cut copy with its columns and oddities.
 * @module tests/services/genes/human-gene-table.test
 */

import { describe, expect, it } from 'vitest';
import type { GeneRef } from '@/services/ncbi/types.js';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText, gz } from '../../helpers/fixtures.js';
import { brokenOff, useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

const FILE = 'rnaseq_counts/annot/Human.GRCh38.p13.annot.tsv.gz';
const table = fixtureText('genes/human-gene-table.tsv');

const read = () => clock.settle(outcome(services.genes.humanTable(testContext())));
const symbols = (genes: GeneRef[] = []) => genes.map(({ symbol }) => symbol);

describe('humanTable', () => {
  it('finds a gene by its ID, its symbol, a synonym, and its Ensembl ID', async () => {
    ncbi.file(FILE, gz(table));
    const { byId, byName, byEnsembl } = await clock.settle(
      services.genes.humanTable(testContext()),
    );
    const tp53 = {
      taxId: 9606,
      geneId: '7157',
      symbol: 'TP53',
      description: 'tumor protein p53',
      synonyms: ['BCC7', 'BMFS5', 'LFS1', 'P53', 'TRP53'],
      ensemblIds: ['ENSG00000141510'],
    };
    expect(byId.size).toBe(14);
    expect(byId.get('7157')).toEqual(tp53);
    expect(byName.get('tp53')).toEqual([tp53]);
    expect(byName.get('lfs1')).toEqual([tp53]);
    expect(byEnsembl.get('ENSG00000141510')).toEqual([tp53]);
  });

  it('keeps every gene that shares a name', async () => {
    ncbi.file(FILE, gz(table));
    const { byName } = await clock.settle(services.genes.humanTable(testContext()));
    expect(symbols(byName.get('nap1')).sort()).toEqual([
      'CXCL8',
      'NAP1L1',
      'NAPSA',
      'NCKAP1',
      'TAB3',
    ]);
    expect(symbols(byName.get('cap1')).sort()).toEqual(['CAP1', 'PRSS8', 'TRAF3']);
  });

  it('leaves absent what the table does not say', async () => {
    ncbi.file(FILE, gz(table));
    const { byId, byEnsembl, byName } = await clock.settle(
      services.genes.humanTable(testContext()),
    );
    expect(byId.get('653635')).toMatchObject({ symbol: 'WASH7P', ensemblIds: [] });
    expect(byId.get('100287102')).toMatchObject({ symbol: 'DDX11L1', synonyms: [] });
    expect(byEnsembl.has('')).toBe(false);
    expect(byName.has('')).toBe(false);
  });

  it("dates the table by GEO's own day, which the time in GMT can be ahead of", async () => {
    ncbi.file(FILE, gz(table), { modified: 'Tue, 12 Jul 2022 02:15:00 GMT' });
    expect(await read()).toMatchObject({ date: '2022-07-11' });
  });

  it('downloads the table once a week', async () => {
    ncbi.file(FILE, gz(table));
    const ctx = testContext();
    const first = await clock.settle(services.genes.humanTable(ctx));
    expect(await clock.settle(services.genes.humanTable(laterCall(ctx)))).toBe(first);
    expect(ncbi.requests()).toHaveLength(1);
    await clock.advance(7 * 24 * 60 * 60 * 1000);
    await read();
    expect(ncbi.requests()).toHaveLength(2);
  });

  it('downloads it again when it breaks off, and never indexes a part of it', async () => {
    const whole = gz(table);
    ncbi.file(FILE, [brokenOff(whole.subarray(0, 900)), whole.subarray(0, 900), whole]);
    expect(await read()).toMatchObject({ byId: expect.objectContaining({ size: 14 }) });
    expect(ncbi.requests()).toHaveLength(3);
  });

  it.each([
    ['is another table', 'ID\tName\n7157\tTP53\n'],
    ['has a row that is no gene', table.replace('\n7157\t', '\nTP53\t')],
    ['has no genes', `${table.split('\n')[0]}\n`],
    ['is empty', ''],
  ])('fails when the file %s', async (_what, content) => {
    ncbi.file(FILE, gz(content));
    expect(await read()).toMatchObject({
      data: { reason: 'upstream_unavailable', host: 'ftp.ncbi.nlm.nih.gov' },
    });
  });

  it('fails when the file is gone', async () => {
    ncbi.missing(FILE);
    expect(await read()).toMatchObject({
      data: { reason: 'upstream_unavailable' },
      message: expect.stringContaining('no longer has the human gene table'),
    });
  });
});
