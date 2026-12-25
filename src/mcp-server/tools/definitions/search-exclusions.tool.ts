/**
 * @fileoverview Discover active LEIE entries by category, authority, date or geography.
 * @module mcp-server/tools/definitions/search-exclusions
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../../config/server-config.js';
import { searchExclusions } from '../../../services/leie/search-exclusions.js';
import { validState } from '../../../services/leie/state.js';
import { readSnapshot } from '../../../services/mirror/serving-mirror.js';
import { discoveryInput, optionalDate, optionalMonth } from '../discovery-input.js';
import {
  activeRecord,
  categoryMatch,
  editionFields,
  formatResult,
  groupsTotal,
  localRead,
} from '../exclusion-schema.js';
import { privateInput } from '../private-input.js';

export const searchExclusionsTool = tool('oig_search_exclusions', {
  description:
    'Browse active LEIE exclusions using combined filters or group counts by addition month and authority. Redacted row pages show entities and still count matching individuals. For identity checks, use oig_screen_name or oig_screen_identifier.',
  annotations: localRead,
  input: privateInput(
    {
      ...discoveryInput,
      group_by: z
        .array(z.enum(['added_in', 'exclusion_type']))
        .min(1, 'Supply at least one group_by key.')
        .optional()
        .describe(
          'Count by addition month, authority code, or both. Groups sort by the requested keys in order. Groups by added_in count only active rows that still match a month’s file, leaving out rows since reinstated, removed, or corrected.',
        ),
      category: z
        .string()
        .optional()
        .describe(
          'General or specialty label from oig_list_reference with topic categories, matched without regard to case. For a label longer than 20 characters, the first 20 characters with trailing spaces removed must equal a published label.',
        ),
      exclusion_type: z
        .string()
        .optional()
        .describe(
          'Published active code or unambiguous statutory citation, case-insensitive (1128b4, § 1128(b)(4), or 42 U.S.C. 1320a-7(b)(4)). See oig_list_reference with topic exclusion_types.',
        ),
      excluded_from: optionalDate.describe('Inclusive first effective date.'),
      excluded_through: optionalDate.describe('Inclusive last effective date.'),
      added_in: optionalMonth.describe(
        'OIG action month from mirror_status addition_months, in YYYY-MM format. Counts only active rows still matching that month’s file, omitting rows since reinstated, removed, or corrected; effective dates can fall in another month. Leave blank to omit.',
      ),
    },
    'Use the documented discovery filters and pagination fields.',
  ),
  output: z.object({
    ...editionFields,
    entities_total: z.number().int().describe('Matching entities before pagination.'),
    individuals_total: z.number().int().describe('Matching individuals before pagination.'),
    offset: z.number().int().describe('Starting position of this page.'),
    limit: z.number().int().describe('Effective page size.'),
    has_more: z.boolean().describe('Whether another page of visible rows or groups exists.'),
    next_offset: z.number().int().nullable().describe('Next offset, or null at the end.'),
    exclusions: z
      .array(
        activeRecord
          .extend({
            category_matched_in: categoryMatch,
          })
          .describe('One visible active record.'),
      )
      .describe('Visible records ordered by effective date, newest first. Empty when grouping.'),
    groups_total: groupsTotal,
    groups: z
      .array(
        z
          .object({
            added_in: z
              .string()
              .nullable()
              .optional()
              .describe('Selected addition month, or null for unattributed records.'),
            exclusion_type: z.string().optional().describe('Selected normalized authority code.'),
            entities: z.number().int().describe('Matching entities in the group.'),
            individuals: z.number().int().describe('Matching individuals in the group.'),
          })
          .describe('Counts for one active exclusion group.'),
      )
      .optional()
      .describe('Matching count groups, present when group_by is supplied.'),
    notice: z.string().describe('Coverage, redaction, pagination and verification guidance.'),
  }),
  errors: [
    {
      reason: 'mirror_not_ready',
      code: JsonRpcErrorCode.ServiceUnavailable,
      thrownBy: 'service',
      when: 'The mirror has no completed import.',
      recovery: 'Check oig_list_reference with topic mirror_status and retry after initialization.',
    },
    {
      reason: 'mirror_unavailable',
      code: JsonRpcErrorCode.DatabaseError,
      thrownBy: 'service',
      when: 'The published database cannot be read.',
      recovery: 'Retry later and contact the operator if the mirror remains unavailable.',
    },
    {
      reason: 'unknown_category',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'The requested category is absent from this release.',
      recovery: 'Use oig_list_reference with topic categories and select a published label.',
    },
    {
      reason: 'unknown_exclusion_type',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'The input does not resolve to a published code in the active release.',
      recovery: 'Use oig_list_reference with topic exclusion_types to inspect the available codes.',
    },
    {
      reason: 'snapshot_changed',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'The selected snapshot has been replaced.',
      recovery: 'Restart at offset zero without a snapshot ID.',
    },
    {
      reason: 'invalid_state',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The state filter is not a recognized US postal abbreviation.',
      recovery: 'Supply a valid two-letter US postal abbreviation or omit the state filter.',
    },
    {
      reason: 'invalid_date_range',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'The first effective date follows the last.',
      recovery: 'Supply an end date on or after the starting date.',
    },
    {
      reason: 'addition_month_unavailable',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'The snapshot has no addition supplement for the requested month.',
      recovery:
        'Use oig_list_reference with topic mirror_status and choose a month from addition_months.',
    },
  ],
  enrichment: {
    totalCount: z
      .number()
      .int()
      .describe(
        'Total visible rows across all pages, or all matching records across groups when grouping.',
      ),
  },
  enrichmentTrailer: { totalCount: { render: (totalCount) => JSON.stringify({ totalCount }) } },
  async handler(input, ctx) {
    const state = input.state?.trim().toUpperCase() || undefined;
    if (state !== undefined && !validState(state)) {
      throw ctx.fail(
        'invalid_state',
        'The state filter is not a recognized US postal abbreviation.',
      );
    }
    const filters = {
      ...input,
      added_in: input.added_in?.trim() || undefined,
      state,
      category: input.category?.trim() || undefined,
      exclusion_type: input.exclusion_type?.trim() || undefined,
      kind: input.kind || undefined,
      excluded_from: input.excluded_from?.trim() || undefined,
      excluded_through: input.excluded_through?.trim() || undefined,
      snapshot_id: input.snapshot_id?.trim() || undefined,
    };
    const result = await readSnapshot((snapshot) =>
      searchExclusions(snapshot, filters, getServerConfig().redactPii),
    );
    ctx.enrich.total(
      result.entities_total +
        (result.pii_redacted && result.groups === undefined ? 0 : result.individuals_total),
    );
    return result;
  },
  format: formatResult,
});
