/** @fileoverview Monthly addition attribution through the tools and the SQLite refresh path. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { searchExclusionsTool } from '../../src/mcp-server/tools/definitions/search-exclusions.tool.js';
import { openMirrorStore } from '../../src/services/mirror/mirror-store.js';
import { refreshMirror } from '../../src/services/mirror/refresh-mirror.js';
import { closeServingMirror } from '../../src/services/mirror/serving-mirror.js';
import { openSqlite } from '../../src/services/mirror/sqlite.js';
import { activeUrl, additionUrl, fakeLeie, person } from '../helpers/synthetic-leie.js';

const october = '2026-10';
const november = '2026-11';
const firstEntity = { BUSNAME: 'Synthetic Dodecahedron', EXCLDATE: '20261101' };
const secondEntity = { BUSNAME: 'Synthetic Prism', EXCLDATE: '20260101' };
const missingEntity = { BUSNAME: 'Synthetic Former Entity' };
const ambiguous = { BUSNAME: 'Synthetic Duplicate Group' };
const ambiguousByMonth = { BUSNAME: 'Synthetic Cross-Month Group' };
const ambiguousInFile = { BUSNAME: 'Synthetic Duplicate In Supplement' };
let mirrorDir: string;
const config = () => ({ mirrorDir, redactPii: true });
const refresh = (operation: 'init' | 'refresh') =>
  refreshMirror(config(), operation, new AbortController().signal);

beforeEach(async () => {
  mirrorDir = await mkdtemp(join(tmpdir(), 'oig-additions-test-'));
  vi.stubEnv('OIG_MIRROR_DIR', mirrorDir);
  vi.stubEnv('OIG_REDACT_PII', 'true');
});

afterEach(async () => {
  await closeServingMirror();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(mirrorDir, { recursive: true, force: true });
});

function equalWire(result: Awaited<ReturnType<typeof runToolContract>>) {
  const payload = Object.assign(
    {},
    ...result.content.map((block) => {
      if (block.type !== 'text') throw new Error('Expected a JSON text block.');
      return JSON.parse(block.text);
    }),
  );
  expect(payload).toEqual(result.structuredContent);
}

it('attributes distinct additions and preserves conjunctive, pinned, redacted pagination', async () => {
  const feed = fakeLeie();
  feed.replace([
    firstEntity,
    secondEntity,
    person,
    ambiguous,
    { ...ambiguous, ADDRESS: 'Different synthetic address' },
    ambiguousByMonth,
    ambiguousInFile,
  ]);
  // Reverse chronology on the page. The committed month lists are always chronological.
  feed.setAdditions(november, [ambiguousByMonth]);
  feed.setAdditions(october, [
    { ...firstEntity, GENERAL: '', CITY: 'Former synthetic city' },
    secondEntity,
    secondEntity,
    person,
    ambiguous,
    ambiguousByMonth,
    ambiguousInFile,
    { ...ambiguousInFile, CITY: 'Different synthetic profile' },
    missingEntity,
  ]);
  const original = await refresh('init');
  const first = await runToolContract(searchExclusionsTool, {
    added_in: october,
    state: 'WA',
    limit: 1,
  });
  expect(first.structuredContent).toMatchObject({
    entities_total: 2,
    individuals_total: 1,
    next_offset: 1,
    exclusions: [{ name: firstEntity.BUSNAME, exclusion_date: '2026-11-01', added_in: october }],
    notice: expect.stringContaining(
      `OIG's ${october} file lists 8 additions in all. Totals here count only active rows that still match an entry in that file. Rows since reinstated, removed, or corrected are not counted.`,
    ),
  });
  const snapshotId = original.metadata?.snapshot_id;
  equalWire(first);
  const second = await runToolContract(searchExclusionsTool, {
    added_in: october,
    limit: 1,
    offset: 1,
    snapshot_id: snapshotId,
  });
  expect(second.structuredContent).toMatchObject({
    has_more: false,
    next_offset: null,
    exclusions: [{ name: secondEntity.BUSNAME, added_in: october }],
    notice: expect.stringContaining(`OIG's ${october} file lists 8 additions in all.`),
  });
  equalWire(second);
  const exhausted = await runToolContract(searchExclusionsTool, {
    added_in: october,
    limit: 999,
    offset: 2,
    snapshot_id: snapshotId,
  });
  expect(exhausted.structuredContent).toMatchObject({
    limit: 100,
    entities_total: 2,
    exclusions: [],
    notice: expect.stringMatching(
      /^This page is empty because offset 2 is past.*OIG's 2026-10 file lists 8 additions in all\./,
    ),
  });
  equalWire(exhausted);
  const individual = await runToolContract(searchExclusionsTool, {
    added_in: october,
    kind: 'individual',
  });
  expect(individual.structuredContent).toMatchObject({
    individuals_total: 1,
    exclusions: [],
    notice: expect.stringMatching(
      /^This page is empty because all 1 matching rows are individuals\..*OIG's 2026-10 file lists 8 additions in all\./,
    ),
  });
  equalWire(individual);
  const empty = await runToolContract(searchExclusionsTool, { added_in: november });
  expect(empty.structuredContent).toMatchObject({
    entities_total: 0,
    individuals_total: 0,
    exclusions: [],
    notice: expect.stringMatching(
      /^This page is empty because no active row matches every supplied filter \(added_in\)\..*OIG's 2026-11 file lists 1 addition in all\. Totals here count only active rows that still match an entry in that file\. Rows since reinstated, removed, or corrected are not counted\./,
    ),
  });
  equalWire(empty);
  const ref = await runToolContract(listReferenceTool, { topic: 'mirror_status' });
  expect(ref.structuredContent).toMatchObject({
    mirror_status: {
      addition_months: [
        { month: october, url: additionUrl(october), row_count: 8 },
        { month: november, url: additionUrl(november), row_count: 1 },
      ],
    },
  });
  equalWire(ref);
});

it('distinguishes unavailable coverage from invalid month input', async () => {
  fakeLeie();
  await refresh('init');
  const missing = await runToolContract(searchExclusionsTool, { added_in: october });
  expect(missing).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        data: {
          reason: 'addition_month_unavailable',
          recovery: { hint: expect.stringContaining('addition_months') },
        },
      },
    },
  });
  expect(JSON.stringify(missing.content)).toContain('addition_months');
  expect(searchExclusionsTool.input.safeParse({ added_in: '2026-13' }).success).toBe(false);
  expect(searchExclusionsTool.input.safeParse({ added_in: '2026-10-01' }).success).toBe(false);
  const invalid = await runToolContract(searchExclusionsTool, { added_in: '2026-13' });
  expect(invalid.isError).toBe(true);
});

it('keeps existing full-detail records across migration and later applies full discovery', async () => {
  vi.stubEnv('OIG_REDACT_PII', 'false');
  const full = { mirrorDir, redactPii: false };
  const feed = fakeLeie();
  feed.replace([firstEntity, person]);
  const signal = new AbortController().signal;
  await refreshMirror(full, 'init', signal);
  const raw = await openSqlite(join(mirrorDir, 'full.sqlite'), true);
  try {
    makeVersionOne(raw);
  } finally {
    raw.close();
  }
  const before = await runToolContract(searchExclusionsTool, { kind: 'individual' });
  expect(before.structuredContent).toMatchObject({
    exclusions: [{ address: person.ADDRESS, dob: '1980-03-12' }],
  });
  expect(JSON.stringify(before.structuredContent)).not.toContain('"added_in"');
  feed.setAdditions(october, [person]);
  await refreshMirror(full, 'refresh', signal);
  const after = await runToolContract(searchExclusionsTool, {
    kind: 'individual',
    added_in: october,
  });
  expect(after.structuredContent).toMatchObject({
    exclusions: [{ address: person.ADDRESS, dob: '1980-03-12', added_in: october }],
  });
  equalWire(after);
});

function makeVersionOne(db: Awaited<ReturnType<typeof openSqlite>>) {
  db.exec(
    'DROP INDEX active_added_in; ALTER TABLE active DROP COLUMN added_in; DROP TABLE addition_groups; DROP TABLE addition_months; PRAGMA user_version = 1',
  );
}

it('upgrades a populated v1 file and reattributes on 304, retry, expiry, and rollback', async () => {
  const feed = fakeLeie();
  feed.replace([firstEntity, secondEntity, person]);
  const prior = await refresh('init');
  const raw = await openSqlite(join(mirrorDir, 'redacted.sqlite'), false);
  try {
    makeVersionOne(raw);
  } finally {
    raw.close();
  }
  const readers = await Promise.all([openMirrorStore(config()), openMirrorStore(config())]);
  try {
    for (const reader of readers) {
      expect(reader.verify()).toMatchObject({ metadata: prior.metadata, additions: [] });
      expect(
        reader.withSnapshot(
          (snapshot) =>
            snapshot.search({}, { includeIndividuals: true, limit: 10, offset: 0 }).active.length,
        ),
      ).toBe(3);
    }
  } finally {
    for (const reader of readers) reader.close();
  }

  feed.setAdditions(october, [firstEntity]);
  feed.setAdditions(november, []);
  const attributed = await refresh('refresh');
  expect(attributed.metadata?.snapshot_id).not.toBe(prior.metadata?.snapshot_id);
  expect((await refresh('refresh')).metadata?.snapshot_id).toBe(attributed.metadata?.snapshot_id);
  const respond = feed.fetch.getMockImplementation();
  if (!respond) throw new Error('Synthetic feed has no response implementation.');
  let attempts = 0;
  feed.setAdditions(october, [secondEntity]);
  feed.fetch.mockImplementation(async (input, options) => {
    if (input === additionUrl(october) && ++attempts < 3) {
      return new Response(null, { status: 503, headers: { 'retry-after': '0' } });
    }
    return respond(input, options);
  });
  const updated = await refresh('refresh');
  expect(attempts).toBe(3);
  expect(updated.metadata?.snapshot_id).not.toBe(attributed.metadata?.snapshot_id);
  expect(
    feed.fetch.mock.calls
      .filter(([url]) => url === activeUrl)
      .slice(-2)
      .map(([, options]) => new Headers(options?.headers).get('If-None-Match')),
  ).toEqual(['"active-2"', '"active-2"']);
  expect(
    (await runToolContract(searchExclusionsTool, { added_in: october })).structuredContent,
  ).toMatchObject({
    exclusions: [{ name: secondEntity.BUSNAME }],
  });

  feed.setAdditions(november, [{ ...firstEntity, REINDATE: '20261103' }]);
  await expect(refresh('refresh')).rejects.toMatchObject({ reason: 'invalid_csv' });
  expect(
    (await runToolContract(searchExclusionsTool, { added_in: october })).structuredContent,
  ).toMatchObject({
    snapshot_id: updated.metadata?.snapshot_id,
  });

  feed.setAdditions(november, []);
  feed.setAdditions(october, undefined);
  const expired = await refresh('refresh');
  expect(expired.metadata?.snapshot_id).not.toBe(updated.metadata?.snapshot_id);
  expect(expired.additions.map(({ month }) => month)).toEqual([november]);
  const all = await runToolContract(searchExclusionsTool, {});
  expect(all.structuredContent).toMatchObject({
    exclusions: [{ name: firstEntity.BUSNAME }, { name: secondEntity.BUSNAME }],
  });
  expect(JSON.stringify(all.structuredContent)).not.toContain('"added_in"');
  const allNotice = searchExclusionsTool.output.parse(all.structuredContent).notice;
  expect(allNotice).not.toContain('file lists');
  expect(allNotice).not.toContain('Groups by added_in');
  const zeroPublished = await runToolContract(searchExclusionsTool, { added_in: november });
  expect(zeroPublished.structuredContent).toMatchObject({
    entities_total: 0,
    individuals_total: 0,
    notice: expect.stringMatching(
      /^This page is empty because no active row matches every supplied filter \(added_in\)\..*OIG's 2026-11 file lists 0 additions in all\./,
    ),
  });
  equalWire(zeroPublished);
});
