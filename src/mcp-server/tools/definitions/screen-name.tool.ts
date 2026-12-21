/**
 * @fileoverview Match individual and business names with evidence for each candidate.
 * @module mcp-server/tools/definitions/screen-name
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../../config/server-config.js';
import { screenName } from '../../../services/leie/screen-name.js';
import { readSnapshot } from '../../../services/mirror/serving-mirror.js';
import { editionFields, formatResult, localRead, screeningRecords } from '../exclusion-schema.js';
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
const index = z
  .number()
  .int()
  .nonnegative()
  .describe('Original zero-based roster position. Defaults to the current input position.');
const offset = z
  .number()
  .int()
  .nonnegative()
  .describe(
    'Position among fuzzy or prefix candidates. Use next_offset to continue on the same snapshot.',
  );
const continuationFields = { index: index.optional(), offset: offset.optional() };
const unexpectedPartyFields = 'Supply only the documented fields for this party.';
const individual = z
  .strictObject({
    kind: z.literal('individual').describe('An individual clinician, employee, or other person.'),
    last_name: z.string().optional().describe('Whole last name at exclusion.'),
    first_name: z
      .string()
      .optional()
      .describe('First name at exclusion, which may include additional given names.'),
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
const rosterQuery = z
  .discriminatedUnion('kind', [individual, entity])
  .meta({ id: 'rosterQuery', description: 'Normalized roster entry.' });
const compared = z.enum(['match', 'mismatch', 'not_on_file', 'not_supplied']);
const corroboration = z
  .object({
    middle_name: z
      .enum([...compared.options, 'initial_match'])
      .optional()
      .describe(
        'Middle name comparison. initial_match marks an initial agreeing with a full middle name.',
      ),
    birth_year: compared.optional().describe('Birth year comparison.'),
    state: compared.describe('State comparison.'),
    npi: compared.describe('NPI comparison.'),
  })
  .describe('Agreement with supplied corroborators, which do not filter or rank candidates.');
const hit = screeningRecords.active
  .extend({
    match: z
      .object({
        mode: z.enum(['strict', 'fuzzy', 'prefix']).describe('How the name matched.'),
        similarity: z
          .object({
            last: z.number().optional().describe('Surname similarity for an individual.'),
            first: z
              .number()
              .optional()
              .describe(
                'Given-name similarity. given_name_split uses the lower component score for full names. An agreeing middle initial or first_name_leading uses only the leading first-name score. first_name_from_middle scores against MIDNAME.',
              ),
            name: z.number().optional().describe('Whole-name similarity for a business.'),
          })
          .optional()
          .describe('Jaro–Winkler similarity from 0 to 1, omitted for prefix matches.'),
        fields_matched: z
          .array(z.string())
          .describe(
            'Name fields or tokens that produced the candidate. given_name_split compares the supplied given names with FIRSTNAME and MIDNAME, allowing a middle initial on either side. first_name_leading matches the leading given name when normalized MIDNAME is empty. first_name_from_middle marks a MIDNAME match when FIRSTNAME is an initial. first_name_part marks an exact multi-character token in a multi-word FIRSTNAME with a qualifying surname in standard active screening. name_truncated marks a business name that fills OIG’s 30-character field and begins the supplied name, including equivalent spellings of legal designations.',
          ),
        corroboration,
      })
      .describe('Evidence for the name match.'),
  })
  .describe('One active-list candidate with match evidence.');
const resultFields = {
  index,
  query: rosterQuery,
  notice: z.string().describe('Official verification or recovery guidance.'),
};

export const screenNameTool = tool('oig_screen_name', {
  description:
    'Screen the first 25 roster entries by individual or business name and resubmit any deferred entries unchanged. Use next_offset as the party offset to continue reviewing non-strict candidates. Review match evidence and separate reinstatements, then verify candidates with OIG.',
  annotations: localRead,
  input: privateInput(
    {
      parties: z
        .array(
          z
            .discriminatedUnion('kind', [
              privateInput(
                { ...individual.shape, ...continuationFields },
                unexpectedPartyFields,
              ).describe('Individual screening fields.'),
              privateInput(
                { ...entity.shape, ...continuationFields },
                unexpectedPartyFields,
              ).describe('Business screening fields.'),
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
                fuzzy_capped: z.boolean().describe('More fuzzy candidates follow this page.'),
                prefix_capped: z
                  .boolean()
                  .optional()
                  .describe(
                    'Whether more prefix candidates follow this page, present only in prefix mode.',
                  ),
                next_offset: offset
                  .nullable()
                  .describe(
                    'Offset for the next page of non-strict candidates, or null when exhausted.',
                  ),
                reinstated: z
                  .array(
                    screeningRecords.reinstated
                      .extend({ corroboration })
                      .describe('One strict reinstatement match with corroboration.'),
                  )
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
            individual
              .extend({ index, offset: offset.optional() })
              .describe('Deferred individual.'),
            entity.extend({ index, offset: offset.optional() }).describe('Deferred entity.'),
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
