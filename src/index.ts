#!/usr/bin/env node
/**
 * @fileoverview ncbi-geo-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { echoTool } from './mcp-server/tools/definitions/echo.tool.js';

await createApp({
  name: 'ncbi-geo-mcp-server',
  title: 'ncbi-geo-mcp-server',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  tools: [echoTool],
  resources: [],
  prompts: [],
});
