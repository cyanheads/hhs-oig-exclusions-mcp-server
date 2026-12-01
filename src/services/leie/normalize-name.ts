/**
 * @fileoverview LEIE field-width and comparison normalization.
 * @module services/leie/normalize-name
 */

const suffixes = new Set(['JR', 'SR', 'II', 'III', 'IV']);
const abbreviatedDesignations = new Set(['PC', 'PA', 'LLC', 'LLP', 'PLLC', 'LP']);
const designations = new Set([
  'INC',
  'CORP',
  'CORPORATION',
  'CO',
  'LTD',
  ...abbreviatedDesignations,
]);
const maxDesignationLetters = Math.max(
  ...Array.from(abbreviatedDesignations, (name) => name.length),
);
const widths = { last: 20, first: 15, middle: 15, entity: 30 } as const;

function foldName(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/['‘’ʼ]/g, '')
    .replace(/[a-z]/g, (letter) => letter.toUpperCase());
}

/** Uppercase letter and digit tokens separated by single spaces, before any field rule. */
function nameTokens(value: string): string {
  return foldName(value)
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

function stripGenerationalSuffixes(tokens: string[]): string[] {
  while (suffixes.has(tokens.at(-1) ?? '')) tokens.pop();
  return tokens;
}

function entityNameStart(tokens: readonly string[], end: number): number {
  return tokens[0] === 'THE' && end > 1 ? 1 : 0;
}

/** Entity tokens with designations retained for source-width comparisons. */
export function entityNameTokens(value: string): string {
  return normalizedEntity(value, true);
}

function trailingDesignation(tokens: readonly string[], end: number) {
  const last = tokens[end - 1];
  if (!last) return;
  if (designations.has(last)) return { start: end - 1, name: last };
  let letters = '';
  let designation: { start: number; name: string } | undefined;
  for (let start = end - 1; start >= Math.max(0, end - maxDesignationLetters); start--) {
    const letter = tokens[start];
    if (letter?.length !== 1) break;
    letters = letter + letters;
    if (abbreviatedDesignations.has(letters)) designation = { start, name: letters };
  }
  return designation;
}

function entityNameEnd(tokens: readonly string[]): number {
  let end = tokens.length;
  for (
    let suffix = trailingDesignation(tokens, end);
    suffix;
    suffix = trailingDesignation(tokens, end)
  ) {
    end = suffix.start;
  }
  return end;
}

function normalizedEntity(value: string, keepDesignations: boolean): string {
  let tokens: string[] = foldName(value).match(/[A-Z0-9]+|&/g) ?? [];
  let end = entityNameEnd(tokens);
  let start = entityNameStart(tokens, end);
  const hasName = tokens.some(
    (token, index) => index >= start && index < end && token !== '&' && token !== 'AND',
  );
  if (hasName) {
    // One character keeps the comparison key within the original field width.
    tokens = tokens.map((token) => (token === 'AND' ? '&' : token));
  } else if (tokens.includes('&')) {
    // Keep a literal AND name and refuse punctuation with no name after suffix stripping.
    tokens = tokens.filter((token) => token !== '&');
    end = entityNameEnd(tokens);
    start = entityNameStart(tokens, end);
  }
  return tokens.slice(start, keepDesignations ? undefined : end).join(' ');
}

/** The other spelling of a complete legal designation at a published field boundary. */
export function alternateEntityPrefix(published: string): string | undefined {
  const tokens = published.split(' ');
  const suffix = trailingDesignation(tokens, tokens.length);
  if (!suffix || !abbreviatedDesignations.has(suffix.name)) return;
  const form = suffix.start === tokens.length - 1 ? [...suffix.name].join(' ') : suffix.name;
  return [...tokens.slice(0, suffix.start), form].join(' ');
}

/** Complete recognized designations that could extend a multi-letter source-width fragment. */
export function* completeEntityPrefixes(published: string): Iterable<string> {
  const tokens = published.split(' ');
  const last = tokens.at(-1) ?? '';
  const fragments = [{ start: tokens.length - 1, letters: last }];
  if (last.length === 1) {
    let letters = last;
    for (
      let start = tokens.length - 2;
      start > 0 && letters.length < maxDesignationLetters;
      start--
    ) {
      const token = tokens[start];
      if (token?.length !== 1) break;
      letters = token + letters;
      fragments.push({ start, letters });
    }
  }
  for (const { start, letters } of fragments) {
    if (start === 0 || letters.length < 2) continue;
    const stem = tokens.slice(0, start).join(' ');
    for (const designation of abbreviatedDesignations) {
      if (designation.length <= letters.length || !designation.startsWith(letters)) continue;
      yield `${stem} ${designation}`;
      yield `${stem} ${[...designation].join(' ')}`;
    }
  }
}

/** Normalize one name in isolation. The input remains available for source display. */
export function normalizeName(value: string, field: keyof typeof widths): string {
  if (field === 'entity') {
    return normalizedEntity(value, false).slice(0, widths.entity).trimEnd();
  }
  return stripGenerationalSuffixes(nameTokens(value).split(' '))
    .join(' ')
    .slice(0, widths[field])
    .trimEnd();
}

/** Apply FIRSTNAME and MIDNAME widths after splitting a caller's combined given names. */
export function splitGivenName(value: string): { first: string; middle: string } | undefined {
  const [first, ...middle] = stripGenerationalSuffixes(nameTokens(value).split(' '));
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
