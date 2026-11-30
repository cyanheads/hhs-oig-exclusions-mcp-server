/**
 * @fileoverview Batched name screening and evidence computed from individual name fields.
 * @module services/leie/screen-name
 */

import type { ActiveRow, NameRow, SnapshotReader } from '../mirror/mirror-types.js';
import { validNpi } from './identifier.js';
import { jaroWinkler } from './jaro-winkler.js';
import { nameIndex } from './name-index.js';
import { normalizeName } from './normalize-name.js';
import {
  calendarDate,
  projectActive,
  projectReinstatements,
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
  parties: readonly NameParty[];
}

type Index = ReturnType<typeof nameIndex>['active'];
type Similarity = { last: number; first: number } | { name: number };
type Candidate = {
  row: NameRow;
  fields: string[];
} & ({ mode: 'strict' | 'fuzzy'; similarity: Similarity } | { mode: 'prefix' });
type Corroboration = 'match' | 'mismatch' | 'not_on_file' | 'not_supplied';

const batchSize = 25;
const modeLimit = 10;
const threshold = 0.88;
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

function strictRows(index: Index, query: NameParty): readonly NameRow[] {
  if (query.kind === 'entity') return index.entities.get(query.name ?? '') ?? [];
  if (!query.last_name || !query.first_name) return [];
  return index.individuals.get(query.last_name)?.get(query.first_name) ?? [];
}

function fieldScore(query: string, source: string): number {
  if (query === source) return 1;
  if (query.length <= 1 || source.length <= 1) return 0;
  return jaroWinkler(query, source);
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
): Candidate[] {
  const candidates: Candidate[] = [];
  const queryVariants = queryLast.includes(' ')
    ? [queryLast, ...queryLast.split(' ')]
    : [queryLast];
  for (const [last, firstNames] of index.individuals) {
    if (prefix) {
      if (queryLast && !last.startsWith(queryLast)) continue;
      for (const [first, rows] of firstNames) {
        if (queryFirst && !first.startsWith(queryFirst)) continue;
        const fields = [...(queryLast ? ['last_name'] : []), ...(queryFirst ? ['first_name'] : [])];
        for (const row of rows) candidates.push({ row, mode: 'prefix', fields });
      }
      continue;
    }
    if (!last) continue;
    const surname = surnameEvidence(queryLast, queryVariants, last);
    if (surname.score < threshold) continue;
    for (const [first, rows] of firstNames) {
      if (!first) continue;
      const initial = first.length === 1 && queryFirst.length > 1 && queryFirst.startsWith(first);
      const firstScore = initial ? jaroWinkler(queryFirst, first) : fieldScore(queryFirst, first);
      if (!initial && firstScore < threshold) continue;

      const mode = queryLast === last && queryFirst === first ? 'strict' : 'fuzzy';
      const similarity = { last: surname.score, first: firstScore };
      const fields = [surname.field, initial ? 'first_initial' : 'first_name'];
      for (const row of rows) candidates.push({ row, mode, similarity, fields });
    }
  }
  return candidates;
}

function entityCandidates(index: Index, query: string): Candidate[] {
  const candidates: Candidate[] = [];
  const queryTokens = query.split(' ');
  for (const [name, rows] of index.entities) {
    const exact = query === name;
    const tokens = new Set(name.split(' '));
    const contains = !exact && queryTokens.every((token) => tokens.has(token));
    const score = jaroWinkler(query, name);
    if (!exact && !contains && (query.length <= 1 || name.length <= 1 || score < threshold))
      continue;
    const mode = exact ? 'strict' : 'fuzzy';
    const fields = [contains ? 'name_tokens' : 'name'];
    for (const row of rows) candidates.push({ row, mode, similarity: { name: score }, fields });
  }
  return candidates;
}

function similarityRank(candidate: Candidate): number {
  if (candidate.mode === 'prefix') return 0;
  const { similarity } = candidate;
  return 'name' in similarity ? similarity.name : Math.min(similarity.last, similarity.first);
}

function compareActive(left: Candidate, right: Candidate): number {
  return (
    Number(right.mode === 'strict') - Number(left.mode === 'strict') ||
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

function evidence(candidate: Candidate, query: NameParty, row: ActiveRow) {
  return {
    mode: candidate.mode,
    fields_matched: candidate.fields,
    ...(candidate.mode !== 'prefix' && { similarity: candidate.similarity }),
    corroboration: {
      ...(query.kind === 'individual' && {
        middle_name: corroborate(
          query.middle_name,
          row.middle_name && normalizeName(row.middle_name, 'middle'),
        ),
        birth_year: corroborate(query.birth_year, row.birth_year),
      }),
      state: corroborate(query.state, row.state),
      npi: corroborate(query.npi, row.npi),
    },
  };
}

/** Screen the first 25 individually validated parties and return the rest for resubmission. */
export function screenName(
  snapshot: SnapshotReader,
  input: NameScreenInput,
  piiRedacted: boolean,
  now = new Date(),
) {
  const today = calendarDate(now);
  const results = input.parties.slice(0, batchSize).map((party, index) => {
    const query = normalizeParty(party);
    const reason = refuseReason(party, query, piiRedacted);
    if (reason)
      return { index, query, status: 'refused' as const, reason, notice: refusalNotices[reason] };

    const names = nameIndex(snapshot);
    const prefix = query.match_mode === 'prefix';
    const candidates = (
      query.kind === 'entity'
        ? entityCandidates(names.active, query.name ?? '')
        : individualCandidates(names.active, query.last_name ?? '', query.first_name ?? '', prefix)
    ).sort(compareActive);

    let nonStrictCount = 0;
    const selected = candidates.filter(
      (candidate) => candidate.mode === 'strict' || nonStrictCount++ < modeLimit,
    );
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
      snapshot.reinstatementsByRowIds(
        strictRows(names.reinstatements, query).map((row) => row.row_id),
      ),
    );
    return {
      index,
      query,
      status: 'screened' as const,
      total: candidates.length,
      hits,
      fuzzy_capped: !prefix && nonStrictCount > modeLimit,
      ...(prefix && { prefix_capped: nonStrictCount > modeLimit }),
      reinstated,
      notice: screeningNotice(snapshot.metadata.list_as_of, hits, reinstated),
    };
  });
  return {
    ...snapshotResponse(snapshot, piiRedacted, now),
    results,
    deferred: input.parties
      .slice(batchSize)
      .map((party, index) => ({ index: index + batchSize, ...party })),
  };
}
