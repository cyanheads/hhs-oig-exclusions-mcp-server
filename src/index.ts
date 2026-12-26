#!/usr/bin/env node
/**
 * @fileoverview Serves read-only HHS OIG exclusion screening over MCP.
 * @module index
 */
import './config/screening-privacy.js';

import { createApp } from '@cyanheads/mcp-ts-core';
import { sanitization } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from './config/server-config.js';
import { listReferenceTool } from './mcp-server/tools/definitions/list-reference.tool.js';
import { screenIdentifierTool } from './mcp-server/tools/definitions/screen-identifier.tool.js';
import { screenNameTool } from './mcp-server/tools/definitions/screen-name.tool.js';
import { searchExclusionsTool } from './mcp-server/tools/definitions/search-exclusions.tool.js';
import { searchReinstatementsTool } from './mcp-server/tools/definitions/search-reinstatements.tool.js';
import { scheduleRefresh } from './services/mirror/scheduled-refresh.js';
import { closeServingMirror } from './services/mirror/serving-mirror.js';

/**
 * Redact screening inputs and LEIE records by their containers plus distinctive field names. The
 * framework matches a name as the ending of any word in a key, so generic leaves such as `name`,
 * `value`, `state`, or `address` would also blank `toolName`, `applicationName`, and listener
 * addresses in every log record.
 */
sanitization.setSensitiveFields([
  'parties',
  'identifiers',
  'results',
  'deferred',
  'exclusions',
  'hits',
  'reinstated',
  'reinstatements',
  'npi_listings',
  'last_name',
  'first_name',
  'middle_name',
  'birth_year',
  'npi',
  'upin',
  'exclusion_id',
  'dob',
]);
let stopRefresh: (() => Promise<void>) | undefined;

await createApp({
  name: 'hhs-oig-exclusions-mcp-server',
  title: 'hhs-oig-exclusions-mcp-server',
  instructions:
    'Screen whole names, using separate entries for personal aliases and former names, with oig_screen_name or screen exact identifiers with oig_screen_identifier. Review list_as_of and actions_through, and verify candidates by SSN or EIN at https://exclusions.oig.hhs.gov/ while keeping both identifiers out of tool calls. Clearance requires official verification beyond a candidate or empty result, and oig_list_reference covers verification guidance, LEIE coverage, and mirror status while oig_search_exclusions browses active exclusions and oig_search_reinstatements browses retained reinstatement supplements.',
  tools: [
    screenNameTool,
    screenIdentifierTool,
    searchExclusionsTool,
    searchReinstatementsTool,
    listReferenceTool,
  ],
  skills: 'skills',
  sessionMode: 'stateless',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  async setup(core) {
    // Parse OIG_* settings now so an invalid value stops startup instead of the first tool call.
    getServerConfig();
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
