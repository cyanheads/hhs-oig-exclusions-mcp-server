/**
 * @fileoverview Batched name screening and evidence computed from individual name fields.
 * @module services/leie/screen-name
 */

import type { ActiveRow, NameRow, SnapshotReader } from '../mirror/mirror-types.js';
import { validNpi } from './identifier.js';
import { jaroWinkler } from './jaro-winkler.js';
import { nameIndex } from './name-index.js';
import {
  entityNameTokens,
  entityQueryPrefixVariants,
  entityVariantKey,
  joinedInitials,
  normalizeName,
  splitEntityAliases,
  splitGivenName,
} from './normalize-name.js';
import {
  calendarDate,
  projectActive,
  projectReinstatements,
  reinstatementCoverage,
  screeningNotice,
  snapshotResponse,
} from './response.js';
import { validState } from './state.js';

type CommonParty = {
  match_mode?: 'standard' | 'prefix' | undefined;
  state?: string | undefined;
  npi?: string | undefined;
};

type Individual = CommonParty & {
  kind: 'individual';
  last_name?: string | undefined;
  first_name?: string | undefined;
  middle_name?: string | undefined;
  birth_year?: number | undefined;
};

type Entity = CommonParty & {
  kind: 'entity';
  name?: string | undefined;
};

/** Structurally valid name request. Required names and corroborator values are checked per item. */
export type NameParty = Individual | Entity;
export interface NameScreenInput {
  parties: readonly (NameParty & { index?: number | undefined; offset?: number | undefined })[];
}

type Index = ReturnType<typeof nameIndex>['active'];
type Similarity = { last: number; first: number } | { name: number };
type Candidate = {
  row: NameRow;
  fields: string[];
  demoted?: boolean;
} & ({ mode: 'strict' | 'fuzzy'; similarity: Similarity } | { mode: 'prefix' });
type Corroboration = 'match' | 'mismatch' | 'not_on_file' | 'not_supplied';

const batchSize = 25;
const modeLimit = 10;
const threshold = 0.88;
const surnameParticles = new Set([
  'DE',
  'DEL',
  'DELA',
  'DELLA',
  'DELOS',
  'LA',
  'LAS',
  'LOS',
  'DA',
  'DI',
  'DOS',
  'DU',
  'VAN',
  'VON',
  'DER',
  'DEN',
  'TER',
  'VANDER',
  'VANDEN',
  'ST',
  'SAINT',
  'SAN',
  'SANTA',
  'EL',
  'AL',
  'MC',
  'MAC',
]);
const refusalNotices = {
  pii_redacted:
    'Supply the whole first and last names, or use oig_screen_identifier with an NPI, UPIN, or held exclusion ID.',
  missing_name:
    'Supply the required name fields using at least one letter or digit per required field.',
  invalid_match_mode:
    'Use standard mode for an entity. Prefix mode applies to individuals on full-detail installations.',
  invalid_birth_year: 'Supply a four-digit integer birth year.',
  invalid_state: 'Supply a two-letter US postal abbreviation.',
  invalid_npi: 'Supply a 10-digit NPI with a valid CMS check digit.',
} as const;
type Refusal = keyof typeof refusalNotices;

function normalizeParty(party: NameParty): NameParty {
  const state = party.state?.trim().toUpperCase();
  const npi = party.npi?.trim();
  const common = {
    match_mode: party.match_mode ?? 'standard',
    ...(state && { state }),
    ...(npi && { npi }),
  };
  if (party.kind === 'entity') {
    return {
      ...common,
      kind: party.kind,
      ...(party.name !== undefined && { name: normalizeName(party.name, 'entity') }),
    };
  }
  return {
    ...common,
    kind: party.kind,
    ...(party.last_name !== undefined && { last_name: normalizeName(party.last_name, 'last') }),
    ...(party.first_name !== undefined && { first_name: normalizeName(party.first_name, 'first') }),
    ...(party.middle_name !== undefined && {
      middle_name: normalizeName(party.middle_name, 'middle'),
    }),
    ...(party.birth_year !== undefined &&
      Number.isFinite(party.birth_year) && { birth_year: party.birth_year }),
  };
}

function refuseReason(
  party: NameParty,
  query: NameParty,
  piiRedacted: boolean,
): Refusal | undefined {
  if (query.kind === 'entity') {
    if (query.match_mode === 'prefix') return 'invalid_match_mode';
    if (!query.name) return 'missing_name';
  } else if (query.match_mode === 'prefix') {
    if (piiRedacted) return 'pii_redacted';
    if (!query.first_name && !query.last_name) return 'missing_name';
  } else if (!query.first_name || !query.last_name) {
    return piiRedacted ? 'pii_redacted' : 'missing_name';
  }

  if (
    party.kind === 'individual' &&
    party.birth_year !== undefined &&
    (!Number.isInteger(party.birth_year) || party.birth_year < 1000 || party.birth_year > 9999)
  )
    return 'invalid_birth_year';
  if (query.state !== undefined && !validState(query.state)) return 'invalid_state';
  if (query.npi !== undefined && !validNpi(query.npi)) return 'invalid_npi';
  return undefined;
}

/**
 * Rows whose published business name fills OIG's 30-character field and begins the supplied name.
 * Comparing normalized tokens with designations kept lets a cut-short name match a full legal name
 * written with different punctuation, while "…CARE INC" still rejects "…CARE PARTNERS".
 */
function* fullWidthRows(
  index: Index,
  tokens: string,
  variants: readonly string[],
): Iterable<NameRow> {
  function beginsWith(
    value: string,
    prefix: string,
    wholeToken: boolean,
    tails: readonly string[],
  ): boolean {
    const matches = wholeToken
      ? value === prefix || value.startsWith(`${prefix} `)
      : value.startsWith(prefix);
    return (
      matches &&
      !tails.some((tail) => {
        const longer = prefix + tail;
        return value === longer || value.startsWith(`${longer} `);
      })
    );
  }
  for (const [published, entries] of index.entityPrefixes) {
    for (const entry of entries) {
      if (
        beginsWith(tokens, published, entry.wholeToken, entry.longerQualifierTails) ||
        variants.some((variant) =>
          beginsWith(variant, entry.variant, entry.variantWholeToken, entry.longerQualifierTails),
        )
      )
        yield entry.row;
    }
  }
}

function fieldScore(query: string, source: string): number {
  if (query === source) return 1;
  if (query.length <= 1 || source.length <= 1) return 0;
  return jaroWinkler(query, source);
}

function isInitial(value: string): boolean {
  return value.length === 1 && value >= 'A' && value <= 'Z';
}

function hasMultiCharToken(value: string): boolean {
  return value.split(' ').some((token) => token.length > 1);
}

function agreeingInitial(query: string, source: string): boolean {
  return query[0] === source[0] && (isInitial(query) || isInitial(source));
}

function isNonDistinctiveSurnamePart(part: string): boolean {
  return part.length <= 1 || surnameParticles.has(part);
}

function surnameEvidence(query: string, queryVariants: readonly string[], source: string) {
  const whole = fieldScore(query, source);
  const compoundSource = source.includes(' ');
  if (
    whole === 1 ||
    query.length <= 1 ||
    source.length <= 1 ||
    (queryVariants.length === 1 && !compoundSource)
  )
    return { score: whole, field: 'last_name' };

  let best = whole;
  const sourceVariants = compoundSource ? [source, ...source.split(' ')] : [source];
  for (const sourcePart of sourceVariants) {
    for (const queryPart of queryVariants) {
      if (sourcePart === source && queryPart === query) continue;
      if (
        (sourcePart !== source &&
          isNonDistinctiveSurnamePart(sourcePart) &&
          query !== sourcePart) ||
        (queryPart !== query && isNonDistinctiveSurnamePart(queryPart) && source !== queryPart)
      )
        continue;
      best = Math.max(best, fieldScore(queryPart, sourcePart));
    }
  }
  return { score: best, field: best > whole ? 'surname_part' : 'last_name' };
}

function individualCandidates(
  index: Index,
  queryLast: string,
  queryFirst: string,
  prefix: boolean,
  split: ReturnType<typeof splitGivenName>,
): Candidate[] {
  const candidates: Candidate[] = [];
  if (prefix) {
    const fields = [...(queryLast ? ['last_name'] : []), ...(queryFirst ? ['first_name'] : [])];
    for (const [last, firstNames] of index.individuals) {
      if (!last.startsWith(queryLast)) continue;
      for (const [first, rows] of firstNames) {
        if (!first.startsWith(queryFirst)) continue;
        for (const row of rows) candidates.push({ row, mode: 'prefix', fields });
      }
    }
    return candidates;
  }

  const queryFirstJoined = joinedInitials(queryFirst);
  const queryFirstMultiChar = hasMultiCharToken(queryFirst);
  const splitMiddleMultiChar = split ? hasMultiCharToken(split.middle) : false;
  const queryVariants = queryLast.includes(' ')
    ? [queryLast, ...queryLast.split(' ')]
    : [queryLast];
  for (const [last, firstNames] of index.individuals) {
    if (!last) continue;
    const surname = surnameEvidence(queryLast, queryVariants, last);
    if (surname.score < threshold) continue;
    for (const [first, rows] of firstNames) {
      if (!first) continue;
      const firstExact = queryFirst === first || queryFirstJoined === joinedInitials(first);
      const initialFirst = isInitial(first);
      const initial = first.length === 1 && queryFirst.length > 1 && queryFirst.startsWith(first);
      const part =
        queryFirst.length > 1 && first.includes(' ') && first.split(' ').includes(queryFirst);
      const firstField = part ? 'first_name_part' : initial ? 'first_initial' : 'first_name';
      const firstScore =
        firstExact || part
          ? 1
          : initial
            ? jaroWinkler(queryFirst, first)
            : fieldScore(queryFirst, first);
      const mode = queryLast === last && firstExact ? 'strict' : 'fuzzy';
      const baseline = initial || firstScore >= threshold;
      const splitFirstScore = split ? fieldScore(split.first, first) : 0;
      const canSplit = Boolean(split && splitFirstScore >= threshold);
      const canInitialSplit = Boolean(
        split &&
          isInitial(split.first) &&
          !initialFirst &&
          first.startsWith(split.first) &&
          splitMiddleMultiChar,
      );
      const matchFromMiddle = initialFirst
        ? queryFirst.length > 1
        : queryFirstMultiChar && !baseline;
      if (mode === 'strict' || (!canSplit && !canInitialSplit && !matchFromMiddle)) {
        if (!baseline) continue;
        const similarity = { last: surname.score, first: firstScore };
        const fields = [surname.field, firstField];
        for (const row of rows) candidates.push({ row, mode, similarity, fields });
        continue;
      }
      for (const row of rows) {
        const middle = normalizeName(row.middle_name ?? '', 'middle');
        const middleMultiChar = hasMultiCharToken(middle);
        let score = firstScore;
        let field = firstField;
        let demoted = false;
        if (canSplit && split) {
          if (middle) {
            const splitScore = agreeingInitial(split.middle, middle)
              ? splitFirstScore
              : Math.min(splitFirstScore, fieldScore(split.middle, middle));
            if (splitScore >= threshold && splitScore > score) {
              score = splitScore;
              field = 'given_name_split';
            }
          } else if (!initial && splitFirstScore > score) {
            score = splitFirstScore;
            field = 'first_name_leading';
          }
        } else if (canInitialSplit && split && middleMultiChar) {
          const splitScore = fieldScore(split.middle, middle);
          if (splitScore >= threshold && splitScore > score) {
            score = splitScore;
            field = 'given_name_split';
          }
        }
        if (
          matchFromMiddle &&
          (initialFirst ? middle.length > 1 : middleMultiChar && !initial && score < threshold)
        ) {
          const middleScore = fieldScore(queryFirst, middle);
          if (middleScore >= threshold && middleScore > score) {
            score = middleScore;
            field = 'first_name_from_middle';
            demoted = !initialFirst;
          }
        }
        if (!initial && score < threshold) continue;
        candidates.push({
          row,
          mode,
          similarity: { last: surname.score, first: score },
          fields: [surname.field, field],
          ...(demoted && { demoted: true }),
        });
      }
    }
  }
  return candidates;
}

function individualReinstatements(index: Index, queryLast: string, queryFirst: string): NameRow[] {
  if (!queryLast || !queryFirst) return [];
  const firstNames = index.individuals.get(queryLast);
  if (!firstNames) return [];
  const queryFirstJoined = joinedInitials(queryFirst);
  const rows: NameRow[] = [];
  for (const [first, entries] of firstNames) {
    if (first === queryFirst || joinedInitials(first) === queryFirstJoined) {
      rows.push(...entries);
    }
  }
  return rows;
}

type EntityKeys = { whole: string; prefix: string; prefixVariants: string[] };

function entityKeys(supplied: string): EntityKeys {
  const prefix = entityNameTokens(supplied);
  return {
    whole: entityVariantKey(supplied),
    prefix,
    prefixVariants: entityQueryPrefixVariants(prefix),
  };
}

function entityReinstatements(index: Index, name: string, keys: EntityKeys): NameRow[] {
  const rows = new Set(index.entities.get(name));
  for (const row of index.entityVariants.get(keys.whole) ?? []) rows.add(row);
  for (const row of fullWidthRows(index, keys.prefix, keys.prefixVariants)) rows.add(row);
  return [...rows];
}

function compareEntityRoute(left: Candidate, right: Candidate, acrossNames = false): number {
  // Token containment is meaningful only relative to the same query.
  if (acrossNames && left.mode === 'fuzzy' && right.mode === 'fuzzy') {
    return similarityRank(right) - similarityRank(left);
  }
  const leftExactStrict = left.mode === 'strict' && left.fields[0] !== 'name_truncated';
  const rightExactStrict = right.mode === 'strict' && right.fields[0] !== 'name_truncated';
  return Number(rightExactStrict) - Number(leftExactStrict) || compareActive(left, right);
}

function entityCandidates(index: Index, query: string, keys: EntityKeys): Candidate[] {
  const equivalent = new Set(index.entityVariants.get(keys.whole));
  const cutShort = new Set(fullWidthRows(index, keys.prefix, keys.prefixVariants));
  const best = new Map<number, Candidate>();
  const queryTokens = query.split(' ');
  for (const [name, rows] of index.entities) {
    const exact = query === name;
    const tokens = new Set(name.split(' '));
    const contains = !exact && queryTokens.every((token) => tokens.has(token));
    const score = jaroWinkler(query, name);
    const similar =
      exact || contains || (query.length > 1 && name.length > 1 && score >= threshold);
    for (const row of rows) {
      const strictName = exact || equivalent.has(row);
      const truncated = !strictName && cutShort.has(row);
      if (!similar && !strictName && !truncated) continue;
      const mode = strictName || truncated ? 'strict' : 'fuzzy';
      const fields = [
        truncated ? 'name_truncated' : !strictName && contains ? 'name_tokens' : 'name',
      ];
      const candidate: Candidate = { row, mode, similarity: { name: score }, fields };
      const existing = best.get(row.row_id);
      if (!existing || compareEntityRoute(candidate, existing) < 0) {
        best.set(row.row_id, candidate);
      }
    }
  }
  return [...best.values()].sort(compareActive);
}

function screenEntity(
  names: ReturnType<typeof nameIndex>,
  rawName: string,
  wholeName: string,
): { candidates: Candidate[]; reinstatementRows: NameRow[]; matchedSides: string[] } {
  const wholeKeys = entityKeys(rawName);
  const rawSides = splitEntityAliases(rawName);
  const sides: { name: string; keys: EntityKeys }[] = [];
  if (rawSides.length > 0) {
    const sideKey = (name: string, keys: EntityKeys) => `${name}\0${keys.whole}\0${keys.prefix}`;
    const seenSides = new Set<string>([sideKey(wholeName, wholeKeys)]);
    for (const rawSide of rawSides) {
      const sideName = normalizeName(rawSide, 'entity');
      if (!sideName) continue;
      const keys = entityKeys(rawSide);
      const key = sideKey(sideName, keys);
      if (seenSides.has(key)) continue;
      seenSides.add(key);
      sides.push({ name: sideName, keys });
    }
  }
  if (sides.length === 0) {
    return {
      candidates: entityCandidates(names.active, wholeName, wholeKeys),
      reinstatementRows: entityReinstatements(names.reinstatements, wholeName, wholeKeys),
      matchedSides: [],
    };
  }

  const activeByRowId = new Map<
    number,
    { candidate: Candidate; matchedSide: string | undefined; position: number }
  >();
  const reinByRowId = new Map<number, { row: NameRow; matchedSide: string | undefined }>();
  const queries = [{ name: wholeName, keys: wholeKeys }, ...sides];
  for (const [route, { name, keys }] of queries.entries()) {
    const matchedSide = route === 0 ? undefined : name;
    let fuzzyIndex = 0;
    for (const candidate of entityCandidates(names.active, name, keys)) {
      /**
       * Interleave fuzzy lists by rank. A row keeps its earliest slot even if a later name
       * provides stronger evidence. Visiting the whole name first wins evidence ties.
       */
      const position = candidate.mode === 'strict' ? -1 : fuzzyIndex++ * queries.length + route;
      const id = candidate.row.row_id;
      const existing = activeByRowId.get(id);
      if (!existing) {
        activeByRowId.set(id, { candidate, matchedSide, position });
        continue;
      }
      existing.position = Math.min(existing.position, position);
      if (compareEntityRoute(candidate, existing.candidate, true) < 0) {
        existing.candidate = candidate;
        existing.matchedSide = matchedSide;
      }
    }
    for (const row of entityReinstatements(names.reinstatements, name, keys)) {
      if (!reinByRowId.has(row.row_id)) {
        reinByRowId.set(row.row_id, { row, matchedSide });
      }
    }
  }

  const winningSides = new Set<string>();
  for (const entry of activeByRowId.values()) {
    if (entry.matchedSide) winningSides.add(entry.matchedSide);
  }
  for (const entry of reinByRowId.values()) {
    if (entry.matchedSide) winningSides.add(entry.matchedSide);
  }
  const matchedSides = [...new Set(sides.map((side) => side.name))].filter((name) =>
    winningSides.has(name),
  );

  return {
    candidates: [...activeByRowId.values()]
      .sort((a, b) => a.position - b.position || compareActive(a.candidate, b.candidate))
      .map(({ candidate }) => candidate),
    reinstatementRows: [...reinByRowId.values()].map(({ row }) => row),
    matchedSides,
  };
}

function similarityRank(candidate: Candidate): number {
  if (candidate.mode === 'prefix') return 0;
  const { similarity } = candidate;
  return 'name' in similarity ? similarity.name : Math.min(similarity.last, similarity.first);
}

function compareActive(left: Candidate, right: Candidate): number {
  return (
    Number(right.mode === 'strict') - Number(left.mode === 'strict') ||
    Number(Boolean(left.demoted)) - Number(Boolean(right.demoted)) ||
    Number(right.fields[0] === 'name_tokens') - Number(left.fields[0] === 'name_tokens') ||
    similarityRank(right) - similarityRank(left) ||
    right.row.exclusion_date.localeCompare(left.row.exclusion_date) ||
    left.row.source_order - right.row.source_order ||
    left.row.row_id - right.row.row_id
  );
}

function corroborate<T>(query: T | undefined, source: T | null): Corroboration {
  if (query === undefined || query === '') return 'not_supplied';
  if (source === null || source === '') return 'not_on_file';
  return source === query ? 'match' : 'mismatch';
}

function corroborateMiddle(query: string | undefined, source: string | null) {
  const normalizedSource = source && normalizeName(source, 'middle');
  const comparison = corroborate(query, normalizedSource);
  if (
    comparison === 'mismatch' &&
    query &&
    normalizedSource &&
    agreeingInitial(query, normalizedSource)
  ) {
    return 'initial_match' as const;
  }
  return comparison;
}

function corroboration(query: NameParty, row: ActiveRow) {
  return {
    ...(query.kind === 'individual' && {
      middle_name: corroborateMiddle(query.middle_name, row.middle_name),
      birth_year: corroborate(query.birth_year, row.birth_year),
    }),
    state: corroborate(query.state, row.state),
    npi: corroborate(query.npi, row.npi),
  };
}

function evidence(candidate: Candidate, query: NameParty, row: ActiveRow) {
  return {
    mode: candidate.mode,
    fields_matched: candidate.fields,
    ...(candidate.mode !== 'prefix' && { similarity: candidate.similarity }),
    corroboration: corroboration(query, row),
  };
}

function resolveNpiEvidence(
  snapshot: SnapshotReader,
  npi: string,
  candidates: readonly Candidate[],
  selected: readonly Candidate[],
  reinstatementRows: readonly NameRow[],
  piiRedacted: boolean,
  today: string,
) {
  const npiRows = snapshot.byIdentifier('npi', npi);
  if (npiRows.active.length === 0 && npiRows.reinstatements.length === 0) {
    return { npiListings: undefined, npiCandidateOffsets: [] };
  }
  const matchedActiveRowIds = new Set(candidates.map(({ row }) => row.row_id));
  const matchedReinstatementRowIds = new Set(reinstatementRows.map(({ row_id }) => row_id));
  const exclusions = npiRows.active
    .filter((row) => !matchedActiveRowIds.has(row.row_id))
    .map((row) => projectActive(row, piiRedacted, today));
  const unmatchedReinstatements = npiRows.reinstatements.filter(
    (row) => !matchedReinstatementRowIds.has(row.row_id),
  );
  const reinstated = projectReinstatements(snapshot, unmatchedReinstatements, piiRedacted);
  const npiListings =
    exclusions.length > 0 || reinstated.length > 0 ? { exclusions, reinstated } : undefined;

  const npiActiveRowIds = new Set(npiRows.active.map((row) => row.row_id));
  const selectedRowIds = new Set(selected.map(({ row }) => row.row_id));
  const offPageOffsets = new Set<number>();
  let nonStrictIndex = 0;
  for (const candidate of candidates) {
    const pageOffset =
      candidate.mode === 'strict' ? 0 : Math.floor(nonStrictIndex++ / modeLimit) * modeLimit;
    if (npiActiveRowIds.has(candidate.row.row_id) && !selectedRowIds.has(candidate.row.row_id)) {
      offPageOffsets.add(pageOffset);
    }
  }
  return {
    npiListings,
    npiCandidateOffsets: [...offPageOffsets].sort((a, b) => a - b),
  };
}

function splitSideNotice(matchedSides: readonly string[]): string {
  if (matchedSides.length === 0) return '';
  return matchedSides.length === 1
    ? ` Matched under split business name: ${matchedSides[0]}.`
    : ` Matched under split business names: ${matchedSides.join(', ')}.`;
}

function shortNameNotice(query: NameParty): string {
  if (query.kind !== 'individual' || query.match_mode === 'prefix') return '';
  const firstTokens = query.first_name ? query.first_name.split(' ') : [];
  const firstShort = firstTokens.length > 0 && firstTokens.every(isInitial);
  const lastShort = isInitial(query.last_name ?? '');
  if (firstShort && lastShort) {
    return ' This entry gives only initials for the first and last names, so rows published with full names cannot match. Resubmit with the whole name, or look up the NPI with oig_screen_identifier.';
  }
  if (firstShort) {
    return ' This entry gives only initials for the first name, so rows published with a full first name cannot match. Resubmit with the whole name, or look up the NPI with oig_screen_identifier.';
  }
  if (lastShort) {
    return ' This entry gives only an initial for the last name, so rows published with a full last name cannot match. Resubmit with the whole name, or look up the NPI with oig_screen_identifier.';
  }
  return '';
}

/** Screen the first 25 individually validated parties and return the rest for resubmission. */
export function screenName(
  snapshot: SnapshotReader,
  input: NameScreenInput,
  piiRedacted: boolean,
  now = new Date(),
) {
  const today = calendarDate(now);
  const results = input.parties.slice(0, batchSize).map((party, position) => {
    const index = party.index ?? position;
    const offset = party.offset ?? 0;
    const query = normalizeParty(party);
    const reason = refuseReason(party, query, piiRedacted);
    if (reason)
      return { index, query, status: 'refused' as const, reason, notice: refusalNotices[reason] };

    const names = nameIndex(snapshot);
    const prefix = query.match_mode === 'prefix';
    let candidates: Candidate[];
    let reinstatementRows: readonly NameRow[];
    let matchedSides: string[] = [];
    if (query.kind === 'entity') {
      const entityMatch = screenEntity(
        names,
        party.kind === 'entity' ? (party.name ?? '') : '',
        query.name ?? '',
      );
      candidates = entityMatch.candidates;
      reinstatementRows = entityMatch.reinstatementRows;
      matchedSides = entityMatch.matchedSides;
    } else {
      candidates = individualCandidates(
        names.active,
        query.last_name ?? '',
        query.first_name ?? '',
        prefix,
        !prefix && party.kind === 'individual' && party.first_name
          ? splitGivenName(party.first_name)
          : undefined,
      ).sort(compareActive);
      reinstatementRows = individualReinstatements(
        names.reinstatements,
        query.last_name ?? '',
        query.first_name ?? '',
      );
    }

    let nonStrictCount = 0;
    const selected = candidates.filter((candidate) => {
      if (candidate.mode === 'strict') return offset === 0;
      const position = nonStrictCount++;
      return position >= offset && position - offset < modeLimit;
    });
    const nextOffset = nonStrictCount - offset > modeLimit ? offset + modeLimit : null;
    const rows = new Map(
      snapshot
        .activeByRowIds(selected.map(({ row }) => row.row_id))
        .map((row) => [row.row_id, row]),
    );
    const hits = selected.map((candidate) => {
      const row = rows.get(candidate.row.row_id);
      if (!row) throw new Error('The pinned LEIE name index references an absent row.');
      return { ...projectActive(row, piiRedacted, today), match: evidence(candidate, query, row) };
    });
    const reinstated = projectReinstatements(
      snapshot,
      snapshot.reinstatementsByRowIds(reinstatementRows.map((row) => row.row_id)),
      piiRedacted,
      (row) => ({ corroboration: corroboration(query, row) }),
    );
    const { npiListings, npiCandidateOffsets } = query.npi
      ? resolveNpiEvidence(
          snapshot,
          query.npi,
          candidates,
          selected,
          reinstatementRows,
          piiRedacted,
          today,
        )
      : { npiListings: undefined, npiCandidateOffsets: [] };
    const notice = screeningNotice(snapshot.metadata.list_as_of, hits, reinstated, {
      activeTotal: candidates.length,
      ...(npiCandidateOffsets.length > 0 && { npiCandidateOffsets }),
      ...(npiListings && { npiListings }),
    });
    const continuation =
      nextOffset !== null
        ? ` More ${prefix ? 'prefix' : 'fuzzy'} candidates matched. Resubmit this party with offset ${nextOffset} to continue.`
        : hits.length === 0 && candidates.length > 0
          ? ' There are no further candidates at this offset.'
          : '';
    return {
      index,
      query,
      status: 'screened' as const,
      total: candidates.length,
      hits,
      fuzzy_capped: !prefix && nextOffset !== null,
      ...(prefix && { prefix_capped: nextOffset !== null }),
      next_offset: nextOffset,
      reinstated,
      ...(npiListings && { npi_listings: npiListings }),
      notice: notice + continuation + splitSideNotice(matchedSides) + shortNameNotice(query),
    };
  });
  return {
    ...snapshotResponse(snapshot, piiRedacted, now),
    reinstatement_coverage: reinstatementCoverage(snapshot.supplements),
    results,
    deferred: input.parties
      .slice(batchSize)
      .map((party, position) => ({ ...party, index: party.index ?? position + batchSize })),
  };
}
