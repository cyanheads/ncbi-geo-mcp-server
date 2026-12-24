/**
 * @fileoverview Everything the server logs while a test runs, for asserting on what must never be in it.
 *
 * ```ts
 * const log = useCapturedLog();
 * // …
 * expect(log.text()).toContain('HTTP status');
 * expect(log.text()).not.toContain(KEY);
 * ```
 *
 * The records are taken before the logger's own redaction, with every nested field they carry.
 * @module tests/helpers/captured-log
 */

import { inspect } from 'node:util';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, vi } from 'vitest';

const LEVELS = ['debug', 'info', 'notice', 'warning', 'error', 'crit', 'alert', 'emerg'] as const;

export interface CapturedLog {
  /** How many records there are. A test that forbids something in the log checks first that the log has any. */
  count(): number;
  /** All records, messages and fields. */
  text(): string;
}

/** Any value as text, with nothing in it cut short. */
export function wholeText(value: unknown): string {
  return inspect(value, {
    depth: 12,
    maxArrayLength: null,
    maxStringLength: null,
    showHidden: true,
  });
}

/** Records the process's log around every test of the file, or of the `describe` it is called in. */
export function useCapturedLog(): CapturedLog {
  let records: string[] = [];

  beforeEach(() => {
    records = [];
    for (const level of LEVELS) {
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        records.push(`${level} ${wholeText(args)}`);
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  return {
    count: () => records.length,
    text: () => records.join('\n'),
  };
}
