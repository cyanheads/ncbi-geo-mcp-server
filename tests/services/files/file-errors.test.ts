/**
 * @fileoverview Tests for the error of a file that cannot be read however often it is asked for.
 * @module tests/services/files/file-errors.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { expect, it } from 'vitest';
import { fileFailure } from '@/services/files/file-errors.js';

it.each(['unsupported_format', 'too_large', 'failed'] as const)(
  'says %s as a fault of the request, with its sentence and cause',
  (outcome) => {
    const cause = new Error('bad zip');
    const error = fileFailure(outcome, 'The workbook is damaged.', cause);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: 'The workbook is damaged.',
      data: { reason: outcome },
      cause,
    });
  },
);

it('says that a file is not there as not found', () => {
  expect(fileFailure('not_found', 'GEO has no such file.')).toMatchObject({
    code: JsonRpcErrorCode.NotFound,
    data: { reason: 'not_found' },
  });
});
