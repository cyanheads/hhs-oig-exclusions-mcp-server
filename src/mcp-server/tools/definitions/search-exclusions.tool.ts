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
import { activeRecord, editionFields, formatResult, localRead } from '../exclusion-schema.js';
import { privateInput } from '../private-input.js';

const dateGuidance =
  'Supply a valid calendar date in YYYY-MM-DD format (for example, 2026-02-28) or leave it blank.';
const optionalDate = z
  .union([
    z.string().regex(/^\s*$/u, dateGuidance).describe('Blank value to omit this date.'),
    z.iso.date(dateGuidance).describe('Calendar date in YYYY-MM-DD format.'),
  ])
  .optional();

const partyKind = z.enum(['entity', 'individual']).describe('Party type to include.');

export const searchExclusionsTool = tool('oig_search_exclusions', {
  description:
    'Browse active LEIE exclusions using combined filters for state, category, authority, party type, effective date, and the month OIG added a row. Redacted pages show entities and still count matching individuals. For identity checks, use oig_screen_name or oig_screen_identifier.',
  annotations: localRead,
  input: privateInput(
    {
      state: z
        .string()
        .optional()
        .describe(
          'Two-letter US postal abbreviation, including territories and military mail. Leave blank to include all states.',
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
          'Active exclusion code from oig_list_reference with topic exclusion_types, matched without regard to case.',
        ),
      kind: z
        .union([z.literal(''), partyKind])
        .optional()
        .describe('Restrict totals and visible rows to this party type.'),
      excluded_from: optionalDate.describe('Inclusive first effective date.'),
      excluded_through: optionalDate.describe('Inclusive last effective date.'),
      added_in: z
        .string()
        .regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/, 'Supply an action month in YYYY-MM format.')
        .optional()
        .describe(
          'OIG action month from mirror_status addition_months, in YYYY-MM format. A row’s effective date can be in a different month.',
        ),
      limit: z
        .number()
        .int()
        .positive()
        .default(25)
        .describe('Page size. Default 25; requests above 100 return 100.'),
      offset: z
        .number()
        .int()
        .nonnegative()
        .default(0)
        .describe('Zero-based offset among visible rows. Pass next_offset to continue.'),
      snapshot_id: z
        .string()
        .optional()
        .describe('Pass the preceding page’s snapshot_id to continue within the same edition.'),
    },
    'Use the documented discovery filters and pagination fields.',
  ),
  output: z.object({
    ...editionFields,
    entities_total: z.number().int().describe('Matching entities before pagination.'),
    individuals_total: z.number().int().describe('Matching individuals before pagination.'),
    offset: z.number().int().describe('Starting position of this page.'),
    limit: z.number().int().describe('Effective page size.'),
    has_more: z.boolean().describe('Whether another visible page exists.'),
    next_offset: z.number().int().nullable().describe('Next offset, or null at the end.'),
    exclusions: z
      .array(
        activeRecord
          .extend({
            category_matched_in: z
              .array(z.enum(['general', 'specialty']))
              .describe(
                'Source columns satisfying the category filter, or an empty array if no category was supplied.',
              ),
          })
          .describe('One visible active record.'),
      )
      .describe('Visible records ordered by effective date, newest first.'),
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
      when: 'The requested code is absent from this release.',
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
      .describe('Total visible rows across all pages in this redaction mode.'),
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
      excluded_from: input.excluded_from?.trim() || undefined,
      excluded_through: input.excluded_through?.trim() || undefined,
      snapshot_id: input.snapshot_id?.trim() || undefined,
    };
    const result = await readSnapshot((snapshot) =>
      searchExclusions(snapshot, filters, getServerConfig().redactPii),
    );
    ctx.enrich.total(result.entities_total + (result.pii_redacted ? 0 : result.individuals_total));
    return result;
  },
  format: formatResult,
});
