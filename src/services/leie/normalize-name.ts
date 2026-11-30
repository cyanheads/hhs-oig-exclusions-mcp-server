/**
 * @fileoverview LEIE field-width and comparison normalization.
 * @module services/leie/normalize-name
 */

const suffixes = new Set(['JR', 'SR', 'II', 'III', 'IV']);
const designations = new Set([
  'INC',
  'LLC',
  'CORP',
  'CORPORATION',
  'PC',
  'CO',
  'LTD',
  'PA',
  'PLLC',
  'LLP',
]);
const widths = { last: 20, first: 15, middle: 15, entity: 30 } as const;

/** Normalize one name in isolation. The input remains available for source display. */
export function normalizeName(value: string, field: keyof typeof widths): string {
  const tokens = value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/['‘’ʼ]/g, '')
    .replace(/[a-z]/g, (letter) => letter.toUpperCase())
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .split(' ');
  const trailing = field === 'entity' ? designations : suffixes;
  while (trailing.has(tokens.at(-1) ?? '')) tokens.pop();
  return tokens.join(' ').slice(0, widths[field]).trimEnd();
}
