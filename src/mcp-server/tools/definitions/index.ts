/**
 * @fileoverview The tools this server registers, in the order clients list them.
 * @module mcp-server/tools/definitions
 */

import { disabledTool } from '@cyanheads/mcp-ts-core';
import { getToolSwitches } from '@/config/server-config.js';
import { dataframeDescribeTool } from './dataframe-describe.tool.js';
import { dataframeDropTool } from './dataframe-drop.tool.js';
import { dataframeQueryTool } from './dataframe-query.tool.js';
import { getExpressionTool } from './get-expression.tool.js';
import { getSamplesTool } from './get-samples.tool.js';
import { getStudyTool } from './get-study.tool.js';
import { listFilesTool } from './list-files.tool.js';
import { readFileTool } from './read-file.tool.js';
import { searchSamplesTool } from './search-samples.tool.js';
import { searchStudiesTool } from './search-studies.tool.js';

const { canvasEnabled } = getToolSwitches();

const dataframeTools = [dataframeDescribeTool, dataframeQueryTool, dataframeDropTool];

export const toolDefinitions = [
  searchStudiesTool,
  searchSamplesTool,
  getStudyTool,
  getSamplesTool,
  getExpressionTool,
  listFilesTool,
  readFileTool,
  ...(canvasEnabled
    ? dataframeTools
    : dataframeTools.map((each) =>
        disabledTool(each, {
          reason: 'SQL tables are turned off in this deployment.',
          hint: 'CANVAS_PROVIDER_TYPE=duckdb',
        }),
      )),
];
