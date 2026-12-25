/**
 * @fileoverview Exact NPI, UPIN and exclusion-ID screening.
 * @module mcp-server/tools/definitions/screen-identifier
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../../config/server-config.js';
import { screenIdentifier } from '../../../services/leie/screen-identifier.js';
import { readSnapshot } from '../../../services/mirror/serving-mirror.js';
import { editionFields, formatResult, localRead, screeningRecords } from '../exclusion-schema.js';
import { privateInput } from '../private-input.js';

const identifierType = z.enum(['npi', 'upin', 'exclusion_id']).describe('Identifier scheme.');
const index = z
  .number()
  .int()
  .nonnegative()
  .describe('Original zero-based roster position. Defaults to the current input position.');
const unexpectedIdentifierFields = 'Supply only the identifier type, value, and optional index.';
const item = z
  .strictObject(
    {
      type: identifierType,
      value: z
        .string()
        .describe(
          '10-digit NPI with a valid CMS check digit, five- or six-character alphanumeric UPIN, or a 16-digit hexadecimal exclusion_id previously returned by screening or discovery.',
        ),
    },
    { error: unexpectedIdentifierFields },
  )
  .describe('One identifier to screen.');

export const screenIdentifierTool = tool('oig_screen_identifier', {
  description:
    'Screen exact NPIs, UPINs, or previously returned exclusion IDs against active LEIE rows and retained reinstatement supplements. Resubmit identifiers deferred beyond the first 100 unchanged. Most LEIE rows omit NPI and UPIN, so a not_found or reinstated NPI or UPIN lookup still warrants name screening with oig_screen_name; if a held exclusion ID stops resolving, rescreen by name with oig_screen_name.',
  annotations: localRead,
  input: privateInput(
    {
      identifiers: z
        .array(
          privateInput(
            { ...item.shape, index: index.optional() },
            unexpectedIdentifierFields,
          ).describe('One identifier to screen.'),
        )
        .min(1)
        .describe('Nonempty batch in caller order.'),
    },
    'Supply the identifiers array.',
  ),
  output: z.object({
    ...editionFields,
    results: z
      .array(
        z
          .object({
            index,
            identifier: z.string().describe('Normalized identifier.'),
            type: identifierType,
            status: z
              .enum(['invalid', 'listed', 'reinstated', 'not_found'])
              .describe(
                'listed takes precedence when active rows match, reinstated means only supplement rows match, not_found means neither matches, and invalid means the identifier has an invalid value.',
              ),
            exclusions: z.array(screeningRecords.active).describe('Every matching active row.'),
            reinstated: z
              .array(screeningRecords.reinstated)
              .describe('Matching reinstatement records.'),
            guidance: z.string().describe('Verification or recovery steps for this identifier.'),
          })
          .describe('One exact screening result.'),
      )
      .describe('Results in input order.'),
    deferred: z
      .array(item.extend({ index }).describe('Identifier beyond the batch limit.'))
      .describe('Inputs still to screen.'),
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
    return readSnapshot((snapshot) =>
      screenIdentifier(snapshot, input, getServerConfig().redactPii),
    );
  },
  format: formatResult,
});
