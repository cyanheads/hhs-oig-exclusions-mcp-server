/** @fileoverview MCP contracts over a synthetic, production-imported LEIE snapshot. */
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../src/config/server-config.js';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { screenIdentifierTool } from '../../src/mcp-server/tools/definitions/screen-identifier.tool.js';
import { screenNameTool } from '../../src/mcp-server/tools/definitions/screen-name.tool.js';
import { searchExclusionsTool } from '../../src/mcp-server/tools/definitions/search-exclusions.tool.js';
import { refreshMirror } from '../../src/services/mirror/refresh-mirror.js';
import { closeServingMirror } from '../../src/services/mirror/serving-mirror.js';
import { openSqlite } from '../../src/services/mirror/sqlite.js';
import { activeRows, address, fakeLeie, npi } from '../helpers/synthetic-leie.js';

let config: ServerConfig;
vi.mock('../../src/config/server-config.js', () => ({ getServerConfig: () => config }));

const party = { kind: 'individual', last_name: 'Synthwick', first_name: 'Robot' } as const;
const identifier = { type: 'npi', value: npi } as const;
const snapshotFields = { actions_through: '2026-11-30', list_as_of: '2026-12-06' };

beforeEach(async () => {
  config = { mirrorDir: await mkdtemp(join(tmpdir(), 'leie-tools-')), redactPii: true };
});

afterEach(async () => {
  try {
    await closeServingMirror();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    await rm(config.mirrorDir, { recursive: true, force: true });
  }
});

type WireResult = Awaited<ReturnType<typeof runToolContract>>;

function wireText(result: WireResult): string {
  return result.content
    .map((block) => {
      if (block.type !== 'text') throw new Error('Expected only text content blocks.');
      return block.text;
    })
    .join('\n');
}

function success(result: WireResult) {
  expect(result.isError, wireText(result)).not.toBe(true);
  expect(result.content).not.toHaveLength(0);
  const merged = Object.assign(
    {},
    ...result.content.map((block) => {
      if (block.type !== 'text') throw new Error('Expected only text content blocks.');
      return JSON.parse(block.text);
    }),
  );
  expect(merged).toEqual(result.structuredContent);
  return result.structuredContent;
}

function failure(result: WireResult, code: number, reason: string, recovery: RegExp) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code, data: { reason, recovery: { hint: expect.stringMatching(recovery) } } },
  });
  expect(wireText(result)).toContain(reason);
  expect(wireText(result)).toMatch(recovery);
}

describe('cold and unavailable mirrors', () => {
  it('reports cold readiness and supplies recovery on all dataset tool failures', async () => {
    expect(
      success(await runToolContract(listReferenceTool, { topic: 'mirror_status' })),
    ).toMatchObject({ pii_redacted: true, mirror_status: { ready: false } });
    const status = success(await runToolContract(listReferenceTool, { topic: 'mirror_status' }));
    expect(status).not.toHaveProperty('list_as_of');
    expect(status).not.toHaveProperty('mirror_status.active_row_count');
    for (const result of [
      await runToolContract(listReferenceTool, { topic: 'categories' }),
      await runToolContract(listReferenceTool, { topic: 'categories', category_prefix: 'phar' }),
      await runToolContract(screenNameTool, { parties: [party] }),
      await runToolContract(screenIdentifierTool, { identifiers: [identifier] }),
      await runToolContract(searchExclusionsTool, {}),
    ]) {
      failure(result, -32000, 'mirror_not_ready', /mirror_status/);
    }
    const authorities = success(
      await runToolContract(listReferenceTool, { topic: 'exclusion_types' }),
    );
    expect(listReferenceTool.output.parse(authorities).exclusion_types).toHaveLength(22);
    expect(authorities).not.toHaveProperty('snapshot_id');
    expect(
      success(await runToolContract(listReferenceTool, { topic: 'screening_guidance' })),
    ).toMatchObject({ screening_guidance: { verification: expect.stringContaining('SSN') } });
    expect(
      success(await runToolContract(listReferenceTool, { topic: 'reinstatement_and_waiver' })),
    ).not.toHaveProperty('reinstatement_and_waiver.supplement_months');
  });

  it('sanitizes unreadable database paths and includes operator recovery', async () => {
    await writeFile(join(config.mirrorDir, 'redacted.sqlite'), 'deliberately invalid SQLite');
    const result = await runToolContract(searchExclusionsTool, {});
    failure(result, -32010, 'mirror_unavailable', /mirror (directory|remains)/);
    expect(JSON.stringify(result)).not.toContain(config.mirrorDir);
  });
});

describe('published LEIE', () => {
  let upstream: ReturnType<typeof fakeLeie>;

  beforeEach(async () => {
    upstream = fakeLeie();
    await refreshMirror(config, 'init', new AbortController().signal);
  });

  it('ranks strict matches before fuzzy initials and caps only fuzzy candidates', async () => {
    const output = success(
      await runToolContract(screenNameTool, {
        parties: [
          {
            ...party,
            first_name: 'Róbót Jr.',
            middle_name: ' Test ',
            birth_year: 1980,
            state: 'or',
            npi,
          },
          { ...party, first_name: 'R' },
          { ...party, last_name: 'Synthfuz' },
          { kind: 'entity', name: 'Triangle' },
          { ...party, match_mode: 'prefix' },
          { ...party, birth_year: 50 },
          { kind: 'entity', name: '' },
          { kind: 'entity', name: 'Unrelated Marker' },
          { ...party, last_name: 'Synthfuzz' },
          { ...party, state: 'not-a-state' },
          { ...party, npi: 'bad' },
          { kind: 'entity', name: 'Triangle', match_mode: 'prefix' },
        ],
      }),
    );
    expect(output).toMatchObject({ ...snapshotFields, pii_redacted: true });
    const { results } = screenNameTool.output.parse(output);
    expect(results[0]).toMatchObject({
      status: 'screened',
      total: 3,
      fuzzy_capped: false,
      query: { first_name: 'ROBOT', state: 'OR' },
      hits: [
        {
          match: {
            mode: 'strict',
            corroboration: {
              middle_name: 'match',
              birth_year: 'match',
              state: 'mismatch',
              npi: 'match',
            },
          },
        },
        { match: { mode: 'strict' } },
        {
          match: {
            mode: 'fuzzy',
            fields_matched: ['last_name', 'first_initial'],
            corroboration: { npi: 'not_on_file' },
          },
        },
      ],
      reinstated: [{ supplement_month: '2026-11', reinstatement_date: '2026-11-03' }],
    });
    expect(results[1]).toMatchObject({
      total: 1,
      hits: [{ match: { mode: 'strict' } }],
      reinstated: [],
    });
    expect(results[2]).toMatchObject({ total: 12, fuzzy_capped: true });
    if (results[2]?.status !== 'screened') throw new Error('Expected a screened result.');
    expect(results[2].hits).toHaveLength(10);
    expect(results[3]).toMatchObject({
      hits: [{ match: { mode: 'fuzzy', fields_matched: ['name_tokens'] } }],
    });
    expect(results.slice(4)).toMatchObject([
      {
        status: 'refused',
        reason: 'pii_redacted',
        notice: expect.stringContaining('oig_screen_identifier'),
      },
      {
        status: 'refused',
        reason: 'invalid_birth_year',
        notice: expect.stringContaining('four-digit'),
      },
      { status: 'refused', reason: 'missing_name', notice: expect.stringContaining('Supply') },
      {
        status: 'screened',
        total: 0,
        hits: [],
        notice: expect.stringContaining('does not establish clearance'),
      },
      { status: 'screened', total: 12, fuzzy_capped: false },
      { status: 'refused', reason: 'invalid_state', notice: expect.stringContaining('postal') },
      { status: 'refused', reason: 'invalid_npi', notice: expect.stringContaining('check digit') },
      {
        status: 'refused',
        reason: 'invalid_match_mode',
        notice: expect.stringContaining('standard mode'),
      },
    ]);
    if (results[8]?.status !== 'screened') throw new Error('Expected all strict hits.');
    expect(results[8].hits).toHaveLength(12);
    expect(results[8].hits.every((hit) => hit.match.mode === 'strict')).toBe(true);
  });

  it('keeps all exact rows in an exclusion ID group and defers beyond 100 inputs', async () => {
    const exclusionId = createHash('sha256')
      .update('SYNTHWICK|ROBOT|TEST||1128a1|20240101')
      .digest('hex')
      .slice(0, 16);
    const output = success(
      await runToolContract(screenIdentifierTool, {
        identifiers: [
          identifier,
          { type: 'exclusion_id', value: exclusionId.toUpperCase() },
          { type: 'upin', value: ' t00001 ' },
          { type: 'npi', value: '1234567890' },
          { type: 'upin', value: '00000' },
          { type: 'exclusion_id', value: '0000000000000000' },
          ...Array.from({ length: 94 }, () => ({
            type: 'exclusion_id' as const,
            value: 'ABCDEF0123456789',
          })),
          { type: 'upin', value: ' t12345 ' },
        ],
      }),
    );
    const { results, deferred } = screenIdentifierTool.output.parse(output);
    expect(results).toHaveLength(100);
    expect(results[0]).toMatchObject({
      status: 'listed',
      exclusions: [{ exclusion_id: exclusionId, birth_year: 1980 }, { exclusion_id: exclusionId }],
      reinstated: [{ exclusion_id: exclusionId }],
    });
    expect(results[0]?.exclusions[0]).toEqual(results[0]?.exclusions[1]);
    expect(results[1]).toMatchObject({ identifier: exclusionId, status: 'listed' });
    expect(results[1]?.exclusions).toEqual(results[0]?.exclusions);
    expect(results[2]).toMatchObject({
      status: 'reinstated',
      identifier: 'T00001',
      exclusions: [],
      reinstated: [{ supplement_month: '2026-10' }],
    });
    expect(results.slice(3, 6).map(({ status }) => status)).toEqual([
      'invalid',
      'invalid',
      'invalid',
    ]);
    expect(results[99]).toMatchObject({
      status: 'not_found',
      exclusions: [],
      reinstated: [],
      guidance: expect.stringContaining('oig_screen_name'),
    });
    expect(deferred).toEqual([{ type: 'upin', value: ' t12345 ', index: 100 }]);
  });

  it('caps the name roster and rejects private and unknown fields even in deferred items', async () => {
    const parties = Array.from({ length: 25 }, () => ({ kind: 'entity' as const, name: '' }));
    const output = success(await runToolContract(screenNameTool, { parties: [...parties, party] }));
    const parsed = screenNameTool.output.parse(output);
    expect(parsed.results).toHaveLength(25);
    expect(parsed.results[24]).toMatchObject({ index: 24, reason: 'missing_name' });
    expect(parsed.deferred).toEqual([{ ...party, index: 25 }]);
    const privateField = 'syntheticPrivateFieldMarker';
    const privateValue = 'syntheticPrivateValueMarker';
    const unknownParty = { ...party, [privateField]: privateValue };
    const unknownIdentifier = { ...identifier, [privateField]: privateValue };
    const unknownFilter = { [privateField]: privateValue, limit: 1 };
    for (const result of [
      await runToolContract(screenNameTool, { parties: [...parties, unknownParty] }),
      await runToolContract(screenIdentifierTool, { identifiers: [unknownIdentifier] }),
      await runToolContract(searchExclusionsTool, unknownFilter),
    ]) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error: { code: -32602 } });
      expect(JSON.stringify(result)).not.toContain(privateField);
      expect(JSON.stringify(result)).not.toContain(privateValue);
    }
  });

  it('redacts at import and independently at serving time, even for injected stored details', async () => {
    const db = await openSqlite(join(config.mirrorDir, 'redacted.sqlite'));
    try {
      expect(
        db
          .statement('SELECT DISTINCT dob, address, city, zip FROM active WHERE npi IS NOT NULL')
          .all(),
      ).toEqual([{ dob: null, address: null, city: null, zip: null }]);
      db.statement('UPDATE active SET dob = ?, address = ?, city = ?, zip = ? WHERE npi = ?').run(
        '1980-03-12',
        address,
        'SYNTH CITY',
        '07001',
        npi,
      );
    } finally {
      db.close();
    }
    for (const result of [
      await runToolContract(screenIdentifierTool, { identifiers: [identifier] }),
      await runToolContract(screenNameTool, { parties: [party] }),
    ]) {
      success(result);
      for (const value of ['1980-03-12', address, 'SYNTH CITY', '07001']) {
        expect(JSON.stringify(result)).not.toContain(value);
      }
    }
  });

  it('returns full details, all visible individuals and capped prefixes only in full-detail mode', async () => {
    config.redactPii = false;
    await refreshMirror(config, 'init', new AbortController().signal);
    const full = success(
      await runToolContract(screenIdentifierTool, { identifiers: [identifier] }),
    );
    expect(full).toMatchObject({
      pii_redacted: false,
      results: [
        {
          exclusions: [
            { address, dob: '1980-03-12', city: 'SYNTH CITY', zip: '07001' },
            { address: '939 TEST MARKER STREET' },
          ],
        },
      ],
    });
    const prefix = success(
      await runToolContract(screenNameTool, {
        parties: [{ kind: 'individual', last_name: 'synth', match_mode: 'prefix' }],
      }),
    );
    const { results } = screenNameTool.output.parse(prefix);
    if (results[0]?.status !== 'screened') throw new Error('Expected a screened prefix.');
    expect(results[0]).toMatchObject({
      total: 15,
      prefix_capped: true,
      fuzzy_capped: false,
      reinstated: [],
    });
    expect(results[0].hits).toHaveLength(10);
    expect(results[0].hits[0]).toMatchObject({ match: { mode: 'prefix' } });
    expect(results[0].hits[0]).not.toHaveProperty('match.similarity');
    expect(
      success(await runToolContract(searchExclusionsTool, { kind: 'individual', limit: 1 })),
    ).toMatchObject({
      individuals_total: 15,
      entities_total: 0,
      totalCount: 15,
      has_more: true,
      exclusions: [{ kind: 'individual' }],
    });
  });

  it('pages visible rows, intersects date and category filters, and rejects stale continuations', async () => {
    vi.setSystemTime(new Date('2026-10-20T00:00:00Z'));
    const filters = { category: ' synthetic CARE ', state: 'wa', limit: 1 };
    const first = success(await runToolContract(searchExclusionsTool, filters));
    const { snapshot_id } = searchExclusionsTool.output.parse(first);
    expect(first).toMatchObject({
      ...snapshotFields,
      entities_total: 2,
      individuals_total: 15,
      totalCount: 2,
      next_offset: 1,
      has_more: true,
      exclusions: [
        {
          name: 'Synthetic Triangle, LLC',
          future_effective: true,
          category_matched_in: ['general', 'specialty'],
          exclusion_type: { code: 'Uncataloged-Synthetic', status: 'unknown' },
          waiver: { date: '2026-11-03', state: 'WA' },
        },
      ],
    });
    const second = success(
      await runToolContract(searchExclusionsTool, {
        ...filters,
        offset: 1,
        snapshot_id,
      }),
    );
    expect(second).toMatchObject({
      snapshot_id,
      next_offset: null,
      has_more: false,
      exclusions: [{ name: 'Synthetic Square Inc' }],
    });
    const bounded = success(
      await runToolContract(searchExclusionsTool, {
        ...filters,
        excluded_from: '2026-10-01',
        excluded_through: '2026-10-01',
        limit: 101,
        offset: 3,
      }),
    );
    expect(bounded).toMatchObject({
      entities_total: 1,
      individuals_total: 0,
      totalCount: 1,
      limit: 100,
      offset: 3,
      exclusions: [],
      has_more: false,
      next_offset: null,
      notice: expect.stringContaining('capped at 100'),
    });
    expect(
      success(
        await runToolContract(searchExclusionsTool, { kind: 'individual', excluded_from: '' }),
      ),
    ).toMatchObject({ individuals_total: 15, totalCount: 0, exclusions: [], next_offset: null });
    expect(
      success(
        await runToolContract(searchExclusionsTool, { exclusion_type: 'uncataloged-synthetic' }),
      ),
    ).toMatchObject({ entities_total: 1, exclusions: [{ name: 'Synthetic Triangle, LLC' }] });
    const entity = { kind: 'entity', name: 'Synthetic Square Inc' } as const;
    expect(success(await runToolContract(screenNameTool, { parties: [entity] }))).toMatchObject({
      snapshot_id,
      results: [
        {
          hits: expect.arrayContaining([
            expect.objectContaining({
              name: 'Synthetic Square Inc',
              match: expect.objectContaining({ mode: 'strict' }),
            }),
          ]),
        },
      ],
    });
    upstream.replace(
      activeRows.map((row) =>
        'BUSNAME' in row && row.BUSNAME === 'Synthetic Square Inc'
          ? { ...row, BUSNAME: 'Synthetic Replacement Square' }
          : row,
      ),
    );
    await refreshMirror(config, 'refresh', new AbortController().signal);
    failure(
      await runToolContract(searchExclusionsTool, {
        ...filters,
        offset: 1,
        snapshot_id,
      }),
      -32007,
      'snapshot_changed',
      /Restart at offset zero/i,
    );
    expect(
      success(await runToolContract(searchExclusionsTool, { offset: 1, limit: 1 })),
    ).toMatchObject({ exclusions: [{ name: 'Synthetic Replacement Square' }] });
    expect(
      success(
        await runToolContract(screenNameTool, {
          parties: [{ kind: 'entity', name: 'Synthetic Replacement Square' }],
        }),
      ),
    ).toMatchObject({
      snapshot_id: expect.not.stringMatching(snapshot_id),
      results: [
        {
          hits: expect.arrayContaining([
            expect.objectContaining({
              name: 'Synthetic Replacement Square',
              match: expect.objectContaining({ mode: 'strict' }),
            }),
          ]),
        },
      ],
    });
  });

  it('keeps the last good edition and surfaces a sanitized refresh failure', async () => {
    const before = listReferenceTool.output.parse(
      success(await runToolContract(listReferenceTool, { topic: 'mirror_status' })),
    );
    upstream.fetch.mockResolvedValueOnce(new Response('synthetic failure body', { status: 404 }));
    await expect(
      refreshMirror(config, 'refresh', new AbortController().signal),
    ).rejects.toMatchObject({ reason: 'upstream_unavailable' });
    const after = success(await runToolContract(listReferenceTool, { topic: 'mirror_status' }));
    expect(after).toMatchObject({
      ...snapshotFields,
      snapshot_id: before.snapshot_id,
      freshness_notice: expect.stringContaining('latest mirror refresh attempt failed'),
      mirror_status: {
        ready: true,
        last_success_at: before.mirror_status?.last_success_at,
        last_outcome: 'failed',
        last_failure_reason: 'upstream_unavailable',
      },
    });
    expect(JSON.stringify(after)).not.toContain('synthetic failure body');
  });

  it.each([{ excluded_from: '2026-02-30' }, { excluded_through: 'not-a-date' }])(
    'explains the required calendar date for %j',
    async (input) => {
      const result = await runToolContract(searchExclusionsTool, input);
      failure(result, -32602, 'invalid_arguments', /YYYY-MM-DD.*2026-02-28/);
      expect(result.structuredContent).toMatchObject({
        error: {
          message: expect.not.stringContaining('must match pattern'),
          data: { recovery: { hint: expect.not.stringContaining('must match pattern') } },
        },
      });
      expect(wireText(result)).not.toContain('must match pattern');
    },
  );

  it.each([
    [{ state: ' zz ' }, 'invalid_state', /postal abbreviation/],
    [{ category: 'absent label' }, 'unknown_category', /categories/],
    [{ exclusion_type: 'absent code' }, 'unknown_exclusion_type', /exclusion_types/],
    [
      { excluded_from: '2026-11-02', excluded_through: '2026-11-01' },
      'invalid_date_range',
      /on or after/,
    ],
  ] as const)('renders repository validation and recovery for %j', async (input, reason, hint) => {
    failure(await runToolContract(searchExclusionsTool, input), -32007, reason, hint);
  });

  it('accepts valid territory codes without matches and treats a blank state as omitted', async () => {
    expect(success(await runToolContract(searchExclusionsTool, { state: ' pr ' }))).toMatchObject({
      entities_total: 0,
      individuals_total: 0,
      totalCount: 0,
      exclusions: [],
      next_offset: null,
    });
    expect(success(await runToolContract(searchExclusionsTool, { state: ' \t ' }))).toMatchObject({
      entities_total: 2,
      individuals_total: 15,
      totalCount: 2,
    });
  });

  it('filters category labels by case-insensitive prefix in both source columns', async () => {
    upstream.replace(
      activeRows.map((row, index) =>
        index === 4 ? { ...row, GENERAL: 'Retail Pharmacy', SPECIALTY: 'Pharmacy' } : row,
      ),
    );
    await refreshMirror(config, 'refresh', new AbortController().signal);
    expect(
      success(
        await runToolContract(listReferenceTool, {
          topic: 'categories',
          category_prefix: ' pHaR ',
        }),
      ),
    ).toMatchObject({
      ...snapshotFields,
      categories: [{ column: 'specialty', label: 'Pharmacy', row_count: 1 }],
    });
    expect(
      success(
        await runToolContract(listReferenceTool, {
          topic: 'categories',
          category_prefix: 'absent',
        }),
      ),
    ).toMatchObject({ categories: [] });
    expect(
      success(
        await runToolContract(listReferenceTool, { topic: 'categories', category_prefix: ' \t ' }),
      ),
    ).toMatchObject({
      categories: expect.arrayContaining([
        { column: 'general', label: 'Retail Pharmacy', row_count: 1 },
        { column: 'general', label: 'Synthetic Care', row_count: 16 },
        { column: 'specialty', label: 'Pharmacy', row_count: 1 },
        { column: 'specialty', label: 'Synthetic Care', row_count: 16 },
      ]),
    });
    expect(
      success(
        await runToolContract(listReferenceTool, {
          topic: 'mirror_status',
          category_prefix: 'phar',
        }),
      ),
    ).toMatchObject({ mirror_status: { ready: true, active_row_count: 17 } });
  });

  it('returns all five reference topics with published coverage and counts', async () => {
    const authorities = listReferenceTool.output.parse(
      success(await runToolContract(listReferenceTool, { topic: 'exclusion_types' })),
    );
    expect(authorities.exclusion_types).toHaveLength(23);
    expect(authorities.exclusion_types).toContainEqual(
      expect.objectContaining({ code: 'Uncataloged-Synthetic', status: 'unknown' }),
    );
    expect(
      success(await runToolContract(listReferenceTool, { topic: 'categories' })),
    ).toMatchObject({
      categories: [
        { column: 'general', label: 'Synthetic Care', row_count: 17 },
        { column: 'specialty', label: 'Synthetic Care', row_count: 17 },
      ],
    });
    expect(
      success(await runToolContract(listReferenceTool, { topic: 'reinstatement_and_waiver' })),
    ).toMatchObject({
      reinstatement_and_waiver: { supplement_months: [{ month: '2026-10' }, { month: '2026-11' }] },
    });
    expect(
      success(await runToolContract(listReferenceTool, { topic: 'screening_guidance' })),
    ).toMatchObject({
      ...snapshotFields,
      screening_guidance: {
        cadence: expect.stringContaining('monthly'),
        names: expect.stringContaining('former names'),
      },
    });
    expect(
      success(await runToolContract(listReferenceTool, { topic: 'mirror_status' })),
    ).toMatchObject({
      ...snapshotFields,
      mirror_status: {
        ready: true,
        active_raw_count: 18,
        active_row_count: 17,
        reinstatement_row_count: 2,
        last_outcome: 'success',
        supplement_months: [
          { month: '2026-10', row_count: 1 },
          { month: '2026-11', row_count: 1 },
        ],
      },
    });
  });
});
