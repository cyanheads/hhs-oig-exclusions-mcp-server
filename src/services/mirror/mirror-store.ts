/**
 * @fileoverview The persistent LEIE snapshot store.
 * @module services/mirror/mirror-store
 */

import { join } from 'node:path';
import { types } from 'node:util';
import type { ServerConfig } from '../../config/server-config.js';
import { ensureSchema } from './mirror-schema.js';
import type { MirrorStore, RefreshCheck, SnapshotReader } from './mirror-types.js';
import { publishSnapshot, verifySnapshot } from './publish-snapshot.js';
import { makeSnapshotReader, readStatus } from './snapshot-reader.js';
import { acquireSqliteLock, MirrorStoreError, openSqlite, unavailable } from './sqlite.js';

export type {
  ActiveRow,
  CategoryCount,
  Dataset,
  DiscoveryFilters,
  DiscoveryPage,
  DiscoveryRows,
  IdentifierType,
  MirrorCandidate,
  MirrorStatus,
  MirrorStore,
  NameRow,
  RefreshCheck,
  RefreshStatus,
  ReinstatementRow,
  SnapshotMetadata,
  SnapshotReader,
  SourceRows,
  SubjectKind,
  SupplementMonth,
} from './mirror-types.js';

export { MirrorStoreError } from './sqlite.js';

/** Use one directory-wide writer lock across both redaction modes. Close it in finally. */
export function acquireRefreshLock(mirrorDir: string): Promise<{ close(): void } | undefined> {
  return acquireSqliteLock(join(mirrorDir, 'refresh-lock.sqlite'));
}

function invalidRead(): MirrorStoreError {
  return new MirrorStoreError(
    'invalid_snapshot_read',
    'A LEIE snapshot callback must return a value synchronously.',
  );
}

/** Open the selected persistent redaction mode, including on first boot. */
export async function openMirrorStore(config: ServerConfig): Promise<MirrorStore> {
  const { mirrorDir, redactPii } = config;
  const db = await openSqlite(join(mirrorDir, redactPii ? 'redacted.sqlite' : 'full.sqlite'));
  try {
    ensureSchema(db);
  } catch {
    db.close();
    throw unavailable();
  }

  return {
    withSnapshot<T>(read: (snapshot: SnapshotReader) => T): T | undefined {
      if (types.isAsyncFunction(read)) throw invalidRead();
      return db.transaction('read', () => {
        const status = readStatus(db);
        if (!status.metadata) return;
        const { reader, expire } = makeSnapshotReader(db, status.metadata, status);
        try {
          const value = read(reader);
          if (
            value === undefined ||
            (value !== null &&
              (typeof value === 'object' || typeof value === 'function') &&
              'then' in value)
          )
            throw invalidRead();
          return value;
        } finally {
          expire();
        }
      });
    },
    getStatus() {
      return db.transaction('read', () => readStatus(db));
    },
    publish(candidate) {
      publishSnapshot(db, candidate, redactPii);
    },
    recordCheck(check: RefreshCheck) {
      const attempt = new Date(check.attemptedAt).toISOString();
      const success =
        check.outcome === 'success'
          ? new Date(check.succeededAt ?? check.attemptedAt).toISOString()
          : null;
      const reason =
        check.outcome === 'failed'
          ? /^[a-z][a-z_]{0,63}$/.test(check.reason)
            ? check.reason
            : 'refresh_failed'
          : null;
      db.statement(`
        INSERT INTO refresh_status (id, last_attempt_at, last_success_at, last_outcome, last_failure_reason)
        VALUES (1, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          last_attempt_at = excluded.last_attempt_at,
          last_success_at = coalesce(excluded.last_success_at, refresh_status.last_success_at),
          last_outcome = excluded.last_outcome,
          last_failure_reason = excluded.last_failure_reason
      `).run(attempt, success, check.outcome, reason);
    },
    verify() {
      return db.transaction('read', () => {
        const status = readStatus(db);
        verifySnapshot(db, status, redactPii);
        return status;
      });
    },
    close() {
      db.close();
    },
  };
}
