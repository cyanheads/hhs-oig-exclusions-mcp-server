/**
 * @fileoverview Validation shared by identifier screens and name corroboration.
 * @module services/leie/identifier
 */

import type { IdentifierType } from '../mirror/mirror-types.js';

/** Normalize casing and outer whitespace while preserving leading zeros. */
export function normalizeIdentifier(type: IdentifierType, raw: string): string {
  const value = raw.trim();
  switch (type) {
    case 'npi':
      return value;
    case 'upin':
      return value.toUpperCase();
    case 'exclusion_id':
      return value.toLowerCase();
  }
}

/** Validate an NPI with the CMS prefix included in the Luhn calculation. */
export function validNpi(value: string): boolean {
  if (!/^\d{10}$/.test(value) || value === '0000000000') return false;
  const digits = `80840${value}`;
  let sum = 0;
  for (let index = digits.length - 1; index >= 0; index--) {
    const digit = Number(digits[index]);
    const doubled = (digits.length - index) % 2 === 0 ? digit * 2 : digit;
    sum += doubled > 9 ? doubled - 9 : doubled;
  }
  return sum % 10 === 0;
}

/** Check the normalized value against its identifier namespace. */
export function validIdentifier(type: IdentifierType, value: string): boolean {
  if (/^0+$/.test(value)) return false;
  switch (type) {
    case 'npi':
      return validNpi(value);
    case 'upin':
      return /^[A-Z0-9]{5,6}$/.test(value);
    case 'exclusion_id':
      return /^[a-f0-9]{16}$/.test(value);
  }
}
