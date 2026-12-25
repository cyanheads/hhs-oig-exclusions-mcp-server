/** @fileoverview Discovery grouping through the production-imported synthetic mirror and MCP contract. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../src/config/server-config.js';
import { searchExclusionsTool } from '../../src/mcp-server/tools/definitions/search-exclusions.tool.js';
import { searchReinstatementsTool } from '../../src/mcp-server/tools/definitions/search-reinstatements.tool.js';
import { refreshMirror } from '../../src/services/mirror/refresh-mirror.js';
import { closeServingMirror } from '../../src/services/mirror/serving-mirror.js';
import { fakeLeie, person } from '../helpers/synthetic-leie.js';

let config: ServerConfig;
vi.mock('../../src/config/server-config.js', () => ({ getServerConfig: () => config }));

const entity = { BUSNAME: 'Synthetic Group', EXCLTYPE: '1128b4' };
const october = { BUSNAME: 'Synthetic October' };
const recent = { ...person, EXCLTYPE: '1128B4' };

beforeEach(async () => {
  config = { mirrorDir: await mkdtemp(join(tmpdir(), 'oig-groups-')), redactPii: true };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-12T00:00:00Z'));
});

async function publish(extra = 0) {
  const extraRows = Array.from({ length: extra }, (_, index) => ({
    BUSNAME: `Synthetic Extra ${index}`,
    EXCLTYPE: `test-${String(index).padStart(3, '0')}`,
  }));
  const upstream = fakeLeie();
  upstream.replace([entity, october, recent, person, ...extraRows]);
  upstream.setAdditions('2026-10', [october]);
  upstream.setAdditions('2026-11', [recent]);
  upstream.replaceNovemberReinstatements([
    { ...entity, EXCLTYPE: 'Ñ', REINDATE: '20261102' },
    { ...person, EXCLTYPE: 'ñ', REINDATE: '20261002' },
  ]);
  await refreshMirror(config, 'init', new AbortController().signal);
}

afterEach(async () => {
  await closeServingMirror();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await rm(config.mirrorDir, { recursive: true, force: true });
});

type WireResult = Awaited<ReturnType<typeof runToolContract>>;
const wireResponse = z.looseObject({
  snapshot_id: z.string(),
  groups: z.array(z.unknown()).optional(),
  notice: z.string(),
});

function wireText(result: WireResult) {
  return result.content.map((block) => {
    if (block.type !== 'text') throw new Error('Expected text content.');
    return block.text;
  });
}

function success(result: WireResult) {
  expect(result.isError, wireText(result).join('\n')).not.toBe(true);
  expect(Object.assign({}, ...wireText(result).map((line) => JSON.parse(line)))).toEqual(
    result.structuredContent,
  );
  return wireResponse.parse(result.structuredContent);
}

function failure(result: WireResult, reason: string, hint: RegExp) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason, recovery: { hint: expect.stringMatching(hint) } } },
  });
  expect(wireText(result).join('\n')).toContain(reason);
  expect(wireText(result).join('\n')).toMatch(hint);
}

it('preserves visible-row totals and paging without grouping', async () => {
  await publish();
  const result = success(await runToolContract(searchExclusionsTool, { limit: 1 }));
  expect(result).toMatchObject({
    entities_total: 2,
    individuals_total: 2,
    totalCount: 2,
    next_offset: 1,
  });
  expect(result.groups).toBeUndefined();
  expect(result).not.toHaveProperty('groups_total');
  const retained = success(
    await runToolContract(searchReinstatementsTool, { kind: 'individual', limit: 1 }),
  );
  expect(retained).not.toHaveProperty('groups_total');
  expect(retained).toMatchObject({
    entities_total: 0,
    individuals_total: 1,
    totalCount: 0,
    reinstatements: [],
    next_offset: null,
    notice: expect.stringContaining('withheld from discovery pages'),
  });
});

it('pages retained authority groups separately from matching records', async () => {
  await publish();
  const input = { group_by: ['exclusion_type' as const], limit: 1 };
  const first = success(await runToolContract(searchReinstatementsTool, input));
  expect(first).toMatchObject({
    groups_total: 2,
    groups: [{ exclusion_type: '1128a1', entities: 1, individuals: 0 }],
    totalCount: 3,
    next_offset: 1,
  });
  const last = success(
    await runToolContract(searchReinstatementsTool, {
      ...input,
      snapshot_id: first.snapshot_id,
      offset: 1,
    }),
  );
  expect(last).toMatchObject({
    groups_total: 2,
    groups: [{ exclusion_type: 'ñ', entities: 1, individuals: 1 }],
    totalCount: 3,
    next_offset: null,
  });
  expect(
    success(await runToolContract(searchReinstatementsTool, { ...input, offset: 2 })),
  ).toMatchObject({ groups: [], groups_total: 2, totalCount: 3, has_more: false });
});

it('returns counts without row evidence in full-detail mode', async () => {
  config = { ...config, redactPii: false };
  await publish();
  expect(
    success(
      await runToolContract(searchReinstatementsTool, {
        group_by: ['exclusion_type'],
        exclusion_type: 'ñ',
      }),
    ),
  ).toMatchObject({
    pii_redacted: false,
    groups_total: 1,
    groups: [{ exclusion_type: 'ñ', entities: 1, individuals: 1 }],
    entities_total: 1,
    individuals_total: 1,
    totalCount: 2,
    reinstatements: [],
  });
});

it('pages over active groups in requested key order and counts unattributed rows', async () => {
  await publish();
  const group_by: ('exclusion_type' | 'added_in')[] = [
    'exclusion_type',
    'added_in',
    'exclusion_type',
  ];
  const first = success(await runToolContract(searchExclusionsTool, { group_by, limit: 1 }));
  expect(first).toMatchObject({
    groups_total: 4,
    groups: [{ added_in: null, exclusion_type: '1128a1', entities: 0, individuals: 1 }],
    exclusions: [],
    totalCount: 4,
    has_more: true,
    next_offset: 1,
  });
  const later = success(
    await runToolContract(searchExclusionsTool, {
      group_by,
      snapshot_id: first.snapshot_id,
      offset: 1,
      limit: 2,
    }),
  );
  expect(later).toMatchObject({
    groups_total: 4,
    groups: [
      { added_in: '2026-10', exclusion_type: '1128a1', entities: 1, individuals: 0 },
      { added_in: null, exclusion_type: '1128b4', entities: 1, individuals: 0 },
    ],
    next_offset: 3,
  });
  expect(
    success(
      await runToolContract(searchExclusionsTool, {
        group_by,
        snapshot_id: first.snapshot_id,
        offset: 3,
        limit: 2,
      }),
    ),
  ).toMatchObject({
    groups: [{ added_in: '2026-11', exclusion_type: '1128b4', entities: 0, individuals: 1 }],
    groups_total: 4,
    has_more: false,
    next_offset: null,
  });
  expect(
    success(
      await runToolContract(searchExclusionsTool, {
        group_by: ['added_in', 'exclusion_type'],
        kind: 'individual',
        state: 'WA',
      }),
    ),
  ).toMatchObject({
    groups: [
      { added_in: null, exclusion_type: '1128a1', entities: 0, individuals: 1 },
      { added_in: '2026-11', exclusion_type: '1128b4', entities: 0, individuals: 1 },
    ],
    groups_total: 2,
    totalCount: 2,
  });
  expect(
    success(
      await runToolContract(searchExclusionsTool, {
        group_by: ['added_in', 'exclusion_type'],
      }),
    ),
  ).toMatchObject({
    groups: [
      { added_in: null, exclusion_type: '1128a1', entities: 0, individuals: 1 },
      { added_in: null, exclusion_type: '1128b4', entities: 1, individuals: 0 },
      { added_in: '2026-10', exclusion_type: '1128a1', entities: 1, individuals: 0 },
      { added_in: '2026-11', exclusion_type: '1128b4', entities: 0, individuals: 1 },
    ],
    notice: expect.stringContaining(
      "Groups by added_in count only active rows that still match a month's file. See addition_months in oig_list_reference topic mirror_status for each month's published count.",
    ),
  });
  const filteredGrouped = success(
    await runToolContract(searchExclusionsTool, {
      added_in: '2026-10',
      group_by: ['added_in'],
    }),
  );
  expect(filteredGrouped).toMatchObject({
    groups: [{ added_in: '2026-10', entities: 1, individuals: 0 }],
    notice: expect.stringContaining(
      "OIG's 2026-10 file lists 1 addition in all. Totals here count only active rows that still match an entry in that file. Rows since reinstated, removed, or corrected are not counted.",
    ),
  });
  expect(filteredGrouped.notice).not.toContain('Groups by added_in count only');
  const filteredByAuthority = success(
    await runToolContract(searchExclusionsTool, {
      added_in: '2026-10',
      group_by: ['exclusion_type'],
    }),
  );
  expect(filteredByAuthority).toMatchObject({
    groups: [{ exclusion_type: '1128a1', entities: 1, individuals: 0 }],
    notice: expect.stringContaining("OIG's 2026-10 file lists 1 addition in all."),
  });
  const authorityOnly = success(
    await runToolContract(searchExclusionsTool, {
      group_by: ['exclusion_type'],
    }),
  );
  expect(authorityOnly.notice).not.toContain('added_in');
  expect(authorityOnly.notice).not.toContain('file lists');
});

it('counts retained groups by source month and normalizes published Unicode code spellings', async () => {
  await publish();
  expect(
    success(
      await runToolContract(searchReinstatementsTool, {
        group_by: ['supplement_month'],
      }),
    ),
  ).toMatchObject({
    groups: [
      { supplement_month: '2026-10', entities: 1, individuals: 0 },
      { supplement_month: '2026-11', entities: 1, individuals: 1 },
    ],
    entities_total: 2,
    individuals_total: 1,
    totalCount: 3,
    reinstatements: [],
  });
  const grouped = success(
    await runToolContract(searchReinstatementsTool, {
      group_by: ['exclusion_type'],
      supplement_month: '2026-11',
    }),
  );
  expect(grouped.groups).toEqual([{ exclusion_type: 'ñ', entities: 1, individuals: 1 }]);
  expect(grouped.groups_total).toBe(1);
  expect(
    success(
      await runToolContract(searchReinstatementsTool, {
        group_by: ['supplement_month', 'exclusion_type'],
        exclusion_type: 'ñ',
        reinstated_through: '2026-10-02',
      }),
    ),
  ).toMatchObject({
    groups: [{ supplement_month: '2026-11', exclusion_type: 'ñ', entities: 0, individuals: 1 }],
    groups_total: 1,
    totalCount: 1,
  });
});

it('keeps cap, empty pages and validation guidance consistent for groups', async () => {
  await publish(103);
  const page = success(
    await runToolContract(searchExclusionsTool, {
      group_by: ['exclusion_type'],
      limit: 105,
    }),
  );
  expect(page).toMatchObject({
    limit: 100,
    has_more: true,
    next_offset: 100,
    groups_total: 105,
    totalCount: 107,
    notice: expect.stringContaining('capped at 100'),
  });
  expect(page.groups).toHaveLength(100);
  expect(
    success(
      await runToolContract(searchExclusionsTool, {
        group_by: ['exclusion_type'],
        offset: 105,
      }),
    ),
  ).toMatchObject({
    groups: [],
    groups_total: 105,
    has_more: false,
    next_offset: null,
    totalCount: 107,
    notice: expect.stringMatching(/past the last of the 105 matching groups/i),
  });
  expect(
    success(await runToolContract(searchExclusionsTool, { group_by: ['added_in'], state: 'CA' })),
  ).toMatchObject({
    groups: [],
    groups_total: 0,
    totalCount: 0,
    notice: expect.stringMatching(
      /^No groups match every supplied filter\..*Groups by added_in count only active rows that still match a month's file\./,
    ),
  });
  expect(
    success(
      await runToolContract(searchReinstatementsTool, {
        group_by: ['supplement_month'],
        supplement_month: '2026-10',
        state: 'CA',
      }),
    ),
  ).toMatchObject({
    groups: [],
    groups_total: 0,
    has_more: false,
    next_offset: null,
    totalCount: 0,
    notice: expect.stringMatching(/no groups/i),
  });
  failure(
    await runToolContract(searchExclusionsTool, { group_by: [] }),
    'invalid_arguments',
    /group_by|at least one/i,
  );
  failure(
    await runToolContract<typeof searchExclusionsTool | typeof searchReinstatementsTool>(
      searchReinstatementsTool,
      { group_by: ['added_in'] },
    ),
    'invalid_arguments',
    /supplement_month/,
  );
  failure(
    await runToolContract(searchExclusionsTool, {
      group_by: ['added_in'],
      snapshot_id: 'stale',
    }),
    'snapshot_changed',
    /restart at offset zero/i,
  );
  failure(
    await runToolContract(searchReinstatementsTool, {
      group_by: ['supplement_month'],
      supplement_month: '2025-11',
    }),
    'supplement_month_unavailable',
    /supplement_months/,
  );
});
