/**
 * @fileoverview Tests for the server's environment variables: defaults, accepted spellings, and what a bad value says.
 * @module tests/config/server-config.test
 */

import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NAMES = [
  'NCBI_API_KEY',
  'NCBI_ADMIN_EMAIL',
  'NCBIGEO_CLAMP_LIMITS',
  'NCBIGEO_DATAFRAME_DROP_ENABLED',
  'CANVAS_PROVIDER_TYPE',
] as const;

type Env = Partial<Record<(typeof NAMES)[number], string | undefined>>;

/** The module as a fresh process loads it, since it reads its configuration once. */
async function load(env: Env = {}) {
  for (const name of NAMES) vi.stubEnv(name, env[name]);
  vi.resetModules();
  return await import('@/config/server-config.js');
}

async function failure(env: Env): Promise<McpError> {
  const { getServerConfig } = await load(env);
  try {
    getServerConfig();
  } catch (error) {
    return error as McpError;
  }
  throw new Error('The configuration was accepted.');
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getServerConfig', () => {
  it('needs nothing set', async () => {
    const { getServerConfig } = await load();
    expect(getServerConfig()).toEqual({ clampLimits: true, dataframeDropEnabled: false });
  });

  it('reads a blank value and an unfilled placeholder as unset', async () => {
    const { getServerConfig } = await load({
      NCBI_API_KEY: '',
      // What a bundle host passes on for an option its user left blank.
      NCBI_ADMIN_EMAIL: `$${'{user_config.NCBI_ADMIN_EMAIL}'}`,
      NCBIGEO_CLAMP_LIMITS: '',
    });
    expect(getServerConfig()).toEqual({ clampLimits: true, dataframeDropEnabled: false });
  });

  it('trims a key and an address pasted with spaces around them', async () => {
    const { getServerConfig } = await load({
      NCBI_API_KEY: ' abc123DEF456 \n',
      NCBI_ADMIN_EMAIL: ' admin@example.org ',
    });
    expect(getServerConfig()).toMatchObject({
      ncbiApiKey: 'abc123DEF456',
      ncbiAdminEmail: 'admin@example.org',
    });
  });

  it.each([
    ['false', false],
    ['0', false],
    ['off', false],
    ['NO', false],
    ['true', true],
    ['1', true],
  ])('reads NCBIGEO_CLAMP_LIMITS=%s as %s', async (value, expected) => {
    const { getServerConfig } = await load({ NCBIGEO_CLAMP_LIMITS: value });
    expect(getServerConfig().clampLimits).toBe(expected);
  });

  it('refuses a key with other characters, naming the variable and not the value', async () => {
    const error = await failure({ NCBI_API_KEY: 'abc123&email=x' });
    expect(error.code).toBe(JsonRpcErrorCode.ConfigurationError);
    expect(error.message).toContain('NCBI_API_KEY');
    expect(JSON.stringify([error.message, error.data])).not.toContain('abc123');
  });

  it('refuses an address that is none, naming the variable and not the value', async () => {
    const error = await failure({ NCBI_ADMIN_EMAIL: 'someone at example.org' });
    expect(error.message).toContain('NCBI_ADMIN_EMAIL');
    expect(JSON.stringify([error.message, error.data])).not.toContain('example.org');
  });

  it('names every bad switch at once', async () => {
    const error = await failure({
      NCBIGEO_CLAMP_LIMITS: 'maybe',
      NCBIGEO_DATAFRAME_DROP_ENABLED: 'sometimes',
    });
    expect(error.message).toContain('NCBIGEO_CLAMP_LIMITS');
    expect(error.message).toContain('NCBIGEO_DATAFRAME_DROP_ENABLED');
  });
});

describe('getToolSwitches', () => {
  it('reads every switch', async () => {
    const { getToolSwitches } = await load({
      NCBIGEO_CLAMP_LIMITS: 'false',
      NCBIGEO_DATAFRAME_DROP_ENABLED: 'true',
      CANVAS_PROVIDER_TYPE: 'none',
    });
    expect(getToolSwitches()).toEqual({
      canvasEnabled: false,
      clampLimits: false,
      dataframeDropEnabled: true,
    });
  });

  it.each([
    [undefined, true],
    ['', true],
    ['duckdb', true],
    ['none', false],
  ])('reads CANVAS_PROVIDER_TYPE=%s as SQL tables on: %s', async (value, expected) => {
    const { getToolSwitches } = await load({ CANVAS_PROVIDER_TYPE: value });
    expect(getToolSwitches().canvasEnabled).toBe(expected);
  });

  it('takes the default for a bad value, which getServerConfig then refuses', async () => {
    const env = {
      NCBIGEO_CLAMP_LIMITS: 'maybe',
      NCBIGEO_DATAFRAME_DROP_ENABLED: 'maybe',
      CANVAS_PROVIDER_TYPE: 'maybe',
    };
    const { getToolSwitches, getServerConfig } = await load(env);
    expect(getToolSwitches()).toEqual({
      canvasEnabled: true,
      clampLimits: true,
      dataframeDropEnabled: false,
    });
    expect(getServerConfig).toThrow('NCBIGEO_CLAMP_LIMITS');
  });

  it('does not fail over another variable', async () => {
    const { getToolSwitches } = await load({ NCBI_API_KEY: 'not a key' });
    expect(getToolSwitches()).toEqual({
      canvasEnabled: true,
      clampLimits: true,
      dataframeDropEnabled: false,
    });
  });
});
