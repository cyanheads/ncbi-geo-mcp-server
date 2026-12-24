/**
 * @fileoverview Tests for reading the groups GEO's curators assigned, from a DataSet file.
 * @module tests/services/geo/curated-groups.test
 */

import { describe, expect, it } from 'vitest';
import { readCuratedGroups } from '@/services/geo/curated-groups.js';
import { outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText, gz } from '../../helpers/fixtures.js';
import { useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();

const PATH = 'datasets/GDSnnn/GDS810/soft/GDS810.soft.gz';
const file = fixtureText('curated/GDS810.soft.txt');
const read = () => clock.settle(outcome(readCuratedGroups('GDS810', testContext())));

describe('readCuratedGroups', () => {
  it('reads each group with its kind, its value, and its samples', async () => {
    ncbi.file(PATH, gz(file), { chunkBytes: 90 });
    const groups = (await read()) as Awaited<ReturnType<typeof readCuratedGroups>>;
    expect(groups.map(({ type, value, gsms }) => [type, value, gsms.length])).toEqual([
      ['disease state', 'control', 9],
      ['disease state', 'incipient AD', 7],
      ['disease state', 'moderate AD', 8],
      ['disease state', 'severe AD', 7],
    ]);
    expect(groups[3]?.gsms.slice(0, 2)).toEqual(['GSM21203', 'GSM21206']);
  });

  it('has none for a DataSet without groups', async () => {
    ncbi.file(PATH, gz('^DATABASE = Geo\n^DATASET = GDS810\n!dataset_table_begin\n'));
    expect(await read()).toEqual([]);
  });

  it('fails on a file that ends before its table, after reading it three times', async () => {
    ncbi.file(PATH, gz(file.slice(0, file.indexOf('^SUBSET = GDS810_3'))));
    expect(await read()).toMatchObject({
      message: "NCBI's file server stopped sending before its answer was complete.",
    });
    expect(ncbi.requests()).toHaveLength(3);
  });

  it.each([
    ['a page of another kind', '<html>Maintenance</html>'],
    ['a group without a value', file.replace('!subset_description = control\n', '')],
  ])('fails on %s', async (_case, text) => {
    ncbi.file(PATH, gz(text));
    expect(await read()).toMatchObject({
      message: "NCBI's file server sent an answer this server does not recognize.",
    });
  });

  it('says which DataSet has no file', async () => {
    ncbi.missing(PATH);
    expect(await read()).toMatchObject({
      message: "NCBI's file server has no file for GDS810.",
      data: { reason: 'upstream_unavailable' },
    });
  });
});
