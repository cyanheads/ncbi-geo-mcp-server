/**
 * @fileoverview Server-specific environment variables.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const clampLimits = z
  .stringbool()
  .default(true)
  .describe(
    'Serve a count over its cap at the cap and say so. "false" advertises each cap as the maximum and rejects anything larger.',
  );

const dataframeDropEnabled = z
  .stringbool()
  .default(false)
  .describe('Register ncbigeo_dataframe_drop.');

const ServerConfigSchema = z.object({
  ncbiApiKey: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]+$/, 'Expected letters and digits only.')
    .optional()
    .describe('NCBI API key. Raises the E-utilities and Datasets request rates.'),
  ncbiAdminEmail: z
    .string()
    .trim()
    .pipe(z.email())
    .optional()
    .describe('Contact address sent to E-utilities as "email". None is sent without it.'),
  clampLimits,
  dataframeDropEnabled,
});

export type ServerConfig = z.infer<typeof ServerConfigSchema>;

let serverConfig: ServerConfig | undefined;

/** The whole configuration. Called from `setup()`, where a bad value ends in the startup banner. */
export function getServerConfig(): ServerConfig {
  serverConfig ??= parseEnvConfig(ServerConfigSchema, {
    ncbiApiKey: 'NCBI_API_KEY',
    ncbiAdminEmail: 'NCBI_ADMIN_EMAIL',
    clampLimits: 'NCBIGEO_CLAMP_LIMITS',
    dataframeDropEnabled: 'NCBIGEO_DATAFRAME_DROP_ENABLED',
  });
  return serverConfig;
}

const ToolSwitchesSchema = z.object({
  // The framework's own variable, which has no default of "duckdb" there: the entry point sets it after the tools load.
  canvasEnabled: z
    .enum(['none', 'duckdb'])
    .catch('duckdb')
    .transform((provider) => provider !== 'none'),
  clampLimits: clampLimits.catch(true),
  dataframeDropEnabled: dataframeDropEnabled.catch(false),
});

export type ToolSwitches = z.infer<typeof ToolSwitchesSchema>;

/**
 * The variables that shape the tool list, for reading while tool modules load. A bad value reads as the default
 * here, since throwing during an import would skip the startup banner; {@link getServerConfig} rejects it, and the
 * framework does for `CANVAS_PROVIDER_TYPE`.
 */
export function getToolSwitches(): ToolSwitches {
  return parseEnvConfig(ToolSwitchesSchema, {
    canvasEnabled: 'CANVAS_PROVIDER_TYPE',
    clampLimits: 'NCBIGEO_CLAMP_LIMITS',
    dataframeDropEnabled: 'NCBIGEO_DATAFRAME_DROP_ENABLED',
  });
}
