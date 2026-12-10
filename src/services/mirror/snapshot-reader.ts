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
  DiscoveryGroup,
  DiscoveryGroupKey,
  DiscoveryPage,
  DiscoveryRows,
  IdentifierType,
  MirrorStatus,
  NameRow,
  RefreshStatus,
  ReinstatementFilters,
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

interface GroupablePage extends DiscoveryPage {
  groupBy?: readonly DiscoveryGroupKey[] | undefined;
}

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

function search(
  db: Sqlite,
  filters: DiscoveryFilters,
  page: GroupablePage,
): DiscoveryRows<ActiveRow> {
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

  return readDiscoveryPage<ActiveRow>(
    db,
    'active',
    activeColumns,
    ACTIVE_ORDER,
    predicates,
    values,
    page,
  );
}

function categories(db: Sqlite, dataset: Dataset): CategoryCount[] {
  return db
    .statement<CategoryCount>(`
    SELECT 'general' AS column, general AS label, count(*) AS row_count FROM ${dataset} GROUP BY general
    UNION ALL
    SELECT 'specialty' AS column, specialty AS label, count(*) AS row_count
    FROM ${dataset} WHERE specialty IS NOT NULL GROUP BY specialty
    ORDER BY column, label
  `)
    .all();
}

function exclusionTypes(db: Sqlite, dataset: Dataset): string[] {
  return db
    .statement<{ exclusion_type: string }>(
      `SELECT DISTINCT exclusion_type FROM ${dataset} ORDER BY exclusion_type`,
    )
    .all()
    .map(({ exclusion_type }) => exclusion_type);
}

function searchReinstatements(db: Sqlite, filters: ReinstatementFilters, page: GroupablePage) {
  const predicates: string[] = [];
  const values: BindValue[] = [];
  const equalities = {
    supplement_month: filters.supplement_month,
    state: filters.state,
    kind: filters.kind,
  };
  for (const [field, value] of Object.entries(equalities)) {
    if (value === undefined) continue;
    predicates.push(`${field} = ?`);
    values.push(value);
  }
  if (filters.reinstated_from !== undefined) {
    predicates.push('reinstatement_date >= ?');
    values.push(filters.reinstated_from);
  }
  if (filters.reinstated_through !== undefined) {
    predicates.push('reinstatement_date <= ?');
    values.push(filters.reinstated_through);
  }
  /** Retained rows have no normalized columns. Bind the matching published spellings to preserve Unicode matching. */
  if (filters.category !== undefined) {
    const labels = categories(db, 'reinstatements')
      .map(({ label }) => label)
      .filter((label) => normalizeDiscovery(label) === filters.category);
    const set = 'SELECT value FROM json_each(?)';
    predicates.push(`(general IN (${set}) OR specialty IN (${set}))`);
    const boundLabels = JSON.stringify(labels);
    values.push(boundLabels, boundLabels);
  }
  if (filters.exclusion_type !== undefined) {
    const codes = exclusionTypes(db, 'reinstatements').filter(
      (code) => normalizeDiscovery(code) === filters.exclusion_type,
    );
    predicates.push('exclusion_type IN (SELECT value FROM json_each(?))');
    values.push(JSON.stringify(codes));
  }
  return readDiscoveryPage<ReinstatementRow>(
    db,
    'reinstatements',
    reinstatementColumns,
    'reinstatement_date DESC, supplement_month DESC, source_order',
    predicates,
    values,
    page,
  );
}

function readDiscoveryPage<Row extends ActiveRow>(
  db: Sqlite,
  dataset: Dataset,
  columns: string,
  order: string,
  predicates: readonly string[],
  values: BindValue[],
  page: GroupablePage,
): DiscoveryRows<Row> {
  const where = predicates.length ? `WHERE ${predicates.join(' AND ')}` : '';
  if (page.groupBy?.length) {
    return readGroupedPage(db, dataset, where, values, page, [...new Set(page.groupBy)]);
  }
  const counts = db
    .statement<{ kind: ActiveRow['kind']; total: number }>(
      `SELECT kind, count(*) AS total FROM ${dataset} ${where} GROUP BY kind`,
    )
    .all(...values);
  const individualTotal = counts.find(({ kind }) => kind === 'individual')?.total ?? 0;
  const entityTotal = counts.find(({ kind }) => kind === 'entity')?.total ?? 0;
  const visibleTotal = entityTotal + (page.includeIndividuals ? individualTotal : 0);
  if (page.offset >= visibleTotal) return { rows: [], individualTotal, entityTotal, visibleTotal };

  let pageWhere = where;
  if (!page.includeIndividuals) pageWhere = `${where ? `${where} AND` : 'WHERE'} kind = 'entity'`;
  const rows = db
    .statement<Row>(
      `SELECT ${columns} FROM ${dataset} ${pageWhere} ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .all(...values, page.limit, page.offset);
  return { rows, individualTotal, entityTotal, visibleTotal };
}

function readGroupedPage(
  db: Sqlite,
  dataset: Dataset,
  where: string,
  values: BindValue[],
  page: DiscoveryPage,
  keys: readonly DiscoveryGroupKey[],
): DiscoveryRows<never> {
  const dimensions = keys.map((key) =>
    key === 'exclusion_type' && dataset === 'active' ? DISCOVERY_KEYS.exclusion_type : key,
  );
  const select = dimensions.map((column, index) => `${column} AS ${keys[index]}`).join(', ');
  const counted = db
    .statement<DiscoveryGroup>(`
    SELECT ${select}, count(*) FILTER (WHERE kind = 'entity') AS entities,
      count(*) FILTER (WHERE kind = 'individual') AS individuals
    FROM ${dataset} ${where}
    GROUP BY ${dimensions.join(', ')}
  `)
    .all(...values);

  const byKey = new Map<string, DiscoveryGroup>();
  let entityTotal = 0;
  let individualTotal = 0;
  for (const group of counted) {
    /** SQLite's lower() is ASCII-only. Use the same normalization as the authority filter. */
    if (group.exclusion_type != null)
      group.exclusion_type = normalizeDiscovery(group.exclusion_type);
    const key = JSON.stringify(keys.map((field) => group[field]));
    const existing = byKey.get(key);
    if (existing) {
      existing.entities += group.entities;
      existing.individuals += group.individuals;
    } else byKey.set(key, group);
    entityTotal += group.entities;
    individualTotal += group.individuals;
  }
  const groups = [...byKey.values()].sort((left, right) => {
    for (const key of keys) {
      const first = left[key];
      const second = right[key];
      if (first === second) continue;
      if (first == null) return -1;
      if (second == null) return 1;
      return first < second ? -1 : 1;
    }
    return 0;
  });
  return {
    rows: [],
    entityTotal,
    individualTotal,
    visibleTotal: entityTotal + (page.includeIndividuals ? individualTotal : 0),
    grouped: { groups: groups.slice(page.offset, page.offset + page.limit), total: groups.length },
  };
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
        const { rows: active, ...totals } = search(db, filters, page);
        return { active, ...totals };
      },
      searchReinstatements(filters, page) {
        guard();
        return searchReinstatements(db, filters, page);
      },
      categories(dataset = 'active') {
        guard();
        return categories(db, dataset);
      },
      exclusionTypes(dataset = 'active') {
        guard();
        return exclusionTypes(db, dataset);
      },
    },
  };
}

const identifierColumns = {
  npi: 'npi',
  upin: 'upin',
  exclusion_id: 'exclusion_id',
} as const satisfies Record<IdentifierType, string>;
