#!/usr/bin/env node
/**
 * @fileoverview Serves read-only HHS OIG exclusion screening over MCP.
 * @module index
 */
import './config/screening-privacy.js';

import { createApp } from '@cyanheads/mcp-ts-core';
import { sanitization } from '@cyanheads/mcp-ts-core/utils';
import { listReferenceTool } from './mcp-server/tools/definitions/list-reference.tool.js';
import { screenIdentifierTool } from './mcp-server/tools/definitions/screen-identifier.tool.js';
import { screenNameTool } from './mcp-server/tools/definitions/screen-name.tool.js';
import { searchExclusionsTool } from './mcp-server/tools/definitions/search-exclusions.tool.js';
import { scheduleRefresh } from './services/mirror/scheduled-refresh.js';
import { closeServingMirror } from './services/mirror/serving-mirror.js';

sanitization.setSensitiveFields([
  'parties',
  'identifiers',
  'query',
  'last_name',
  'first_name',
  'middle_name',
  'name',
  'birth_year',
  'state',
  'value',
  'npi',
  'upin',
  'exclusion_id',
  'dob',
  'address',
  'city',
  'zip',
]);
let stopRefresh: (() => Promise<void>) | undefined;

await createApp({
  name: 'hhs-oig-exclusions-mcp-server',
  title: 'hhs-oig-exclusions-mcp-server',
  instructions:
    'Screen whole names, including aliases and former names in separate entries, with oig_screen_name or screen exact identifiers with oig_screen_identifier. Review list_as_of and actions_through, and verify candidates by SSN or EIN at https://exclusions.oig.hhs.gov/ while keeping both identifiers out of tool calls. Clearance requires official verification beyond a candidate or empty result, and oig_list_reference covers verification guidance, LEIE coverage, and mirror status while oig_search_exclusions supports discovery.',
  tools: [screenNameTool, screenIdentifierTool, searchExclusionsTool, listReferenceTool],
  sessionMode: 'stateless',
  async setup(core) {
    if (core.config.mcpTransportType === 'http') stopRefresh = await scheduleRefresh();
  },
  async teardown() {
    try {
      await stopRefresh?.();
    } finally {
      await closeServingMirror();
    }
  },
});
