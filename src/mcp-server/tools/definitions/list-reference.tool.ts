/**
 * @fileoverview Explain LEIE authorities, category labels, verification and source coverage.
 * @module mcp-server/tools/definitions/list-reference
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../../config/server-config.js';
import { listReference } from '../../../services/leie/list-reference.js';
import { servingMirror } from '../../../services/mirror/serving-mirror.js';
import { authority, editionFields, formatResult, localRead } from '../exclusion-schema.js';
import { privateInput } from '../private-input.js';

const topic = z
  .enum([
    'exclusion_types',
    'categories',
    'reinstatement_and_waiver',
    'screening_guidance',
    'mirror_status',
  ])
  .describe(
    'Choose exclusion_types for authority codes, categories for discovery labels and counts, reinstatement_and_waiver for action and waiver scope, screening_guidance for identity verification, or mirror_status for readiness and coverage.',
  );
const sources = z.array(z.string()).describe('Official sources for this topic.');
const supplement = z
  .object({
    month: z.string().describe('Action month.'),
    url: z.string().describe('Official CSV download.'),
  })
  .describe('One retained supplement file.');
const countedSupplement = supplement
  .extend({ row_count: z.number().int().describe('Distinct supplement rows.') })
  .describe('Retained supplement and size.');

export const listReferenceTool = tool('oig_list_reference', {
  description:
    'Read LEIE exclusion codes, provider categories, reinstatement and waiver guidance, screening instructions, or local mirror status. Check mirror_status for readiness and publication dates.',
  annotations: localRead,
  input: privateInput(
    {
      topic,
      category_prefix: z
        .string()
        .optional()
        .describe(
          'For categories, match the beginning of a label regardless of case. Blank values are ignored and other topics ignore this filter.',
        ),
      category_query: z
        .string()
        .optional()
        .describe(
          'For categories, match this literal text anywhere in the label regardless of case. Both category filters must match when supplied. Blank values are ignored and other topics ignore this filter.',
        ),
      dataset: z
        .enum(['active', 'reinstatements'])
        .optional()
        .describe(
          'For categories and exclusion_types, select the active list (default) or retained reinstatement supplements. Other topics ignore this selector.',
        ),
    },
    'Supply a supported reference topic and only documented filters.',
  ),
  output: z.object({
    ...editionFields,
    list_as_of: editionFields.list_as_of
      .optional()
      .describe('Active file publication date, absent before the first import.'),
    actions_through: editionFields.actions_through
      .optional()
      .describe('Last date of the action month, absent before the first import.'),
    snapshot_id: editionFields.snapshot_id
      .optional()
      .describe('Edition identifier, absent before the first import.'),
    topic,
    exclusion_types: z
      .array(authority)
      .optional()
      .describe(
        'Known authorities and unrecognized active-list codes by default, or the codes present in retained reinstatement supplements.',
      ),
    categories: z
      .array(
        z
          .object({
            column: z.enum(['general', 'specialty']).describe('Published source column.'),
            label: z.string().describe('Exact OIG category label.'),
            row_count: z.number().int().describe('Rows with this label in the selected dataset.'),
          })
          .describe('One source label and its row count.'),
      )
      .optional()
      .describe('Category counts in the selected dataset.'),
    reinstatement_and_waiver: z
      .object({
        reinstatement: z.string().describe('How reinstatements are recorded.'),
        waiver: z.string().describe('Interpretation of waiver scope.'),
        source_urls: sources,
        supplement_months: z
          .array(supplement)
          .optional()
          .describe('Retained reinstatement supplement files in this snapshot.'),
      })
      .optional()
      .describe('How to interpret reinstatements and waivers.'),
    screening_guidance: z
      .object({
        verification: z.string().describe('OIG identity verification procedure.'),
        cadence: z.string().describe('Recommended screening interval.'),
        names: z.string().describe('Guidance on former names and aliases.'),
        coverage: z.string().describe('Limits of the OIG list.'),
        source_urls: sources,
      })
      .optional()
      .describe('Official screening guidance.'),
    mirror_status: z
      .object({
        ready: z.boolean().describe('A complete snapshot is available.'),
        publication_cadence: z.string().describe('OIG publication frequency.'),
        source_urls: sources,
        last_attempt_at: z.string().optional().describe('Latest refresh attempt time.'),
        last_success_at: z.string().optional().describe('Latest successful source check.'),
        last_outcome: z
          .enum(['success', 'failed'])
          .optional()
          .describe('Outcome of the last attempt.'),
        last_failure_reason: z.string().optional().describe('Sanitized failure reason.'),
        active_raw_count: z
          .number()
          .int()
          .optional()
          .describe('Source rows before exact deduplication.'),
        active_row_count: z.number().int().optional().describe('Distinct active rows.'),
        reinstatement_row_count: z
          .number()
          .int()
          .optional()
          .describe('Reinstatement records in retained files.'),
        supplement_months: z
          .array(countedSupplement)
          .optional()
          .describe('Reinstatement coverage by month.'),
        addition_months: z
          .array(countedSupplement)
          .optional()
          .describe(
            'Addition supplement coverage by action month. Counts include records since removed from the active list.',
          ),
      })
      .optional()
      .describe('Local readiness, coverage, and last source check.'),
  }),
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe('Recovery guidance when category filters match no labels.'),
  },
  enrichmentTrailer: { notice: { render: (notice) => JSON.stringify({ notice }) } },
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
  ],
  async handler(input, ctx) {
    const store = await servingMirror();
    const redacted = getServerConfig().redactPii;
    const reference =
      store.withSnapshot((snapshot) => listReference(input, snapshot, redacted)) ??
      listReference(input, undefined, redacted, new Date(), store.getStatus().refreshStatus);
    if (!('notice' in reference) || typeof reference.notice !== 'string') return reference;
    const { notice, ...result } = reference;
    ctx.enrich.notice(notice);
    return result;
  },
  format: formatResult,
});
