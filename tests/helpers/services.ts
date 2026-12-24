/**
 * @fileoverview The server's real services, built anew for each test over whatever answers `fetch`.
 *
 * ```ts
 * const clock = useFakeClock();
 * const ncbi = useNcbi();
 * const services = useServices();
 *
 * it('…', async () => {
 *   ncbi.file(…);
 *   await clock.settle(services.matrices.locate('GSE1297', testContext()));
 * });
 * ```
 *
 * Call the three in this order. Every service is new, so nothing a test cached reaches the next one. The two slots
 * for large reads belong to the process, so after each test both have to be free: a test that leaves one taken fails.
 * @module tests/helpers/services
 */

import { afterEach, beforeEach } from 'vitest';
import type { ServerConfig } from '@/config/server-config.js';
import { createStagingService } from '@/services/canvas/staging-service.js';
import { createEntrezService } from '@/services/entrez/entrez-service.js';
import { createTableReader } from '@/services/files/table-reader.js';
import { createGeneService } from '@/services/genes/gene-service.js';
import { createPlatformAnnotationService } from '@/services/genes/platform-annotation-service.js';
import { createRecordService } from '@/services/geo/record-service.js';
import { createSampleSheetService } from '@/services/geo/sample-sheet-service.js';
import { createMatrixService } from '@/services/matrix/matrix-service.js';
import { largeReadSlot } from '@/services/ncbi/large-reads.js';
import { createNcbiHttp, type NcbiHttpClient } from '@/services/ncbi/ncbi-http.js';
import { createStaticListing } from '@/services/ncbi/static-listing.js';
import { type Services, setServices } from '@/services/services.js';
import { testContext } from './context.js';

/** Builds the services as `setup()` does, and registers them. */
export function buildServices(config: Partial<ServerConfig> = {}): Services & {
  http: NcbiHttpClient;
} {
  const http = createNcbiHttp({
    config: { clampLimits: true, dataframeDropEnabled: false, ...config },
  });
  const services = {
    entrez: createEntrezService(),
    genes: createGeneService(),
    http,
    listing: createStaticListing(),
    matrices: createMatrixService(),
    platforms: createPlatformAnnotationService(),
    records: createRecordService(),
    sheets: createSampleSheetService(),
    staging: createStagingService(),
    tables: createTableReader(),
  };
  setServices(services);
  return services;
}

/** Fails when fewer than `count` slots for large reads are free. */
export async function expectFreeLargeReads(count = 2): Promise<void> {
  const holder = new AbortController();
  const waiting = Array.from({ length: count }, () =>
    largeReadSlot(testContext({ signal: holder.signal })),
  );
  let free = 0;
  for (const slot of waiting) {
    slot.then(
      () => free++,
      () => undefined,
    );
  }
  for (let turns = 0; turns < 10; turns++) await new Promise((resolve) => setImmediate(resolve));
  const found = free;
  holder.abort();
  for (const slot of await Promise.allSettled(waiting)) {
    if (slot.status === 'fulfilled') slot.value[Symbol.dispose]();
  }
  if (found < count) throw new Error(`${count - found} slot(s) for large reads were left taken.`);
}

/** The services of the running test. `config` is the server's, without a key unless it names one. */
export function useServices(config: Partial<ServerConfig> = {}): Services {
  const services = {} as Services & { http: NcbiHttpClient };
  beforeEach(() => {
    Object.assign(services, buildServices(config));
  });
  afterEach(async () => {
    services.http.dispose();
    await expectFreeLargeReads();
  });
  return services;
}
