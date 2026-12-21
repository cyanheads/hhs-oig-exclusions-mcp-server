/** @fileoverview Browse retained OIG reinstatement supplements by month and effective date. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../../config/server-config.js';
import { searchReinstatements } from '../../../services/leie/search-reinstatements.js';
import { validState } from '../../../services/leie/state.js';
import { readSnapshot } from '../../../services/mirror/serving-mirror.js';
import { discoveryInput, optionalDate, optionalMonth } from '../discovery-input.js';
import {
  categoryMatch,
  editionFields,
  formatResult,
  groupsTotal,
  localRead,
  reinstatement,
} from '../exclusion-schema.js';
import { privateInput } from '../private-input.js';

export const searchReinstatementsTool = tool('oig_search_reinstatements', {
  title: 'Search OIG reinstatements',
  description:
    'Browse retained OIG reinstatements using combined filters or group counts by supplement month and authority. Redacted row pages show entities and still count matching individuals. Verify identity and current eligibility with OIG.',
  annotations: localRead,
  input: privateInput(
    {
      ...discoveryInput,
      group_by: z
        .array(z.enum(['supplement_month', 'exclusion_type']))
        .min(1, 'Supply at least one group_by key.')
        .optional()
        .describe(
          'Count by supplement month, authority code, or both. Groups sort by the requested keys in order.',
        ),
      supplement_month: optionalMonth.describe(
        'Source month from mirror_status supplement_months, in YYYY-MM format. This can differ from the effective reinstatement month. Leave blank to omit.',
      ),
      reinstated_from: optionalDate.describe('Inclusive first effective reinstatement date.'),
      reinstated_through: optionalDate.describe('Inclusive last effective reinstatement date.'),
      category: z
        .string()
        .optional()
        .describe(
          'General or specialty label from oig_list_reference with topic categories and dataset reinstatements, matched without regard to case. For labels longer than 20 characters, the first 20 characters with trailing spaces removed must equal a published label.',
        ),
      exclusion_type: z
        .string()
        .optional()
        .describe(
          'Published retained code or unambiguous statutory citation, case-insensitive (1128b4, § 1128(b)(4), or 42 U.S.C. 1320a-7(b)(4)). See oig_list_reference with topic exclusion_types and dataset reinstatements.',
        ),
    },
    'Use the documented reinstatement filters and pagination fields.',
  ),
  output: z.object({
    ...editionFields,
    entities_total: z.number().int().describe('Matching entity rows before pagination.'),
    individuals_total: z.number().int().describe('Matching individual rows before pagination.'),
    offset: z.number().int().describe('Starting position of this page.'),
    limit: z.number().int().describe('Effective page size.'),
    has_more: z.boolean().describe('Whether another page of visible rows or groups exists.'),
    next_offset: z.number().int().nullable().describe('Next offset, or null at the end.'),
    reinstatements: z
      .array(
        reinstatement
          .extend({ category_matched_in: categoryMatch })
          .describe('One published reinstatement with category filter evidence.'),
      )
      .describe(
        'Visible records ordered by effective reinstatement date, newest first. Empty when grouping.',
      ),
    groups_total: groupsTotal,
    groups: z
      .array(
        z
          .object({
            supplement_month: z.string().optional().describe('Selected publication month.'),
            exclusion_type: z.string().optional().describe('Selected normalized authority code.'),
            entities: z.number().int().describe('Matching entities in the group.'),
            individuals: z.number().int().describe('Matching individuals in the group.'),
          })
          .describe('Counts for one retained reinstatement group.'),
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
      reason: 'supplement_month_unavailable',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'The snapshot has no reinstatement supplement for the requested month.',
      recovery:
        'Use oig_list_reference with topic mirror_status and choose a month from supplement_months.',
    },
    {
      reason: 'unknown_category',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'The requested category is absent from retained reinstatement supplements.',
      recovery:
        'Use oig_list_reference with topic categories and dataset reinstatements to select a published label.',
    },
    {
      reason: 'unknown_exclusion_type',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'The input does not resolve to a published code in the retained reinstatement supplements.',
      recovery:
        'Use oig_list_reference with topic exclusion_types and dataset reinstatements to inspect available codes and citations.',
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
      when: 'The first effective reinstatement date follows the last.',
      recovery: 'Supply an end date on or after the starting date.',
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
      state,
      category: input.category?.trim() || undefined,
      exclusion_type: input.exclusion_type?.trim() || undefined,
      kind: input.kind || undefined,
      supplement_month: input.supplement_month?.trim() || undefined,
      reinstated_from: input.reinstated_from?.trim() || undefined,
      reinstated_through: input.reinstated_through?.trim() || undefined,
      snapshot_id: input.snapshot_id?.trim() || undefined,
    };
    const result = await readSnapshot((snapshot) =>
      searchReinstatements(snapshot, filters, getServerConfig().redactPii),
    );
    ctx.enrich.total(
      result.entities_total +
        (result.pii_redacted && result.groups === undefined ? 0 : result.individuals_total),
    );
    return result;
  },
  format: formatResult,
});
