/**
 * @fileoverview Tests for the limit on a matrix whose header states no row count, which shows only while it loads. The limit is lowered here, since 40 million values take too long for a test.
 * @module tests/services/canvas/matrix-stage-limit.test
 */

import { expect, it, vi } from 'vitest';
import { useCanvas } from '../../helpers/canvas.js';
import { outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { gz } from '../../helpers/fixtures.js';
import { useNcbi } from '../../helpers/ncbi-router.js';
import { useServices } from '../../helpers/services.js';
import { MATRIX_PATH, matrixRefOf, matrixText, sampleOf } from '../../helpers/staged-data.js';

vi.mock('@/services/ncbi/limits.js', async (load) => ({
  ...(await load<typeof import('@/services/ncbi/limits.js')>()),
  MAX_STAGED_VALUES: 6,
}));

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();
const canvas = useCanvas();

const GSMS = ['GSM1', 'GSM2'];

it('stops the load past the limit, says so without a count, and leaves no table', async () => {
  const ctx = testContext();
  const target = await services.staging.open(undefined, ctx);
  const load = () => {
    const selection = { samples: GSMS.map((gsm) => sampleOf(gsm)) };
    return services.staging.matrix(matrixRefOf(GSMS), selection, new Map(), target, ctx);
  };

  ncbi.file(
    MATRIX_PATH,
    gz(matrixText(GSMS, ['p1', 1, 2], ['p2', 3, 4], ['p3', 5, 6], ['p4', 7, 8])),
  );
  const refused = await clock.settle(outcome(load()));
  expect(refused).toMatchObject({
    data: { reason: 'stage_too_large', samples: 2 },
    message: expect.stringContaining('more than 6 values for 2 samples'),
  });
  expect(refused).not.toHaveProperty('data.values');
  expect(target.tables).toEqual([]);
  expect(await canvas.names(target)).toEqual([]);

  ncbi.file(MATRIX_PATH, gz(matrixText(GSMS, ['p1', 1, 2], ['p2', 3, 4], ['p3', 5, 6])));
  await clock.settle(load());
  expect(target.tables[0]).toMatchObject({ name: 'gse1_gpl570_wide', rows: 3 });
});
