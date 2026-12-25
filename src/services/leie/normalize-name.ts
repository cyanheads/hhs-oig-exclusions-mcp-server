/**
 * @fileoverview LEIE field-width and comparison normalization.
 * @module services/leie/normalize-name
 */

const courtesyTitles = new Set([
  'DR',
  'MR',
  'MRS',
  'MS',
  'MISS',
  'PROF',
  'REV',
  'FR',
  'SR',
  'SISTER',
]);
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
const widthDesignations = (
  [
    ['PROFESSIONAL LIMITED LIABILITY COMPANY', 'PLLC'],
    ['LIMITED LIABILITY COMPANY', 'LLC'],
    ['LIMITED LIABILITY PARTNERSHIP', 'LLP'],
    ['PROFESSIONAL CORPORATION', 'PC'],
    ['CORPORATION', 'CORP'],
    ['PROFESSIONAL ASSOCIATION', 'PA'],
    ['LIMITED PARTNERSHIP', 'LP'],
    ['INCORPORATED', 'INC'],
    ['COMPANY', 'CO'],
    ['LIMITED', 'LTD'],
  ] as const
).map(([form, name]) => ({ form, name, words: form.split(' ') }));
// Ordinary suffixes like CORPORATION already have a fallback when stripping leaves no name.
const expandedDesignations = widthDesignations.filter(({ form }) => !designations.has(form));
const expandedForms = new Set<string>(expandedDesignations.map(({ form }) => form));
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

function givenNameTokens(value: string): string[] {
  const raw = nameTokens(value);
  if (!raw) return [];
  const tokens = raw.split(' ');
  let start = 0;
  if (tokens.length > 1) {
    while (start < tokens.length && courtesyTitles.has(tokens[start] ?? '')) start++;
  }
  return stripGenerationalSuffixes(tokens.slice(start));
}

/** Join normalized space-separated single ASCII letters into one token for exact comparison. */
export function joinedInitials(value: string): string {
  const tokens = value.split(' ');
  if (tokens.length < 2) return value;
  for (const token of tokens) {
    if (token.length !== 1 || token < 'A' || token > 'Z') return value;
  }
  return tokens.join('');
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

function expandedDesignationStart(tokens: readonly string[], end: number): number | undefined {
  for (const { words } of expandedDesignations) {
    const start = end - words.length;
    if (start >= 0 && words.every((word, index) => word === tokens[start + index])) return start;
  }
  return undefined;
}

function entityNameEnd(tokens: readonly string[], stripExpanded = false): number {
  let end = tokens.length;
  while (end > 0) {
    const expanded = stripExpanded ? expandedDesignationStart(tokens, end) : undefined;
    if (expanded === 0) break;
    const start = expanded ?? trailingDesignation(tokens, end)?.start;
    if (start === undefined) break;
    if (stripExpanded && start === 0) return entityNameEnd(tokens);
    end = start;
  }
  return end;
}

function normalizedEntity(value: string, keepDesignations: boolean, stripExpanded = false): string {
  let tokens: string[] = foldName(value).match(/[A-Z0-9]+|&/g) ?? [];
  let end = entityNameEnd(tokens, stripExpanded);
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
    end = entityNameEnd(tokens, stripExpanded);
    start = entityNameStart(tokens, end);
  }
  return tokens.slice(start, keepDesignations ? undefined : end).join(' ');
}

/** Keep word boundaries except between adjacent alphabetic initials. */
export function entityVariantTokens(value: string): string {
  const tokens = value.split(' ');
  const parts: string[] = [];
  let initials: string[] = [];
  for (const [index, token] of tokens.entries()) {
    if (
      token === '&' &&
      tokens[index - 1] &&
      tokens[index - 1] !== '&' &&
      tokens[index + 1] &&
      tokens[index + 1] !== '&'
    )
      continue;
    if (token.length === 1 && token >= 'A' && token <= 'Z') {
      initials.push(token);
      continue;
    }
    if (initials.length) {
      parts.push(initials.join(''));
      initials = [];
    }
    parts.push(token);
  }
  if (initials.length) parts.push(initials.join(''));
  return parts.join(' ');
}

/** Preserve legal designation boundaries where a source-width prefix ends. */
export function entityPrefixVariant(value: string): string {
  const tokens = value.split(' ');
  const suffix = trailingDesignation(tokens, tokens.length);
  if (!suffix?.start) return entityVariantTokens(value);
  return `${entityVariantTokens(tokens.slice(0, suffix.start).join(' '))} ${suffix.name}`;
}

/** Preserve explicit designations even when a caller supplies words beyond the source width. */
export function entityQueryPrefixVariants(value: string): string[] {
  const tokens = value.split(' ');
  const variants = new Set([entityVariantTokens(value)]);
  for (let end = 2; end <= tokens.length; end++) {
    const suffix = trailingDesignation(tokens, end);
    if (!suffix?.start) continue;
    const head = entityVariantTokens(tokens.slice(0, suffix.start).join(' '));
    if (head.length >= widths.entity) break;
    const tail = entityVariantTokens(tokens.slice(end).join(' '));
    variants.add(tail ? `${head} ${suffix.name} ${tail}` : `${head} ${suffix.name}`);
  }
  return [...variants];
}

/** Alternate whole-name key; the ordinary key still drives the query echo and fuzzy matching. */
export function entityVariantKey(value: string): string {
  return entityVariantTokens(normalizedEntity(value, false, true));
}

/** A complete trailing qualifier requires a whole-token match in the alternate prefix path. */
export function endsWithEntityDesignation(published: string): boolean {
  const tokens = published.split(' ');
  return (
    trailingDesignation(tokens, tokens.length) !== undefined ||
    expandedDesignationStart(tokens, tokens.length) !== undefined
  );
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

/** Complete a known long-form qualifier or map a complete qualifier to its other spelling. */
export function* expandedEntityPrefixes(published: string): Iterable<string> {
  const tokens = published.split(' ');
  const suffix = trailingDesignation(tokens, tokens.length);
  for (const { form, name, words } of widthDesignations) {
    if (suffix?.start && suffix.name === name) {
      yield [...tokens.slice(0, suffix.start), form].join(' ');
    }
    for (let count = 1; count <= Math.min(words.length, tokens.length - 1); count++) {
      const start = tokens.length - count;
      const fragment = tokens.slice(start).join(' ');
      if (fragment.length < 2 || !form.startsWith(fragment)) continue;
      if (fragment !== form && expandedForms.has(fragment)) continue;
      const stem = tokens.slice(0, start).join(' ');
      yield `${stem} ${form}`;
      yield `${stem} ${name}`;
    }
  }
}

/** Longer legal qualifiers that begin with the complete qualifier at this boundary. */
export function longerQualifierTails(prefix: string): string[] {
  const complete = expandedDesignations.find(({ form }) => prefix.endsWith(` ${form}`));
  if (!complete) return [];
  return expandedDesignations
    .filter(({ form }) => form.startsWith(`${complete.form} `))
    .map(({ form }) => form.slice(complete.form.length));
}

/** Normalize one name in isolation. The input remains available for source display. */
export function normalizeName(value: string, field: keyof typeof widths): string {
  if (field === 'entity') {
    return normalizedEntity(value, false).slice(0, widths.entity).trimEnd();
  }
  const tokens =
    field === 'first'
      ? givenNameTokens(value)
      : stripGenerationalSuffixes(nameTokens(value).split(' '));
  return tokens.join(' ').slice(0, widths[field]).trimEnd();
}

/** Apply FIRSTNAME and MIDNAME widths after splitting a caller's combined given names. */
export function splitGivenName(value: string): { first: string; middle: string } | undefined {
  const [first, ...middle] = givenNameTokens(value);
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
