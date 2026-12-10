/** @fileoverview Shared input fields for the LEIE discovery tools. */
import { z } from '@cyanheads/mcp-ts-core';

const dateGuidance =
  'Supply a valid calendar date in YYYY-MM-DD format (for example, 2026-02-28) or leave it blank.';
export const optionalDate = z
  .union([
    z.string().regex(/^\s*$/u, dateGuidance).describe('Blank value to omit this date.'),
    z.iso.date(dateGuidance).describe('Calendar date in YYYY-MM-DD format.'),
  ])
  .optional();

export const optionalMonth = z
  .string()
  .regex(
    /^\s*(?:(?!0000)\d{4}-(0[1-9]|1[0-2]))?\s*$/u,
    'Supply an action month in YYYY-MM format or leave it blank.',
  )
  .optional();

export const discoveryInput = {
  state: z
    .string()
    .optional()
    .describe(
      'Two-letter US postal abbreviation, including territories and military mail. Leave blank to include all states.',
    ),
  kind: z
    .union([z.literal(''), z.enum(['entity', 'individual']).describe('Party type to include.')])
    .optional()
    .describe('Restrict totals and visible rows to this party type.'),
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
    .describe('Zero-based offset among visible rows or groups. Pass next_offset to continue.'),
  snapshot_id: z
    .string()
    .optional()
    .describe('Pass the preceding page’s snapshot_id to continue within the same edition.'),
};
