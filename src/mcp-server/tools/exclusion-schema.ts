/**
 * @fileoverview Shared LEIE projections for screening and discovery.
 * @module mcp-server/tools/exclusion-schema
 */
import { z } from '@cyanheads/mcp-ts-core';

export const editionFields = {
  list_as_of: z.string().describe('Publication date of the active file.'),
  actions_through: z.string().describe('Last date of the action month on the OIG download page.'),
  snapshot_id: z.string().describe('Edition identifier for consistent pagination.'),
  pii_redacted: z.boolean().describe('Whether personal details were withheld.'),
  freshness_notice: z
    .string()
    .optional()
    .describe('Coverage warning when a refresh failed or the next release is overdue.'),
};

export const reinstatementCoverage = z
  .object({
    from: z.string().describe('Earliest retained reinstatement supplement month (YYYY-MM).'),
    through: z.string().describe('Latest retained reinstatement supplement month (YYYY-MM).'),
  })
  .describe(
    'First and last supplement months searched for reinstatements. A reinstatement published before the first month is not in this mirror.',
  );

export const authority = z
  .object({
    code: z.string().describe('Exclusion code as published.'),
    status: z
      .enum(['documented', 'interpreted', 'unknown'])
      .describe('Basis for decoding the code.'),
    source_url: z.string().describe('Source for the code or interpretation.'),
    statute: z.string().optional().describe('Statutory authority when identified.'),
    description: z.string().optional().describe('Meaning of the published code.'),
    statutory_period: z
      .string()
      .optional()
      .describe('Statutory baseline, independent of the individual action.'),
    scope: z.string().optional().describe('Programs subject to the authority.'),
  })
  .describe('Exclusion authority and provenance.');

const identity = {
  exclusion_id: z
    .string()
    .describe(
      'Exclusion ID that can identify multiple rows and can change after a source correction.',
    ),
  name: z.string().describe('Name published by OIG.'),
  kind: z.enum(['individual', 'entity']).describe('Type of excluded party.'),
  exclusion_type: authority,
  exclusion_date: z.string().describe('Published effective date.'),
};

const profile = {
  general: z.string().describe('General provider category at exclusion.'),
  specialty: z.string().optional().describe('Published specialty label.'),
  npi: z.string().optional().describe('National Provider Identifier on file.'),
  upin: z.string().optional().describe('Legacy Unique Physician Identification Number on file.'),
  birth_year: z.number().int().optional().describe('Published year of birth.'),
  state: z.string().optional().describe('State or territory on file.'),
  city: z.string().optional().describe('City on file when visible.'),
  dob: z.string().optional().describe('Birth date available in full-detail mode.'),
  address: z.string().optional().describe('Street address available in full-detail mode.'),
  zip: z.string().optional().describe('Postal code available in full-detail mode.'),
};

/** Count the items addressed by a grouped page's offset. */
export const groupsTotal = z
  .number()
  .int()
  .nonnegative()
  .optional()
  .describe('Matching groups before pagination, present only when group_by is supplied.');

/** Source columns used to match a category on a discovery row. */
export const categoryMatch = z
  .array(z.enum(['general', 'specialty']))
  .describe(
    'Source columns satisfying the category filter, or an empty array if no category was supplied.',
  );

export const activeRecord = z
  .object({
    ...identity,
    added_in: z
      .string()
      .optional()
      .describe(
        'OIG action month from a retained exclusion supplement, when the active row can be attributed unambiguously.',
      ),
    ...profile,
    waiver: z
      .object({
        date: z.string().optional().describe('Published waiver date.'),
        state: z.string().optional().describe('Waiver state on file.'),
      })
      .nullable()
      .describe(
        'Waiver evidence subject to the OIG letter, or null when the row gives no waiver evidence.',
      ),
    future_effective: z
      .boolean()
      .describe('Whether the published effective date is still in the future.'),
  })
  .describe('Record on the active LEIE.');

export const reinstatement = z
  .object({
    ...identity,
    ...profile,
    reinstatement_date: z
      .string()
      .describe('Effective reinstatement date supplied in the supplement.'),
    supplement_month: z.string().describe('Month of the supplement containing this record.'),
    source_url: z.string().describe('Link to the published reinstatement supplement.'),
  })
  .describe('Reinstatement evidence from a retained OIG supplement.');

const screeningAuthority = authority.meta({ ...authority.meta(), id: 'exclusionAuthority' });

/** Reuse the authority definition in schemas that advertise both active and reinstated records. */
export const screeningRecords = {
  active: activeRecord
    .extend({ exclusion_type: screeningAuthority })
    .meta({ ...activeRecord.meta() }),
  reinstated: reinstatement
    .extend({ exclusion_type: screeningAuthority })
    .meta({ ...reinstatement.meta() }),
};

export const localRead = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Both MCP result surfaces carry the same projected data, including heterogeneous roster rows. */
export function formatResult(result: object) {
  return [{ type: 'text' as const, text: JSON.stringify(result) }];
}
