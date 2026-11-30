/**
 * @fileoverview Indexed LEIE queries within a pinned snapshot.
 * @module services/mirror/snapshot-reader
 */

import {
  ACTIVE_ORDER,
  activeKeys,
  DISCOVERY_KEYS,
  normalizeDiscovery,
  REINSTATEMENT_ORDER,
  reinstatementKeys,
  snapshotKeys,
  supplementKeys,
} from './mirror-schema.js';
import type {
  ActiveRow,
  CategoryCount,
  Dataset,
  DiscoveryFilters,
  DiscoveryPage,
  DiscoveryRows,
  IdentifierType,
  MirrorStatus,
  NameRow,
  RefreshStatus,
  ReinstatementRow,
  SnapshotMetadata,
  SnapshotReader,
  SupplementMonth,
} from './mirror-types.js';
import { type BindValue, MirrorStoreError, type Sqlite } from './sqlite.js';

const activeColumns = [...activeKeys, 'added_in'].join(', ');
const reinstatementColumns = reinstatementKeys.join(', ');
const names =
  'row_id, source_order, kind, last_name, first_name, middle_name, business_name, exclusion_date';

/** Read coverage and latest independent check diagnostics from the surrounding transaction. */
export function readStatus(db: Sqlite): MirrorStatus {
  const raw = db
    .statement<Omit<SnapshotMetadata, 'redacted'> & { redacted: 0 | 1 }>(`
    SELECT ${snapshotKeys.join(', ')}
    FROM snapshot WHERE id = 1
  `)
    .get();
  const refreshStatus = db
    .statement<RefreshStatus>(`
    SELECT last_attempt_at, last_success_at, last_outcome, last_failure_reason
    FROM refresh_status WHERE id = 1
  `)
    .get() ?? {
    last_attempt_at: null,
    last_success_at: null,
    last_outcome: null,
    last_failure_reason: null,
  };
  if (!raw) return { ready: false, supplements: [], additions: [], refreshStatus };
  const supplements = db
    .statement<SupplementMonth>(
      `SELECT ${supplementKeys.join(', ')} FROM supplement_months ORDER BY month`,
    )
    .all();
  return {
    ready: true,
    metadata: { ...raw, redacted: raw.redacted === 1 },
    supplements,
    additions: db
      .statement<SupplementMonth>(
        `SELECT ${supplementKeys.join(', ')} FROM addition_months ORDER BY month`,
      )
      .all(),
    refreshStatus,
  };
}

function search(db: Sqlite, filters: DiscoveryFilters, page: DiscoveryPage): DiscoveryRows {
  const predicates: string[] = [];
  const values: BindValue[] = [];
  if (filters.added_in !== undefined) {
    predicates.push('added_in = ?');
    values.push(filters.added_in);
  }
  if (filters.state !== undefined) {
    predicates.push('state = ?');
    values.push(filters.state.trim().toUpperCase());
  }
  if (filters.category !== undefined) {
    predicates.push(`(${DISCOVERY_KEYS.general} = ? OR ${DISCOVERY_KEYS.specialty} = ?)`);
    const category = normalizeDiscovery(filters.category);
    values.push(category, category);
  }
  if (filters.exclusion_type !== undefined) {
    predicates.push(`${DISCOVERY_KEYS.exclusion_type} = ?`);
    values.push(normalizeDiscovery(filters.exclusion_type));
  }
  if (filters.kind !== undefined) {
    predicates.push('kind = ?');
    values.push(filters.kind);
  }
  if (filters.excluded_from !== undefined) {
    predicates.push('exclusion_date >= ?');
    values.push(filters.excluded_from);
  }
  if (filters.excluded_through !== undefined) {
    predicates.push('exclusion_date <= ?');
    values.push(filters.excluded_through);
  }

  const where = predicates.length ? `WHERE ${predicates.join(' AND ')}` : '';
  const counts = db
    .statement<{ kind: ActiveRow['kind']; total: number }>(
      `SELECT kind, count(*) AS total FROM active ${where} GROUP BY kind`,
    )
    .all(...values);
  const individualTotal = counts.find(({ kind }) => kind === 'individual')?.total ?? 0;
  const entityTotal = counts.find(({ kind }) => kind === 'entity')?.total ?? 0;
  const visibleTotal = entityTotal + (page.includeIndividuals ? individualTotal : 0);
  if (page.offset >= visibleTotal)
    return { active: [], individualTotal, entityTotal, visibleTotal };

  if (!page.includeIndividuals) predicates.push("kind = 'entity'");
  const pageWhere = predicates.length ? `WHERE ${predicates.join(' AND ')}` : '';
  const active = db
    .statement<ActiveRow>(
      `SELECT ${activeColumns} FROM active ${pageWhere} ORDER BY ${ACTIVE_ORDER} LIMIT ? OFFSET ?`,
    )
    .all(...values, page.limit, page.offset);
  return { active, individualTotal, entityTotal, visibleTotal };
}

/** Give the callback an explicitly scoped reader tied to this transaction. */
export function makeSnapshotReader(
  db: Sqlite,
  metadata: SnapshotMetadata,
  { supplements, additions, refreshStatus }: MirrorStatus,
): { reader: SnapshotReader; expire(): void } {
  let active = true;
  function guard(): void {
    if (!active) {
      throw new MirrorStoreError(
        'invalid_snapshot_read',
        'The LEIE snapshot read has already finished.',
      );
    }
  }

  return {
    expire() {
      active = false;
    },
    reader: {
      metadata,
      supplements,
      additions,
      refreshStatus,
      nameRows(dataset: Dataset): Iterable<NameRow> {
        guard();
        const table = dataset === 'active' ? 'active' : 'reinstatements';
        return db.statement<NameRow>(`SELECT ${names} FROM ${table} ORDER BY row_id`).all();
      },
      activeByRowIds(rowIds: readonly number[]): ActiveRow[] {
        guard();
        if (!rowIds.length) return [];
        return db
          .statement<ActiveRow>(`
          SELECT ${activeColumns} FROM active
          WHERE row_id IN (SELECT value FROM json_each(?)) ORDER BY ${ACTIVE_ORDER}
        `)
          .all(JSON.stringify(rowIds));
      },
      reinstatementsByRowIds(rowIds: readonly number[]): ReinstatementRow[] {
        guard();
        if (!rowIds.length) return [];
        return db
          .statement<ReinstatementRow>(`
          SELECT ${reinstatementColumns} FROM reinstatements
          WHERE row_id IN (SELECT value FROM json_each(?)) ORDER BY ${REINSTATEMENT_ORDER}
        `)
          .all(JSON.stringify(rowIds));
      },
      byIdentifier(type: IdentifierType, value: string) {
        guard();
        const column = identifierColumns[type];
        return {
          active: db
            .statement<ActiveRow>(
              `SELECT ${activeColumns} FROM active WHERE ${column} = ? ORDER BY ${ACTIVE_ORDER}`,
            )
            .all(value),
          reinstatements: db
            .statement<ReinstatementRow>(
              `SELECT ${reinstatementColumns} FROM reinstatements WHERE ${column} = ? ORDER BY ${REINSTATEMENT_ORDER}`,
            )
            .all(value),
        };
      },
      search(filters, page) {
        guard();
        return search(db, filters, page);
      },
      categories(): CategoryCount[] {
        guard();
        return db
          .statement<CategoryCount>(`
          SELECT 'general' AS column, general AS label, count(*) AS row_count FROM active GROUP BY general
          UNION ALL
          SELECT 'specialty' AS column, specialty AS label, count(*) AS row_count
          FROM active WHERE specialty IS NOT NULL GROUP BY specialty
          ORDER BY column, label
        `)
          .all();
      },
      exclusionTypes(): string[] {
        guard();
        return db
          .statement<{ exclusion_type: string }>(
            'SELECT DISTINCT exclusion_type FROM active ORDER BY exclusion_type',
          )
          .all()
          .map(({ exclusion_type }) => exclusion_type);
      },
    },
  };
}

const identifierColumns = {
  npi: 'npi',
  upin: 'upin',
  exclusion_id: 'exclusion_id',
} as const satisfies Record<IdentifierType, string>;
