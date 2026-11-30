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

/** Uppercase letter and digit tokens separated by single spaces, before any field rule. */
function nameTokens(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/['‘’ʼ]/g, '')
    .replace(/[a-z]/g, (letter) => letter.toUpperCase())
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

function stripTrailing(tokens: string[], trailing: Set<string>): string[] {
  while (trailing.has(tokens.at(-1) ?? '')) tokens.pop();
  return tokens;
}

function stripArticle(tokens: string[]): string[] {
  return tokens[0] === 'THE' && tokens.slice(1).some((token) => !designations.has(token))
    ? tokens.slice(1)
    : tokens;
}

/** Entity tokens with designations retained for source-width comparisons. */
export function entityNameTokens(value: string): string {
  return stripArticle(nameTokens(value).split(' ')).join(' ');
}

/** Normalize one name in isolation. The input remains available for source display. */
export function normalizeName(value: string, field: keyof typeof widths): string {
  const tokens = stripTrailing(
    nameTokens(value).split(' '),
    field === 'entity' ? designations : suffixes,
  );
  return (field === 'entity' ? stripArticle(tokens) : tokens)
    .join(' ')
    .slice(0, widths[field])
    .trimEnd();
}

/** Apply FIRSTNAME and MIDNAME widths after splitting a caller's combined given names. */
export function splitGivenName(value: string): { first: string; middle: string } | undefined {
  const [first, ...middle] = stripTrailing(nameTokens(value).split(' '), suffixes);
  if (!first || !middle.length) return undefined;
  return {
    first: first.slice(0, widths.first),
    middle: middle.join(' ').slice(0, widths.middle).trimEnd(),
  };
}

/**
 * Whether a published business name fills OIG's 30-character field, so the source may have cut a
 * longer legal name short. OIG cuts the field before any punctuation is removed.
 */
export function fillsEntityField(publishedName: string): boolean {
  return publishedName.length >= widths.entity;
}
