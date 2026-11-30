/**
 * @fileoverview Portable synchronous SQLite statements and transactions on Node and Bun.
 * @module services/mirror/sqlite
 */

import { lstat, mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { databaseError, McpError } from '@cyanheads/mcp-ts-core/errors';
import { RefreshError } from './refresh-error.js';

export class MirrorStoreError extends Error {
  readonly code: 'invalid_snapshot' | 'invalid_snapshot_read';

  constructor(code: MirrorStoreError['code'], message: string) {
    super(message);
    this.name = 'MirrorStoreError';
    this.code = code;
  }
}

export type BindValue = string | number | null;

interface DriverStatement {
  all(...params: BindValue[]): object[];
  get(...params: BindValue[]): object | null | undefined;
  run(...params: BindValue[]): unknown;
}

interface DriverDatabase {
  close(): void;
  exec(sql: string): unknown;
  prepare(sql: string): DriverStatement;
}

export interface SqliteStatement<Row> {
  all(...params: BindValue[]): Row[];
  get(...params: BindValue[]): Row | undefined;
  run(...params: BindValue[]): void;
}

/** Consistent errors and plain records across both built-in drivers. */
export class Sqlite {
  readonly #db: DriverDatabase;

  constructor(db: DriverDatabase) {
    this.#db = db;
  }

  exec(sql: string): void {
    safeSqlite(() => this.#db.exec(sql));
  }

  statement<Row = never>(sql: string): SqliteStatement<Row> {
    const statement = safeSqlite(() => this.#db.prepare(sql));
    return {
      // Row shapes are declared alongside the parameterized SELECTs over the strict schema.
      all: (...params) =>
        safeSqlite(() => statement.all(...params).map((row) => ({ ...row }) as Row)),
      get: (...params) =>
        safeSqlite(() => {
          const row = statement.get(...params);
          return row == null ? undefined : ({ ...row } as Row);
        }),
      run: (...params) => {
        safeSqlite(() => statement.run(...params));
      },
    };
  }

  transaction<T>(mode: 'read' | 'write', run: () => T): T {
    this.exec(mode === 'read' ? 'BEGIN' : 'BEGIN IMMEDIATE');
    try {
      const result = run();
      this.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.#db.exec('ROLLBACK');
      } catch {
        // A failed SQLite statement can already have rolled back the transaction.
      }
      throw error;
    }
  }

  close(): void {
    safeSqlite(() => this.#db.close());
  }
}

function isBusy(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const sqliteCode =
    'errcode' in error ? error.errcode : 'errno' in error ? error.errno : undefined;
  return typeof sqliteCode === 'number' && (sqliteCode & 0xff) === 5;
}

/** Keep the SQLite driver error and its paths and SQL off external surfaces. */
export function unavailable() {
  return databaseError('The local LEIE mirror database is unavailable.', {
    reason: 'mirror_unavailable',
    recovery: { hint: 'Check the mirror directory and run the local mirror verify command.' },
  });
}

function safeSqlite<T>(run: () => T): T {
  try {
    return run();
  } catch {
    throw unavailable();
  }
}

function unsafePermissions() {
  const { reason, message } = new RefreshError('unsafe_mirror_permissions');
  return databaseError('The local LEIE mirror permissions are unsafe.', {
    reason,
    recovery: { hint: message },
  });
}

async function checkPrivatePath(path: string, kind: 'directory' | 'file', owner: number) {
  try {
    const info = await lstat(path);
    if (
      !(kind === 'directory' ? info.isDirectory() : info.isFile()) ||
      info.uid !== owner ||
      (info.mode & 0o077) !== 0
    ) {
      throw unsafePermissions();
    }
  } catch (error) {
    // Journals may not exist yet or may disappear as a writer closes.
    if (kind === 'file' && error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return;
    }
    throw error;
  }
}

async function openDatabase(path: string, privateData: boolean): Promise<DriverDatabase> {
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const owner = privateData ? process.geteuid?.() : undefined;
    if (owner !== undefined) {
      // Check the final directory before touching its entries. Its ancestors must be trusted.
      await checkPrivatePath(dirname(path), 'directory', owner);
    }
    try {
      // SQLite honors the existing file's mode when creating its WAL and rollback journals.
      await (await open(path, 'ax', 0o600)).close();
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    }
    if (owner !== undefined) {
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        await checkPrivatePath(path + suffix, 'file', owner);
      }
    }
    if (process.versions.bun) {
      const specifier = 'bun:sqlite';
      const { Database } = (await import(specifier)) as {
        Database: new (filename: string, options: { strict: boolean }) => DriverDatabase;
      };
      return new Database(path, { strict: true });
    }
    const { DatabaseSync } = await import('node:sqlite');
    return new DatabaseSync(path);
  } catch (error) {
    if (error instanceof McpError) throw error;
    throw unavailable();
  }
}

/** Open a data database with a bounded wait for concurrent schema or snapshot writers. */
export async function openSqlite(path: string, privateData = false): Promise<Sqlite> {
  const db = new Sqlite(await openDatabase(path, privateData));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA foreign_keys = ON');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Hold a separate database's write transaction until the caller closes the connection. */
export async function acquireSqliteLock(
  path: string,
  privateData: boolean,
): Promise<{ close(): void } | undefined> {
  const db = await openDatabase(path, privateData);
  try {
    db.exec('PRAGMA busy_timeout = 0');
    db.exec('BEGIN IMMEDIATE');
    return { close: () => safeSqlite(() => db.close()) };
  } catch (error) {
    safeSqlite(() => db.close());
    if (isBusy(error)) return undefined;
    throw unavailable();
  }
}
