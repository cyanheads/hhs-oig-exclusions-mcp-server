/** @fileoverview LEIE exclusion group identifiers. */
import { createHash } from 'node:crypto';

/** Hash the six source fields in record-layout order, preserving source spelling. */
export function exclusionId(
  fields: readonly [string, string, string, string, string, string],
): string {
  const normalized = fields.map((field) => field.trim().replace(/\s+/g, ' ')).join('|');
  return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}
