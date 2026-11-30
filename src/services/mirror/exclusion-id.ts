/** @fileoverview LEIE exclusion group identifiers. */
import { createHash } from 'node:crypto';

type ExclusionFields = readonly [string, string, string, string, string, string];

function normalize(fields: ExclusionFields): string[] {
  return fields.map((field) => field.trim().replace(/\s+/g, ' '));
}

/** Hash the six source fields in record-layout order, preserving source spelling. */
export function exclusionId(fields: ExclusionFields): string {
  return createHash('sha256')
    .update(normalize(fields).join('|'), 'utf8')
    .digest('hex')
    .slice(0, 16);
}

/** Internal attribution key with unambiguous field boundaries and no stored source fields. */
export function exclusionGroupKey(fields: ExclusionFields): string {
  return createHash('sha256')
    .update(JSON.stringify(normalize(fields)), 'utf8')
    .digest('hex');
}
