/**
 * @fileoverview Match individual and business names with evidence for each candidate.
 * @module mcp-server/tools/definitions/screen-name
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../../config/server-config.js';
import { screenName } from '../../../services/leie/screen-name.js';
import { readSnapshot } from '../../../services/mirror/serving-mirror.js';
import {
  activeRecord,
  editionFields,
  formatResult,
  localRead,
  reinstatement,
} from '../exclusion-schema.js';
import { privateInput } from '../private-input.js';

const location = {
  state: z.string().optional().describe('US postal abbreviation to corroborate.'),
  npi: z
    .string()
    .optional()
    .describe(
      '10-digit NPI with a valid CMS check digit. Use oig_screen_identifier for exact lookup.',
    ),
  match_mode: z
    .enum(['standard', 'prefix'])
    .optional()
    .describe(
      'Defaults to standard, which requires both whole names for an individual or a whole business name. Prefix requires at least one individual name prefix and full-detail mode.',
    ),
};
const index = z.number().int().describe('Original zero-based roster position.');
const unexpectedPartyFields = 'Supply only the documented fields for this party.';
const individual = z
  .strictObject({
    kind: z.literal('individual').describe('An individual clinician, employee, or other person.'),
    last_name: z.string().optional().describe('Whole last name at exclusion.'),
    first_name: z.string().optional().describe('Whole first name at exclusion.'),
    middle_name: z.string().optional().describe('Middle name to corroborate.'),
    birth_year: z.number().optional().describe('Four-digit birth year to corroborate.'),
    ...location,
  })
  .describe('Individual screening fields.');
const entity = z
  .strictObject({
    kind: z.literal('entity').describe('A business or organization.'),
    name: z.string().optional().describe('Business name at exclusion.'),
    ...location,
  })
  .describe('Business screening fields.');
const party = z
  .discriminatedUnion('kind', [individual, entity])
  .describe('Individual or organization to screen.');
const compared = z.enum(['match', 'mismatch', 'not_on_file', 'not_supplied']);
const hit = activeRecord
  .extend({
    match: z
      .object({
        mode: z.enum(['strict', 'fuzzy', 'prefix']).describe('How the name matched.'),
        similarity: z
          .object({
            last: z.number().optional().describe('Surname similarity for an individual.'),
            first: z.number().optional().describe('First-name similarity for an individual.'),
            name: z.number().optional().describe('Whole-name similarity for a business.'),
          })
          .optional()
          .describe('Jaro–Winkler similarity from 0 to 1, omitted for prefix matches.'),
        fields_matched: z
          .array(z.string())
          .describe('Name fields or tokens that produced the candidate.'),
        corroboration: z
          .object({
            middle_name: compared.optional().describe('Middle name comparison.'),
            birth_year: compared.optional().describe('Birth year comparison.'),
            state: compared.describe('State comparison.'),
            npi: compared.describe('NPI comparison.'),
          })
          .describe(
            'Agreement with supplied corroborators, which do not filter or rank candidates.',
          ),
      })
      .describe('Evidence for the name match.'),
  })
  .describe('One active-list candidate with match evidence.');
const resultFields = {
  index,
  query: party.describe('Normalized roster entry.'),
  notice: z.string().describe('Official verification or recovery guidance.'),
};

export const screenNameTool = tool('oig_screen_name', {
  description:
    'Screen the first 25 roster entries by individual or business name and resubmit any deferred entries. Review name-match evidence and separate reinstatement records, then verify candidates with OIG.',
  annotations: localRead,
  input: privateInput(
    {
      parties: z
        .array(
          z
            .discriminatedUnion('kind', [
              privateInput(individual.shape, unexpectedPartyFields).describe(
                'Individual screening fields.',
              ),
              privateInput(entity.shape, unexpectedPartyFields).describe(
                'Business screening fields.',
              ),
            ])
            .describe('Individual or organization to screen.'),
        )
        .min(1)
        .describe('Roster in screening order. Use separate entries for aliases and former names.'),
    },
    'Supply the parties array.',
  ),
  output: z.object({
    ...editionFields,
    results: z
      .array(
        z
          .discriminatedUnion('status', [
            z
              .object({
                ...resultFields,
                status: z.literal('refused').describe('This roster entry could not be screened.'),
                reason: z.string().describe('Per-entry refusal reason.'),
              })
              .describe('Refused input with recovery guidance.'),
            z
              .object({
                ...resultFields,
                status: z.literal('screened').describe('Screening completed for this entry.'),
                total: z
                  .number()
                  .int()
                  .describe('Matching active rows before capping fuzzy or prefix matches.'),
                hits: z.array(hit).describe('Active candidates, strongest first.'),
                fuzzy_capped: z.boolean().describe('More than ten fuzzy candidates matched.'),
                prefix_capped: z
                  .boolean()
                  .optional()
                  .describe(
                    'Whether more than ten prefix candidates matched, present only in prefix mode.',
                  ),
                reinstated: z
                  .array(reinstatement)
                  .describe('Strict matches in retained reinstatement supplements.'),
              })
              .describe('Completed name screen.'),
          ])
          .describe('Screening outcome for a roster entry.'),
      )
      .describe('Results in input order.'),
    deferred: z
      .array(
        z
          .discriminatedUnion('kind', [
            individual.extend({ index }).describe('Deferred individual.'),
            entity.extend({ index }).describe('Deferred entity.'),
          ])
          .describe('Unprocessed roster entry with its original position.'),
      )
      .describe('Remaining parties to resubmit.'),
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
  ],
  handler(input) {
    return readSnapshot((snapshot) => screenName(snapshot, input, getServerConfig().redactPii));
  },
  format: formatResult,
});
