/** @fileoverview Persist additions evidence and derive attribution for the current active rows. */
import { exclusionGroupKey } from './exclusion-id.js';
import { publishedSupplementMonth } from './leie-source.js';
import { supplementKeys } from './mirror-schema.js';
import type { ActiveRow, MirrorCandidate, SupplementMonth } from './mirror-types.js';
import { MirrorStoreError, type Sqlite } from './sqlite.js';

/** Compare committed contents separately from mutable HTTP validators. */
export function sameSupplement(
  previous: SupplementMonth | undefined,
  next: SupplementMonth,
): boolean {
  return (
    previous?.url === next.url &&
    previous.digest === next.digest &&
    previous.raw_count === next.raw_count &&
    previous.row_count === next.row_count
  );
}

function invalid(): never {
  throw new MirrorStoreError('invalid_snapshot', 'The LEIE additions evidence is inconsistent.');
}

/** Reject inconsistent publication dates, duplicate months, and noncanonical file URLs. */
export function validateAdditions(months: readonly SupplementMonth[], latestMonth: string): void {
  if (
    new Set(months.map(({ month }) => month)).size !== months.length ||
    months.some(
      ({ month, url, row_count, raw_count }) =>
        publishedSupplementMonth(url, 'excl') !== month ||
        month > latestMonth ||
        row_count < 0 ||
        raw_count < row_count,
    )
  )
    invalid();
}

/** Update evidence within the enclosing snapshot write transaction. */
export function publishAdditions(
  db: Sqlite,
  previous: ReadonlyMap<string, SupplementMonth>,
  additions: MirrorCandidate['additions'],
  recalculate: boolean,
): void {
  const next = new Set(additions.map(({ metadata }) => metadata.month));
  const removeMonth = db.statement('DELETE FROM addition_months WHERE month = ?');
  for (const month of previous.keys()) {
    if (!next.has(month)) removeMonth.run(month);
  }

  const putMonth = db.statement(`
    INSERT INTO addition_months (${supplementKeys.join(', ')})
    VALUES (${supplementKeys.map(() => '?').join(', ')})
    ON CONFLICT(month) DO UPDATE SET
      ${supplementKeys
        .filter((key) => key !== 'month')
        .map((key) => `${key} = excluded.${key}`)
        .join(', ')}
  `);
  const clearGroups = db.statement('DELETE FROM addition_groups WHERE month = ?');
  const addGroup = db.statement(
    'INSERT INTO addition_groups (month, group_key, occurrences) VALUES (?, ?, ?)',
  );
  for (const { metadata, source } of additions) {
    const unchanged = sameSupplement(previous.get(metadata.month), metadata);
    if (source.kind === 'reuse' && !unchanged) invalid();
    if (source.kind === 'replace' && source.rows.length !== metadata.row_count) invalid();
    putMonth.run(...supplementKeys.map((key) => metadata[key]));
    if (source.kind === 'reuse' || unchanged) continue;

    const counts = new Map<string, number>();
    for (const { group_key } of source.rows) {
      if (!/^[a-f0-9]{64}$/.test(group_key)) invalid();
      counts.set(group_key, (counts.get(group_key) ?? 0) + 1);
    }
    clearGroups.run(metadata.month);
    for (const [key, count] of counts) addGroup.run(metadata.month, key, count);
  }
  if (recalculate) assignMonths(db);
}

function assignMonths(db: Sqlite): void {
  db.exec('UPDATE active SET added_in = NULL WHERE added_in IS NOT NULL');
  const candidates = new Map<string, { month: string; rowId?: number | null }>(
    db
      .statement<{ month: string; group_key: string }>(`
    SELECT group_key, min(month) AS month FROM addition_groups
    GROUP BY group_key HAVING sum(occurrences) = 1
  `)
      .all()
      .map(({ month, group_key }) => [group_key, { month }]),
  );
  if (candidates.size === 0) return;

  const active = db.statement<
    Pick<
      ActiveRow,
      | 'row_id'
      | 'last_name'
      | 'first_name'
      | 'middle_name'
      | 'business_name'
      | 'exclusion_type'
      | 'exclusion_date'
    >
  >(`
    SELECT row_id, last_name, first_name, middle_name, business_name, exclusion_type, exclusion_date FROM active
  `);
  for (const row of active.all()) {
    const key = exclusionGroupKey([
      row.last_name ?? '',
      row.first_name ?? '',
      row.middle_name ?? '',
      row.business_name ?? '',
      row.exclusion_type,
      row.exclusion_date.replaceAll('-', ''),
    ]);
    const candidate = candidates.get(key);
    if (candidate) candidate.rowId = candidate.rowId === undefined ? row.row_id : null;
  }
  const update = db.statement('UPDATE active SET added_in = ? WHERE row_id = ?');
  for (const { month, rowId } of candidates.values()) {
    if (typeof rowId === 'number') update.run(month, rowId);
  }
}
