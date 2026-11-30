/**
 * @fileoverview LEIE SQLite schema shared by mirror reads and publication.
 * @module services/mirror/mirror-schema
 */

import type {
  ActiveRow,
  ReinstatementRow,
  SnapshotMetadata,
  SupplementMonth,
} from './mirror-types.js';
import { MirrorStoreError, type Sqlite } from './sqlite.js';

// STRICT tables let the adapter preserve TEXT identifiers and numeric row ordinals across drivers.
const rowColumns = {
  row_id: 'INTEGER PRIMARY KEY',
  source_order: 'INTEGER NOT NULL',
  exclusion_id: 'TEXT NOT NULL',
  kind: "TEXT NOT NULL CHECK (kind IN ('individual', 'entity'))",
  general: 'TEXT NOT NULL',
  exclusion_type: 'TEXT NOT NULL',
  exclusion_date: 'TEXT NOT NULL',
  last_name: 'TEXT',
  first_name: 'TEXT',
  middle_name: 'TEXT',
  business_name: 'TEXT',
  specialty: 'TEXT',
  npi: 'TEXT',
  upin: 'TEXT',
  birth_year: 'INTEGER',
  dob: 'TEXT',
  address: 'TEXT',
  city: 'TEXT',
  state: 'TEXT',
  zip: 'TEXT',
  waiver_date: 'TEXT',
  waiver_state: 'TEXT',
} satisfies Record<keyof Omit<ActiveRow, 'added_in'>, string>;

const reinstatementColumns = {
  ...rowColumns,
  reinstatement_date: 'TEXT NOT NULL',
  supplement_month: 'TEXT NOT NULL REFERENCES supplement_months(month) ON DELETE CASCADE',
} satisfies Record<keyof Omit<ReinstatementRow, 'added_in'>, string>;

const snapshotColumns = {
  snapshot_id: 'TEXT NOT NULL',
  list_as_of: 'TEXT NOT NULL',
  actions_through: 'TEXT NOT NULL',
  redacted: 'INTEGER NOT NULL CHECK (redacted IN (0, 1))',
  active_last_modified: 'TEXT NOT NULL',
  active_digest: 'TEXT NOT NULL',
  active_raw_count: 'INTEGER NOT NULL',
  active_row_count: 'INTEGER NOT NULL',
  reinstatement_row_count: 'INTEGER NOT NULL',
  active_etag: 'TEXT',
} satisfies Record<keyof SnapshotMetadata, string>;

const supplementColumns = {
  month: 'TEXT PRIMARY KEY',
  url: 'TEXT NOT NULL',
  etag: 'TEXT',
  last_modified: 'TEXT',
  digest: 'TEXT NOT NULL',
  raw_count: 'INTEGER NOT NULL',
  row_count: 'INTEGER NOT NULL',
} satisfies Record<keyof SupplementMonth, string>;

function keys<T extends object>(value: T): (keyof T & string)[] {
  return Object.keys(value) as (keyof T & string)[];
}

export const activeKeys = keys(rowColumns);
export const reinstatementKeys = keys(reinstatementColumns);
export const snapshotKeys = keys(snapshotColumns);
export const supplementKeys = keys(supplementColumns);

export const ACTIVE_ORDER = 'exclusion_date DESC, source_order';
export const REINSTATEMENT_ORDER = 'exclusion_date DESC, supplement_month DESC, source_order';

export const DISCOVERY_KEYS = {
  general: 'general_key',
  specialty: 'specialty_key',
  exclusion_type: 'exclusion_type_key',
} as const;

/** Use the same Unicode case normalization for indexed keys and bound predicates. */
export function normalizeDiscovery(value: string): string {
  return value.trim().toLowerCase();
}

const schemaVersion = 2;

function addAttributionSchema(db: Sqlite): void {
  db.exec(`
    CREATE TABLE addition_months (${definitions(supplementColumns)}) STRICT;
    CREATE TABLE addition_groups (
      month TEXT NOT NULL REFERENCES addition_months(month) ON DELETE CASCADE,
      group_key TEXT NOT NULL,
      occurrences INTEGER NOT NULL CHECK (occurrences > 0),
      PRIMARY KEY (month, group_key)
    ) STRICT;
    ALTER TABLE active ADD COLUMN added_in TEXT;
    CREATE INDEX active_added_in ON active(added_in, ${ACTIVE_ORDER}) WHERE added_in IS NOT NULL;
    PRAGMA user_version = ${schemaVersion};
  `);
}

function definitions(columns: Record<string, string>): string {
  return Object.entries(columns)
    .map(([name, type]) => `${name} ${type}`)
    .join(', ');
}

/** Initialize the data file once under a schema write lock. */
export function ensureSchema(db: Sqlite): void {
  const schemaVersionQuery = db.statement<{ user_version: number }>('PRAGMA user_version');
  const detectedVersion = schemaVersionQuery.get()?.user_version;
  if (detectedVersion === schemaVersion) return;
  if (detectedVersion !== 0 && detectedVersion !== 1) {
    throw new MirrorStoreError('invalid_snapshot', 'The LEIE database schema is unsupported.');
  }

  if (detectedVersion === 0) db.exec('PRAGMA journal_mode = WAL');
  db.transaction('write', () => {
    // Another process may have initialized the schema while this connection waited.
    const lockedVersion = schemaVersionQuery.get()?.user_version;
    if (lockedVersion === schemaVersion) return;
    if (lockedVersion === 1) {
      addAttributionSchema(db);
      return;
    }
    if (lockedVersion !== 0)
      throw new MirrorStoreError('invalid_snapshot', 'The LEIE database schema is unsupported.');
    db.exec(`
      CREATE TABLE active (
        ${definitions(rowColumns)},
        ${DISCOVERY_KEYS.general} TEXT NOT NULL,
        ${DISCOVERY_KEYS.specialty} TEXT,
        ${DISCOVERY_KEYS.exclusion_type} TEXT NOT NULL
      ) STRICT;
      CREATE TABLE supplement_months (${definitions(supplementColumns)}) STRICT;
      CREATE TABLE reinstatements (${definitions(reinstatementColumns)}) STRICT;
      CREATE TABLE snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), ${definitions(snapshotColumns)}) STRICT;
      CREATE TABLE refresh_status (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        last_attempt_at TEXT,
        last_success_at TEXT,
        last_outcome TEXT CHECK (last_outcome IN ('success', 'failed')),
        last_failure_reason TEXT
      ) STRICT;
      CREATE UNIQUE INDEX active_order ON active(source_order);
      CREATE UNIQUE INDEX reinstatements_order ON reinstatements(supplement_month, source_order);
      CREATE INDEX active_date ON active(${ACTIVE_ORDER});
      CREATE INDEX active_kind ON active(kind, ${ACTIVE_ORDER});
      CREATE INDEX active_state ON active(state, ${ACTIVE_ORDER});
      CREATE INDEX active_general ON active(${DISCOVERY_KEYS.general}, ${ACTIVE_ORDER});
      CREATE INDEX active_specialty ON active(${DISCOVERY_KEYS.specialty}, ${ACTIVE_ORDER});
      CREATE INDEX active_exclusion_type ON active(${DISCOVERY_KEYS.exclusion_type}, ${ACTIVE_ORDER});
      CREATE INDEX active_npi ON active(npi, ${ACTIVE_ORDER}) WHERE npi IS NOT NULL;
      CREATE INDEX active_upin ON active(upin, ${ACTIVE_ORDER}) WHERE upin IS NOT NULL;
      CREATE INDEX active_exclusion_id ON active(exclusion_id, ${ACTIVE_ORDER});
      CREATE INDEX reinstatements_npi ON reinstatements(npi, ${REINSTATEMENT_ORDER}) WHERE npi IS NOT NULL;
      CREATE INDEX reinstatements_upin ON reinstatements(upin, ${REINSTATEMENT_ORDER}) WHERE upin IS NOT NULL;
      CREATE INDEX reinstatements_exclusion_id ON reinstatements(exclusion_id, ${REINSTATEMENT_ORDER});
    `);
    addAttributionSchema(db);
  });
}
