/**
 * @fileoverview Replace and reuse validated sources atomically.
 * @module services/mirror/publish-snapshot
 */

import { actionsThroughDate } from './leie-date.js';
import { publishedSupplementMonth, validatorDate } from './leie-source.js';
import {
  activeKeys,
  DISCOVERY_KEYS,
  normalizeDiscovery,
  reinstatementKeys,
  snapshotKeys,
  supplementKeys,
} from './mirror-schema.js';
import type {
  ActiveRow,
  MirrorCandidate,
  MirrorStatus,
  SnapshotMetadata,
  SupplementMonth,
} from './mirror-types.js';
import { publishAdditions, sameSupplement, validateAdditions } from './publish-additions.js';
import { readStatus } from './snapshot-reader.js';
import { type BindValue, MirrorStoreError, type Sqlite } from './sqlite.js';

function invalid(): MirrorStoreError {
  return new MirrorStoreError(
    'invalid_snapshot',
    'The candidate LEIE snapshot did not pass store validation.',
  );
}

function insert(table: string, columns: readonly string[], suffix = ''): string {
  return `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')}) ${suffix}`;
}

const activeInsertKeys = activeKeys.filter((key) => key !== 'row_id');
const reinstatementInsertKeys = reinstatementKeys.filter((key) => key !== 'row_id');

function validateCoverage(metadata: SnapshotMetadata, months: readonly SupplementMonth[]): void {
  const latestMonth = metadata.actions_through.slice(0, 7);
  const uniqueMonths = new Set(months.map(({ month }) => month));
  if (
    validatorDate(metadata.active_last_modified) !== metadata.list_as_of ||
    actionsThroughDate(metadata.list_as_of) !== metadata.actions_through ||
    months.length !== uniqueMonths.size ||
    !uniqueMonths.has(latestMonth) ||
    months.some(
      ({ month, url, raw_count, row_count }) =>
        publishedSupplementMonth(url) !== month ||
        !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
        month > latestMonth ||
        row_count < 0 ||
        raw_count < row_count,
    ) ||
    metadata.active_row_count <= 0 ||
    metadata.active_raw_count < metadata.active_row_count ||
    metadata.reinstatement_row_count !== months.reduce((total, month) => total + month.row_count, 0)
  ) {
    throw invalid();
  }
}

function validateRedaction(row: Omit<ActiveRow, 'row_id'>): void {
  if (
    row.dob !== null ||
    row.address !== null ||
    row.zip !== null ||
    (row.kind === 'individual' && row.city !== null)
  ) {
    throw invalid();
  }
}

/** Commit an edition, retaining the identity and database keys of unchanged sources. */
export function publishSnapshot(db: Sqlite, candidate: MirrorCandidate, redacted: boolean): void {
  const { metadata, active, supplements, additions } = candidate;
  const months = supplements.map(({ metadata: month }) => month);
  const additionMonths = additions.map(({ metadata: month }) => month);
  validateCoverage(metadata, months);
  validateAdditions(additionMonths, metadata.actions_through.slice(0, 7));
  if (metadata.redacted !== redacted) throw invalid();

  db.transaction('write', () => {
    const previous = readStatus(db);
    const previousMetadata = previous.metadata;
    if (previousMetadata && previousMetadata.redacted !== redacted) throw invalid();
    const sameActive =
      previousMetadata?.active_digest === metadata.active_digest &&
      previousMetadata.active_raw_count === metadata.active_raw_count &&
      previousMetadata.active_row_count === metadata.active_row_count;
    const previousMonths = new Map(previous.supplements.map((month) => [month.month, month]));
    const previousAdditions = new Map(previous.additions.map((month) => [month.month, month]));
    const sameAdditions =
      previousAdditions.size === additions.length &&
      additionMonths.every((month) => sameSupplement(previousAdditions.get(month.month), month));
    const sameEdition =
      sameActive &&
      previousMetadata.list_as_of === metadata.list_as_of &&
      previousMetadata.actions_through === metadata.actions_through &&
      sameAdditions &&
      previousMonths.size === months.length &&
      months.every((month) => sameSupplement(previousMonths.get(month.month), month));
    if (Boolean(sameEdition) !== (previousMetadata?.snapshot_id === metadata.snapshot_id))
      throw invalid();

    if (active.kind === 'reuse') {
      if (!sameActive) throw invalid();
    } else {
      if (active.rows.length !== metadata.active_row_count) throw invalid();
      if (!sameActive) {
        db.exec('DELETE FROM active');
        const addActive = db.statement(
          insert('active', [...activeInsertKeys, ...Object.values(DISCOVERY_KEYS)]),
        );
        for (const row of active.rows) {
          if (redacted) validateRedaction(row);
          addActive.run(
            ...activeInsertKeys.map((key) => row[key]),
            normalizeDiscovery(row.general),
            row.specialty === null ? null : normalizeDiscovery(row.specialty),
            normalizeDiscovery(row.exclusion_type),
          );
        }
      }
    }

    const nextMonths = new Set(months.map(({ month }) => month));
    const removeMonth = db.statement('DELETE FROM supplement_months WHERE month = ?');
    for (const month of previousMonths.keys()) {
      if (!nextMonths.has(month)) removeMonth.run(month);
    }
    const putMonth = db.statement(
      insert(
        'supplement_months',
        supplementKeys,
        `ON CONFLICT(month) DO UPDATE SET ${supplementKeys
          .filter((k) => k !== 'month')
          .map((k) => `${k} = excluded.${k}`)
          .join(', ')}`,
      ),
    );
    const addReinstatement = db.statement(insert('reinstatements', reinstatementInsertKeys));
    const removeRows = db.statement('DELETE FROM reinstatements WHERE supplement_month = ?');
    for (const { metadata: month, source } of supplements) {
      const unchanged = sameSupplement(previousMonths.get(month.month), month);
      if (source.kind === 'reuse' && !unchanged) throw invalid();
      if (source.kind === 'replace' && source.rows.length !== month.row_count) throw invalid();
      putMonth.run(...supplementKeys.map((key) => month[key]));
      if (source.kind === 'reuse' || unchanged) continue;
      removeRows.run(month.month);
      for (const row of source.rows) {
        if (row.supplement_month !== month.month) throw invalid();
        if (redacted) validateRedaction(row);
        addReinstatement.run(...reinstatementInsertKeys.map((key) => row[key]));
      }
    }

    publishAdditions(db, previousAdditions, additions, !sameActive || !sameAdditions);

    db.exec('DELETE FROM snapshot');
    db.statement(insert('snapshot', ['id', ...snapshotKeys])).run(
      1,
      ...snapshotKeys.map(
        (key): BindValue => (key === 'redacted' ? Number(metadata.redacted) : metadata[key]),
      ),
    );
  });
}

/** Verify physical, coverage, row-count and redaction invariants without materializing records. */
export function verifySnapshot(db: Sqlite, status: MirrorStatus, redacted: boolean): void {
  const { metadata, supplements, additions } = status;
  if (!metadata) return;
  validateCoverage(metadata, supplements);
  validateAdditions(additions, metadata.actions_through.slice(0, 7));
  if (
    metadata.redacted !== redacted ||
    db.statement<{ quick_check: string }>('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
    db.statement('PRAGMA foreign_key_check').get() !== undefined ||
    db.statement<{ count: number }>('SELECT count(*) AS count FROM active').get()?.count !==
      metadata.active_row_count ||
    db
      .statement(`
      SELECT 1 FROM supplement_months m
      WHERE m.row_count <> (SELECT count(*) FROM reinstatements r WHERE r.supplement_month = m.month) LIMIT 1
    `)
      .get() !== undefined ||
    db
      .statement(`
      SELECT 1 FROM addition_months m
      WHERE m.row_count <> coalesce((SELECT sum(g.occurrences) FROM addition_groups g WHERE g.month = m.month), 0)
      UNION ALL SELECT 1 FROM active a
      WHERE a.added_in IS NOT NULL AND NOT EXISTS (SELECT 1 FROM addition_months m WHERE m.month = a.added_in)
      LIMIT 1
    `)
      .get() !== undefined
  ) {
    throw invalid();
  }
  if (redacted) {
    const hasSensitiveData =
      "dob IS NOT NULL OR address IS NOT NULL OR zip IS NOT NULL OR (kind = 'individual' AND city IS NOT NULL)";
    if (
      db
        .statement(`
      SELECT 1 FROM active WHERE ${hasSensitiveData}
      UNION ALL SELECT 1 FROM reinstatements WHERE ${hasSensitiveData} LIMIT 1
    `)
        .get() !== undefined
    )
      throw invalid();
  }
}
