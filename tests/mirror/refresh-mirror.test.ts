/** @fileoverview Mirror refresh against synthetic HTTP and a real temporary SQLite store. */
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdtemp, open, readdir, readFile, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { projectActive } from '../../src/services/leie/response.js';
import { parseLeieCsv } from '../../src/services/mirror/leie-csv.js';
import { openMirrorStore } from '../../src/services/mirror/mirror-store.js';
import { refreshMirror } from '../../src/services/mirror/refresh-mirror.js';
import { closeServingMirror } from '../../src/services/mirror/serving-mirror.js';
import { openSqlite } from '../../src/services/mirror/sqlite.js';
import { activeUrl, additionUrl, address, csv, npi, person } from '../helpers/synthetic-leie.js';

const octoberUrl = 'https://oig.hhs.gov/exclusions/downloadables/2026/2610rein.csv';
const novemberUrl = 'https://oig.hhs.gov/exclusions/downloadables/2026/2611rein.csv';
const manifestUrl = 'https://oig.hhs.gov/exclusions/leie-database-supplement-downloads/';
const modified = 'Sun, 06 Dec 2026 00:00:00 GMT';
const personExclusionId = 'e7df1f4c3107374c';
const signal = new AbortController().signal;

function syntheticFeed(withAdditions = false) {
  let octListed = true;
  const firstEdition = [person, person, { ...person, ADDRESS: 'DIFFERENT SYNTHETIC STREET' }];
  const sources = new Map([
    [activeUrl, { body: csv(firstEdition), etag: '"active1"', lastModified: modified }],
    [
      octoberUrl,
      {
        body: csv([{ BUSNAME: 'Synthetic October Entity', REINDATE: '20261005' }]),
        etag: '"oct1"',
      },
    ],
    [novemberUrl, { body: csv([{ ...person, REINDATE: '20261106' }]), etag: '"nov1"' }],
  ]);
  const novemberAddition = additionUrl('2026-11');
  if (withAdditions) sources.set(novemberAddition, { body: csv([person]), etag: '"addition1"' });
  function respond(input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) {
    expect(init?.redirect).toBe('manual');
    if (input === manifestUrl) {
      return new Response(`<h3>12-06-2026</h3><p>Last Update</p>
        <a href="${activeUrl}">11-2026 Updated LEIE Database</a>
        ${octListed ? `<li>10-2026 Reinstatements <a href="${octoberUrl}">Download</a></li>` : ''}
        <li>11-2026 Reinstatements <a href="${novemberUrl}">Download</a></li>
        ${withAdditions ? `<li>11-2026 Exclusions <a href="${novemberAddition}">Download</a></li>` : ''}`);
    }
    if (
      typeof input !== 'string' ||
      ![activeUrl, octoberUrl, novemberUrl, novemberAddition].includes(input)
    ) {
      throw new Error(`Unexpected synthetic download: ${String(input)}`);
    }
    const source = sources.get(input);
    if (!source) return new Response(null, { status: 404 });
    const conditional = new Headers(init?.headers).get('If-None-Match');
    if (conditional === source.etag) return new Response(null, { status: 304 });
    const headers = new Headers({ etag: source.etag });
    if (source.lastModified) headers.set('last-modified', source.lastModified);
    return new Response(source.body, { headers });
  }
  const requests = vi.fn<typeof globalThis.fetch>(async (input, init) => respond(input, init));
  vi.stubGlobal('fetch', requests);
  return {
    sources,
    requests,
    respond,
    dropOctober: () => {
      octListed = false;
    },
  };
}

let mirrorDir: string;
const config = (redactPii = true) => ({ mirrorDir, redactPii });
const update = (operation: 'init' | 'refresh', redactPii = true) =>
  refreshMirror(config(redactPii), operation, signal);

function cli(command: 'unknown' | 'verify', redactPii = true) {
  const entry = fileURLToPath(new URL('../../src/cli/mirror.ts', import.meta.url));
  return spawnSync('bun', [entry, command], {
    env: { ...process.env, OIG_MIRROR_DIR: mirrorDir, OIG_REDACT_PII: String(redactPii) },
    encoding: 'utf8',
    timeout: 3000,
  });
}

beforeEach(async () => {
  mirrorDir = await mkdtemp(join(tmpdir(), 'oig-refresh-test-'));
});

afterEach(async () => {
  await closeServingMirror();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(mirrorDir, { recursive: true, force: true });
});

describe('LEIE generation refresh', () => {
  it.each(['manifest', 'active', 'supplement', 'generation'] as const)(
    'cancels an oversized decoded stream and retains the snapshot at the %s limit',
    async (limit) => {
      const feed = syntheticFeed();
      const original = await update('init');
      const cancel = vi.fn();
      let chunks = 0;
      const oversizedUrl =
        limit === 'manifest' ? manifestUrl : limit === 'active' ? activeUrl : novemberUrl;
      feed.requests.mockImplementation(async (input, init) =>
        input === oversizedUrl
          ? new Response(
              new ReadableStream<Uint8Array>({
                pull(controller) {
                  controller.enqueue(new Uint8Array(3));
                  if (++chunks === 8) controller.close();
                },
                cancel,
              }),
              { headers: { 'content-length': '3', 'content-encoding': 'gzip' } },
            )
          : feed.respond(input, init),
      );
      const manifestBytes = (await feed.respond(manifestUrl, { redirect: 'manual' }).arrayBuffer())
        .byteLength;
      await expect(
        refreshMirror(config(), 'refresh', signal, {
          manifestBytes: limit === 'manifest' ? 3 : manifestBytes,
          activeBytes: limit === 'active' ? 3 : 1,
          supplementBytes: limit === 'supplement' ? 3 : 24,
          generationBytes: manifestBytes + (limit === 'generation' ? 3 : 24),
        }),
      ).rejects.toMatchObject({ reason: 'source_size_exceeded' });
      expect(cancel).toHaveBeenCalledOnce();
      expect(chunks).toBeLessThan(8);
      const store = await openMirrorStore(config());
      try {
        expect(store.verify()).toMatchObject({
          metadata: original.metadata,
          supplements: original.supplements,
          refreshStatus: { last_outcome: 'failed', last_failure_reason: 'source_size_exceeded' },
        });
      } finally {
        store.close();
      }
      vi.stubEnv('OIG_MIRROR_DIR', mirrorDir);
      vi.stubEnv('OIG_REDACT_PII', 'true');
      const status = await runToolContract(listReferenceTool, { topic: 'mirror_status' });
      expect(status.structuredContent).toMatchObject({
        snapshot_id: original.metadata?.snapshot_id,
        mirror_status: { ready: true, last_failure_reason: 'source_size_exceeded' },
      });
      const [block] = status.content;
      if (block?.type !== 'text') throw new Error('Expected a mirror status text block');
      expect(JSON.parse(block.text)).toEqual(status.structuredContent);
    },
  );

  it('accepts decoded bodies that exactly meet both byte limits', async () => {
    const feed = syntheticFeed();
    const manifestBytes = (await feed.respond(manifestUrl, { redirect: 'manual' }).arrayBuffer())
      .byteLength;
    await update('init');
    await expect(
      refreshMirror(config(), 'refresh', signal, {
        manifestBytes,
        activeBytes: 1,
        supplementBytes: 1,
        generationBytes: manifestBytes * 2,
      }),
    ).resolves.toMatchObject({ ready: true, refreshStatus: { last_outcome: 'success' } });
  });

  it.each([
    'database permissions',
    'directory permissions',
    'WAL permissions',
    'SHM permissions',
    'symlink',
  ] as const)('rejects unsafe full-detail %s before reading SQLite on POSIX', async (target) => {
    if (process.platform === 'win32') return;
    syntheticFeed();
    const initial = await update('init', false);
    const dbPath = join(mirrorDir, 'full.sqlite');
    if (target === 'database permissions') await chmod(dbPath, 0o644);
    if (target === 'directory permissions') await chmod(mirrorDir, 0o755);
    const sidecar =
      target === 'WAL permissions'
        ? `${dbPath}-wal`
        : target === 'SHM permissions'
          ? `${dbPath}-shm`
          : undefined;
    if (sidecar) {
      await (await open(sidecar, 'a', 0o600)).close();
      await chmod(sidecar, 0o644);
    }
    if (target === 'symlink') {
      await rename(dbPath, `${dbPath}.backup`);
      await symlink(`${dbPath}.backup`, dbPath);
    }
    const opened = openMirrorStore(config(false)).then((store) => {
      store.close();
    });
    await expect(opened).rejects.toMatchObject({
      data: {
        reason: 'unsafe_mirror_permissions',
        recovery: { hint: expect.stringContaining('0700') },
      },
    });
    const verified = cli('verify', false);
    expect(verified).toMatchObject({
      status: 1,
      stdout: '',
      stderr: expect.stringMatching(/^unsafe_mirror_permissions:.*0600/),
    });
    expect(verified.stderr).not.toContain(mirrorDir);
    expect(verified.stderr).not.toContain(address);
    if (target === 'database permissions') {
      vi.stubEnv('OIG_MIRROR_DIR', mirrorDir);
      vi.stubEnv('OIG_REDACT_PII', 'false');
      const status = await runToolContract(listReferenceTool, { topic: 'mirror_status' });
      expect(status).toMatchObject({
        isError: true,
        structuredContent: {
          error: {
            data: {
              reason: 'unsafe_mirror_permissions',
              recovery: { hint: expect.stringContaining('0600') },
            },
          },
        },
      });
      const [block] = status.content;
      if (block?.type !== 'text') throw new Error('Expected a mirror permissions text block');
      expect(block.text).toContain('unsafe_mirror_permissions');
      expect(block.text).toContain('0600');
      expect(block.text).not.toContain(mirrorDir);
      expect(block.text).not.toContain(address);
    }
    if (target === 'symlink') {
      await rm(dbPath);
      await rename(`${dbPath}.backup`, dbPath);
    }
    await chmod(mirrorDir, 0o700);
    await chmod(dbPath, 0o600);
    if (sidecar) await chmod(sidecar, 0o600);
    const repaired = await openMirrorStore(config(false));
    try {
      expect(repaired.verify().metadata).toEqual(initial.metadata);
    } finally {
      repaired.close();
    }
  });

  it('keeps cold, failed and successful states distinct and checks preconditions before I/O', async () => {
    const feed = syntheticFeed();
    const store = await openMirrorStore(config());
    try {
      expect(store.getStatus()).toMatchObject({
        ready: false,
        supplements: [],
        refreshStatus: { last_outcome: null },
      });
      expect(
        store.withSnapshot(() => {
          throw new Error('cold reader ran');
        }),
      ).toBeUndefined();
      await expect(update('refresh')).rejects.toMatchObject({ reason: 'mirror_uninitialized' });
      expect(feed.requests).not.toHaveBeenCalled();

      feed.requests.mockResolvedValueOnce(new Response(null, { status: 404 }));
      await expect(update('init')).rejects.toMatchObject({ reason: 'upstream_unavailable' });
      expect(store.getStatus()).toMatchObject({
        ready: false,
        refreshStatus: {
          last_outcome: 'failed',
          last_failure_reason: 'upstream_unavailable',
          last_success_at: null,
        },
      });

      await expect(update('init')).resolves.toMatchObject({
        ready: true,
        metadata: {
          active_raw_count: 3,
          active_row_count: 2,
          list_as_of: '2026-12-06',
          actions_through: '2026-11-30',
          reinstatement_row_count: 2,
        },
        refreshStatus: { last_outcome: 'success', last_failure_reason: null },
      });
      feed.requests.mockClear();
      await expect(update('init')).rejects.toMatchObject({ reason: 'already_initialized' });
      expect(feed.requests).not.toHaveBeenCalled();
    } finally {
      store.close();
    }
  });

  it('revalidates each retained file and keeps the generation across an all-304 refresh', async () => {
    const feed = syntheticFeed();
    const original = await update('init');
    feed.requests.mockClear();
    const refreshed = await update('refresh');
    expect(refreshed.metadata).toEqual(original.metadata);
    expect(refreshed.supplements).toEqual(original.supplements);
    expect(
      feed.requests.mock.calls.map(([url, init]) => [
        url,
        new Headers(init?.headers).get('If-None-Match'),
      ]),
    ).toEqual([
      [manifestUrl, null],
      [activeUrl, '"active1"'],
      [octoberUrl, '"oct1"'],
      [novemberUrl, '"nov1"'],
      [manifestUrl, null],
      [activeUrl, '"active1"'],
    ]);
  });

  it('replaces only the changed supplement and drops months removed from the manifest', async () => {
    const feed = syntheticFeed();
    const original = await update('init');
    feed.dropOctober();
    feed.requests.mockClear();
    feed.sources.set(novemberUrl, {
      body: csv([{ ...person, REINDATE: '20261117' }]),
      etag: '"nov2"',
    });
    const refreshed = await update('refresh');
    expect(refreshed.metadata?.snapshot_id).not.toBe(original.metadata?.snapshot_id);
    expect(refreshed.metadata?.active_digest).toBe(original.metadata?.active_digest);
    expect(refreshed.supplements).toMatchObject([
      { month: '2026-11', etag: '"nov2"', row_count: 1 },
    ]);
    expect(feed.requests.mock.calls.map(([url]) => url)).not.toContain(octoberUrl);
    const store = await openMirrorStore(config());
    try {
      expect(
        store.withSnapshot((reader) => reader.byIdentifier('npi', npi).reinstatements),
      ).toMatchObject([{ reinstatement_date: '2026-11-17', supplement_month: '2026-11' }]);
      expect(store.verify().metadata?.reinstatement_row_count).toBe(1);
    } finally {
      store.close();
    }
  });

  it.each([
    'upstream_unavailable',
    'invalid_csv',
    'active_count_changed',
    'invalid_validator',
  ] as const)('keeps committed rows and metadata on %s', async (reason) => {
    const feed = syntheticFeed();
    const original = await update('init');
    if (reason === 'upstream_unavailable') feed.sources.delete(novemberUrl);
    if (reason === 'invalid_csv') {
      feed.sources.set(novemberUrl, { body: csv([person]), etag: '"nov2"' });
    }
    if (reason === 'active_count_changed') {
      feed.sources.set(activeUrl, {
        body: csv([person]),
        etag: '"active2"',
        lastModified: modified,
      });
    }
    if (reason === 'invalid_validator') {
      feed.requests.mockImplementation(async (input, init) =>
        input === novemberUrl
          ? new Response(null, { status: 304, headers: { etag: '"nov2"' } })
          : feed.respond(input, init),
      );
    }
    await expect(update('refresh')).rejects.toMatchObject({ reason });
    const store = await openMirrorStore(config());
    try {
      expect(store.verify()).toMatchObject({
        ready: true,
        metadata: original.metadata,
        supplements: original.supplements,
        refreshStatus: {
          last_outcome: 'failed',
          last_failure_reason: reason,
          last_success_at: original.refreshStatus.last_success_at,
        },
      });
      expect(store.withSnapshot((reader) => reader.byIdentifier('npi', npi).active)).toHaveLength(
        2,
      );
    } finally {
      store.close();
    }
  });

  it('retries an edition that changes between the two manifest reads', async () => {
    const feed = syntheticFeed();
    let pageReads = 0;
    feed.requests.mockImplementation(async (input, init) => {
      if (input === manifestUrl && ++pageReads === 2) feed.dropOctober();
      return feed.respond(input, init);
    });
    const status = await update('init');
    expect(pageReads).toBe(4);
    expect(status.supplements).toMatchObject([{ month: '2026-11' }]);
    expect(status.metadata?.reinstatement_row_count).toBe(1);
  });

  it('rejects a consistently conflicting active file date without publishing', async () => {
    const feed = syntheticFeed();
    feed.sources.set(activeUrl, {
      body: csv([person]),
      etag: '"different-edition"',
      lastModified: 'Mon, 07 Dec 2026 00:00:00 GMT',
    });
    await expect(update('init')).rejects.toMatchObject({ reason: 'edition_changed' });
    expect(feed.requests.mock.calls.map(([url]) => url)).toEqual([
      manifestUrl,
      activeUrl,
      manifestUrl,
      activeUrl,
      manifestUrl,
      activeUrl,
    ]);
    const store = await openMirrorStore(config());
    try {
      expect(store.getStatus()).toMatchObject({
        ready: false,
        refreshStatus: { last_failure_reason: 'edition_changed' },
      });
    } finally {
      store.close();
    }
  });

  it('accepts exactly two percent change in raw active rows and rejects the next larger change', async () => {
    const feed = syntheticFeed();
    const setActiveCount = (count: number) =>
      feed.sources.set(activeUrl, {
        body: csv(Array.from({ length: count }, () => person)),
        etag: `"active-${count}"`,
        lastModified: modified,
      });
    setActiveCount(50);
    await update('init');
    setActiveCount(51);
    const accepted = await update('refresh');
    expect(accepted.metadata).toMatchObject({ active_raw_count: 51, active_row_count: 1 });
    setActiveCount(53);
    await expect(update('refresh')).rejects.toMatchObject({ reason: 'active_count_changed' });
    const store = await openMirrorStore(config());
    try {
      expect(store.getStatus().metadata).toEqual(accepted.metadata);
    } finally {
      store.close();
    }
  });

  it('rejects a 304 on a newly listed supplement with no reusable source', async () => {
    const feed = syntheticFeed();
    feed.requests.mockImplementation(async (input, init) =>
      input === novemberUrl ? new Response(null, { status: 304 }) : feed.respond(input, init),
    );
    await expect(update('init')).rejects.toMatchObject({ reason: 'invalid_validator' });
    const store = await openMirrorStore(config());
    try {
      expect(store.getStatus()).toMatchObject({ ready: false, supplements: [] });
    } finally {
      store.close();
    }
  });

  it('keeps the old generation pinned through a commit and exposes the new rows on the next read', async () => {
    syntheticFeed();
    const original = await update('init');
    if (!original.metadata) throw new Error('Expected an initialized synthetic snapshot');
    const replacement = await parseLeieCsv(
      new TextEncoder().encode(csv([{ BUSNAME: 'Synthetic Replacement' }])),
      { redactPii: true, signal },
    );
    const metadata = {
      ...original.metadata,
      snapshot_id: 'synthetic-next-generation',
      active_digest: replacement.digest,
      active_raw_count: 1,
      active_row_count: 1,
    };
    const reader = await openMirrorStore(config());
    const writer = await openMirrorStore(config());
    try {
      expect(
        reader.withSnapshot((snapshot) => {
          expect(snapshot.metadata).toEqual(original.metadata);
          writer.publish({
            metadata,
            active: { kind: 'replace', rows: replacement.rows },
            additions: [],
            supplements: original.supplements.map((month) => ({
              metadata: month,
              source: { kind: 'reuse' },
            })),
          });
          expect(snapshot.byIdentifier('npi', npi).reinstatements).toHaveLength(1);
          return snapshot.byIdentifier('npi', npi).active.map((row) => row.last_name);
        }),
      ).toEqual(['SYNTHWICK', 'SYNTHWICK']);
      expect(
        reader.withSnapshot((snapshot) => ({
          metadata: snapshot.metadata,
          active: [...snapshot.nameRows('active')].map((row) => row.business_name),
        })),
      ).toEqual({ metadata, active: ['Synthetic Replacement'] });
    } finally {
      writer.close();
      reader.close();
    }
  });

  it('aborts a pending refresh, releases the same-process lock and rejects concurrent refresh before fetch', async () => {
    const feed = syntheticFeed();
    const entered = Promise.withResolvers<void>();
    const caller = new AbortController();
    feed.requests.mockImplementationOnce(async (_input, init) => {
      entered.resolve();
      await new Promise<never>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
      throw new Error('Unreachable');
    });
    const pending = refreshMirror(config(), 'init', caller.signal);
    try {
      await entered.promise;
      await expect(update('init', false)).rejects.toMatchObject({ reason: 'mirror_busy' });
      expect(feed.requests).toHaveBeenCalledTimes(1);
    } finally {
      caller.abort();
      await expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
    }
    await expect(update('init')).resolves.toMatchObject({ ready: true });
  });

  it('rejects refresh while a separate process holds the lock and recovers after its exit', async () => {
    const feed = syntheticFeed();
    const storeModule = new URL('../../src/services/mirror/mirror-store.ts', import.meta.url).href;
    const child = spawn(
      'bun',
      [
        '--eval',
        `
      import { acquireRefreshLock } from ${JSON.stringify(storeModule)};
      const lock = await acquireRefreshLock(process.env.OIG_MIRROR_DIR);
      if (!lock) throw new Error('Expected the synthetic lock to be free');
      // Keep SQLite reachable until the parent finishes checking contention.
      process.stdin.once('end', () => lock.close());
      process.stdin.resume();
      process.stdout.write('locked');
    `,
      ],
      {
        env: { ...process.env, OIG_MIRROR_DIR: mirrorDir },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    const exited = once(child, 'exit');
    try {
      const first = await Promise.race([
        once(child.stdout, 'data').then(([chunk]) => String(chunk)),
        exited.then(([code]) => `exited ${code}`),
      ]);
      expect(first).toBe('locked');
      await expect(update('init')).rejects.toMatchObject({ reason: 'mirror_busy' });
      expect(feed.requests).not.toHaveBeenCalled();
    } finally {
      child.stdin.end();
      expect(await exited).toEqual([0, null]);
    }
    await expect(update('init')).resolves.toMatchObject({ ready: true });
  });

  it('rolls back a SQLite failure after deleting prior active rows', async () => {
    const feed = syntheticFeed();
    const original = await update('init');
    const db = await openSqlite(join(mirrorDir, 'redacted.sqlite'));
    try {
      db.exec(`CREATE TRIGGER reject_next_snapshot BEFORE INSERT ON snapshot
        BEGIN SELECT RAISE(ABORT, 'synthetic publish failure'); END`);
      feed.dropOctober();
      feed.sources.set(activeUrl, {
        body: csv([
          { BUSNAME: 'Synthetic Replacement One' },
          { BUSNAME: 'Synthetic Replacement Two' },
          { BUSNAME: 'Synthetic Replacement Three' },
        ]),
        etag: '"active2"',
        lastModified: modified,
      });
      await expect(update('refresh')).rejects.toMatchObject({ reason: 'store_failure' });
      const store = await openMirrorStore(config());
      try {
        expect(store.verify()).toMatchObject({
          metadata: original.metadata,
          supplements: original.supplements,
        });
        expect(store.withSnapshot((reader) => reader.byIdentifier('npi', npi).active)).toHaveLength(
          2,
        );
      } finally {
        store.close();
      }
      db.exec('DROP TRIGGER reject_next_snapshot');
      const next = await update('refresh');
      expect(next.metadata).toMatchObject({ active_row_count: 3, reinstatement_row_count: 1 });
    } finally {
      db.close();
    }
  });

  it('separates import modes and independently projects full-detail rows in redacted serving', async () => {
    const feed = syntheticFeed();
    await update('init');
    const redacted = await openMirrorStore(config());
    const full = await openMirrorStore(config(false));
    try {
      expect(full.getStatus().ready).toBe(false);
      await expect(update('refresh', false)).rejects.toMatchObject({
        reason: 'mirror_uninitialized',
      });
      const rows = redacted.withSnapshot((reader) =>
        reader.byIdentifier('exclusion_id', personExclusionId),
      );
      const restricted = {
        dob: null,
        address: null,
        city: null,
        zip: null,
        birth_year: 1980,
        exclusion_id: personExclusionId,
      };
      expect(rows?.active).toMatchObject([
        { ...restricted, source_order: 1 },
        { ...restricted, source_order: 3 },
      ]);
      expect(rows?.reinstatements).toMatchObject([restricted]);
      for (const file of await readdir(mirrorDir)) {
        const bytes = await readFile(join(mirrorDir, file));
        for (const marker of [address, 'SYNTH CITY', '1980-03-12', 'DIFFERENT SYNTHETIC STREET']) {
          expect(bytes.includes(Buffer.from(marker))).toBe(false);
        }
      }

      feed.requests.mockClear();
      await update('init', false);
      const firstActive = feed.requests.mock.calls.find(([url]) => url === activeUrl);
      expect(firstActive).toBeDefined();
      expect(new Headers(firstActive?.[1]?.headers).has('If-None-Match')).toBe(false);
      const fullRow = full.withSnapshot(
        (reader) => reader.byIdentifier('npi', npi).active[0] ?? null,
      );
      expect(fullRow).toMatchObject({
        dob: '1980-03-12',
        address,
        city: 'SYNTH CITY',
        zip: '07001',
      });
      if (!fullRow) throw new Error('Expected the full-detail synthetic person');
      const projected = projectActive(fullRow, true, '2026-12-06');
      expect(projected).toMatchObject({ kind: 'individual', birth_year: 1980, npi });
      for (const field of ['dob', 'address', 'city', 'zip']) {
        expect(projected).not.toHaveProperty(field);
      }
    } finally {
      full.close();
      redacted.close();
    }
  });

  it('prints CLI usage for an unknown command', () => {
    expect(cli('unknown')).toMatchObject({
      status: 2,
      stdout: '',
      stderr: expect.stringContaining('Usage:'),
    });
  });

  it('reports a cold mirror during CLI verification', () => {
    expect(cli('verify')).toMatchObject({
      status: 1,
      stdout: '',
      stderr: expect.stringMatching(/^mirror_uninitialized:/),
    });
  });

  it('prints only metadata after successful CLI verification', async () => {
    syntheticFeed(true);
    const original = await update('init');
    const verified = cli('verify');
    expect(verified).toMatchObject({ status: 0, stderr: '' });
    expect(JSON.parse(verified.stdout)).toEqual({
      snapshot_id: original.metadata?.snapshot_id,
      list_as_of: '2026-12-06',
      actions_through: '2026-11-30',
      pii_redacted: true,
      active_raw_count: 3,
      active_row_count: 2,
      reinstatement_row_count: 2,
      supplement_month_count: 2,
      addition_month_count: 1,
    });
  });

  it('reports damaged redaction without disclosing the address during CLI verification', async () => {
    syntheticFeed(true);
    await update('init');
    const db = await openSqlite(join(mirrorDir, 'redacted.sqlite'));
    try {
      db.statement('UPDATE reinstatements SET address = ?').run(address);
      const damaged = cli('verify');
      expect(damaged).toMatchObject({
        status: 1,
        stdout: '',
        stderr: expect.stringMatching(/^store_failure:/),
      });
      expect(damaged.stderr).not.toContain(address);
    } finally {
      db.close();
    }
  });

  it.each([
    [
      'a release date disagreeing with the active file',
      "UPDATE snapshot SET list_as_of = '2026-12-07'",
    ],
    ['a partial action month', "UPDATE snapshot SET actions_through = '2026-11-29'"],
    [
      'a supplement URL outside the official inventory',
      "UPDATE supplement_months SET url = 'https://example.test/synthetic.csv' WHERE month = '2026-11'",
    ],
  ])('detects %s during local verification', async (_case, corruption) => {
    syntheticFeed();
    await update('init');
    const db = await openSqlite(join(mirrorDir, 'redacted.sqlite'));
    const store = await openMirrorStore(config());
    try {
      db.exec(corruption);
      expect(() => store.verify()).toThrow(expect.objectContaining({ code: 'invalid_snapshot' }));
    } finally {
      store.close();
      db.close();
    }
  });
});
