/** @fileoverview Discovery contracts over a synthetic, production-imported mirror. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../src/config/server-config.js';
import { screenIdentifierTool } from '../../src/mcp-server/tools/definitions/screen-identifier.tool.js';
import { searchExclusionsTool } from '../../src/mcp-server/tools/definitions/search-exclusions.tool.js';
import { searchReinstatementsTool } from '../../src/mcp-server/tools/definitions/search-reinstatements.tool.js';
import { refreshMirror } from '../../src/services/mirror/refresh-mirror.js';
import { closeServingMirror } from '../../src/services/mirror/serving-mirror.js';
import { address, fakeLeie, npi, person } from '../helpers/synthetic-leie.js';

let config: ServerConfig;
vi.mock('../../src/config/server-config.js', () => ({ getServerConfig: () => config }));

const center = { BUSNAME: 'Synthetic Care Center', EXCLTYPE: '1128b4' };
const active = [
  center,
  { BUSNAME: 'Synthetic Civil Group', EXCLTYPE: '1128Aa' },
  { BUSNAME: 'Synthetic Quality Group', EXCLTYPE: '1156' },
  { BUSNAME: 'Synthetic Uncataloged Group', EXCLTYPE: 'Uncataloged' },
  person,
];
const retained = [
  {
    BUSNAME: 'Synthetic Older',
    REINDATE: '20261002',
    EXCLTYPE: '1128b5',
    GENERAL: 'CAFÉ CARE',
    SPECIALTY: 'CAFÉ CARE',
  },
  { BUSNAME: 'Synthetic Newest', REINDATE: '20261110', EXCLTYPE: '1128b5', SPECIALTY: 'Café Care' },
  { BUSNAME: 'Synthetic Tie', REINDATE: '20261110', EXCLTYPE: 'Retained-Only' },
  { ...person, REINDATE: '20261111', EXCLTYPE: '1128b5', GENERAL: 'Café Care' },
];

beforeEach(async () => {
  config = { mirrorDir: await mkdtemp(join(tmpdir(), 'oig-discovery-')), redactPii: true };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-12T00:00:00Z'));
});

async function publish(reinstatements = retained) {
  const upstream = fakeLeie();
  upstream.replace(active);
  upstream.setAdditions('2026-11', [center]);
  upstream.replaceNovemberReinstatements(reinstatements);
  await refreshMirror(config, 'init', new AbortController().signal);
  return upstream;
}

afterEach(async () => {
  await closeServingMirror();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await rm(config.mirrorDir, { recursive: true, force: true });
});

type WireResult = Awaited<ReturnType<typeof runToolContract>>;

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
  return result.structuredContent;
}

function failure(result: WireResult, code: number, reason: string, hint: RegExp) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code, data: { reason, recovery: { hint: expect.stringMatching(hint) } } },
  });
  expect(wireText(result).join('\n')).toContain(reason);
  expect(wireText(result).join('\n')).toMatch(hint);
}

it('characterizes active discovery coverage, published code matching, and redacted paging', async () => {
  await publish();
  expect(
    success(await runToolContract(searchExclusionsTool, { added_in: '2026-11' })),
  ).toMatchObject({
    entities_total: 1,
    individuals_total: 0,
    exclusions: [{ name: 'Synthetic Care Center' }],
  });
  expect(
    success(await runToolContract(searchExclusionsTool, { exclusion_type: ' 1128B4 ' })),
  ).toMatchObject({
    exclusions: [{ exclusion_type: { code: '1128b4' } }],
  });
  expect(success(await runToolContract(searchExclusionsTool, { limit: 1 }))).toMatchObject({
    entities_total: 4,
    individuals_total: 1,
    totalCount: 4,
    has_more: true,
    next_offset: 1,
  });
  failure(
    await runToolContract(searchExclusionsTool, { added_in: '2024-01' }),
    -32007,
    'addition_month_unavailable',
    /addition_months/,
  );
});

it('omits blank action months and trims padded months before validation', async () => {
  await publish();
  const omitted = success(await runToolContract(searchExclusionsTool, {}));
  for (const month of ['', ' \t ']) {
    expect(success(await runToolContract(searchExclusionsTool, { added_in: month }))).toEqual(
      omitted,
    );
  }
  expect(success(await runToolContract(searchExclusionsTool, { added_in: ' 2026-11 ' }))).toEqual(
    success(await runToolContract(searchExclusionsTool, { added_in: '2026-11' })),
  );
  for (const month of [' 2026-13 ', '0000-01']) {
    failure(
      await runToolContract(searchExclusionsTool, { added_in: month }),
      -32602,
      'invalid_arguments',
      /YYYY-MM/,
    );
  }
});

it('resolves statutory citations to published codes present in the active edition', async () => {
  await publish();
  for (const [citation, code] of [
    [' 1128(B)(4) ', '1128b4'],
    ['1128A(a)', '1128Aa'],
  ] as const) {
    const raw = searchExclusionsTool.output.parse(
      success(await runToolContract(searchExclusionsTool, { exclusion_type: code })),
    );
    const alias = searchExclusionsTool.output.parse(
      success(await runToolContract(searchExclusionsTool, { exclusion_type: citation })),
    );
    expect(alias).toEqual({ ...raw, notice: expect.stringContaining(code) });
  }
  for (const code of ['1156', 'Uncataloged']) {
    expect(
      success(await runToolContract(searchExclusionsTool, { exclusion_type: code })),
    ).toMatchObject({
      exclusions: [{ exclusion_type: { code } }],
    });
  }
  for (const citation of ['1128(b)(5)', '1128(b)(99)']) {
    failure(
      await runToolContract(searchExclusionsTool, { exclusion_type: citation }),
      -32007,
      'unknown_exclusion_type',
      /exclusion_types/,
    );
  }
});

async function reinstatements(input: z.input<typeof searchReinstatementsTool.input>) {
  return searchReinstatementsTool.output
    .extend({ totalCount: z.number() })
    .parse(success(await runToolContract(searchReinstatementsTool, input)));
}

it('keeps a directly published authority code ahead of citation lookup', async () => {
  await publish();
  const result = searchExclusionsTool.output.parse(
    success(await runToolContract(searchExclusionsTool, { exclusion_type: '1156' })),
  );
  expect(result).toMatchObject({ exclusions: [{ name: 'Synthetic Quality Group' }] });
  expect(result.notice).not.toContain('Resolved');
});

it('resolves LEIE section and U.S. Code citations against the selected dataset', async () => {
  await publish();
  for (const [citation, code] of [
    ['§1128(b)(4)', '1128b4'],
    ['section 1128 (b) (4)', '1128b4'],
    ['Sec. 1128( B )( 4 )', '1128b4'],
    ['42 U.S.C. § 1320a–7(b)(4)', '1128b4'],
    ['1320a-7a(a)', '1128Aa'],
    ['42 USC 1320c-5', '1156'],
  ]) {
    const result = success(
      await runToolContract(searchExclusionsTool, { exclusion_type: citation }),
    );
    expect(result).toMatchObject({
      exclusions: [{ exclusion_type: { code } }],
      notice: expect.stringContaining(`"${code}"`),
    });
  }
  expect(await reinstatements({ exclusion_type: '42 U.S.C. 1320a-7(b)(5)' })).toMatchObject({
    entities_total: 2,
    individuals_total: 1,
    notice: expect.stringContaining('"1128b5"'),
  });
  for (const [citation, message] of [
    ['42 U.S.C. 1320c-5', /retained reinstatement/],
    ['1128(b)(99)', /retained reinstatement/],
    ['1128Aa', /retained reinstatement/],
    ['42 U.S.C. 1320c-5(a)', /retained reinstatement/],
    ['21 U.S.C. 1320c-5', /1128b4.*1128\(b\)\(4\)/],
    ['wrong reference', /1128b4.*1128\(b\)\(4\)/],
    ['11 28(b)(5)', /1128b4.*1128\(b\)\(4\)/],
  ] as const) {
    const result = await runToolContract(searchReinstatementsTool, { exclusion_type: citation });
    failure(result, -32007, 'unknown_exclusion_type', /exclusion_types.*reinstatements/);
    expect(result.structuredContent).toMatchObject({
      error: { message: expect.stringMatching(message) },
    });
    expect(wireText(result).join('\n')).toMatch(message);
  }
});

it('counts all matching supplement rows and pages redacted evidence in effective-date order', async () => {
  const upstream = await publish();
  const filters = { supplement_month: ' 2026-11 ', state: ' wa ', limit: 1 };
  const first = await reinstatements(filters);
  expect(first).toMatchObject({
    pii_redacted: true,
    entities_total: 3,
    individuals_total: 1,
    has_more: true,
    next_offset: 1,
    reinstatements: [
      {
        kind: 'entity',
        name: 'Synthetic Newest',
        category_matched_in: [],
        reinstatement_date: '2026-11-10',
        supplement_month: '2026-11',
      },
    ],
  });
  expect(first).toHaveProperty('totalCount', 3);
  const second = await reinstatements({ ...filters, snapshot_id: first.snapshot_id, offset: 1 });
  expect(second).toMatchObject({
    has_more: true,
    next_offset: 2,
    reinstatements: [{ name: 'Synthetic Tie' }],
  });
  const third = await reinstatements({ ...filters, snapshot_id: first.snapshot_id, offset: 2 });
  expect(third).toMatchObject({
    has_more: false,
    next_offset: null,
    reinstatements: [
      {
        name: 'Synthetic Older',
        reinstatement_date: '2026-10-02',
        supplement_month: '2026-11',
        source_url: 'https://oig.hhs.gov/exclusions/downloadables/2026/2611rein.csv',
      },
    ],
  });
  expect(await reinstatements({ ...filters, limit: 200, offset: 3 })).toMatchObject({
    limit: 100,
    totalCount: 3,
    has_more: false,
    next_offset: null,
    reinstatements: [],
    notice: expect.stringMatching(/Offset 3.*capped at 100/),
  });
  upstream.setAdditions('2026-11', undefined);
  await refreshMirror(config, 'refresh', new AbortController().signal);
  failure(
    await runToolContract(searchReinstatementsTool, {
      ...filters,
      snapshot_id: first.snapshot_id,
      offset: 1,
    }),
    -32007,
    'snapshot_changed',
    /Restart at offset zero/,
  );
});

it('filters by retained Unicode vocabulary, statutory authority and inclusive dates', async () => {
  await publish();
  const filters = {
    supplement_month: '2026-11',
    category: 'café CARE',
    exclusion_type: '1128(B)(5)',
  };
  expect(await reinstatements(filters)).toMatchObject({
    entities_total: 2,
    individuals_total: 1,
    reinstatements: [
      { name: 'Synthetic Newest', category_matched_in: ['specialty'] },
      { name: 'Synthetic Older', category_matched_in: ['general', 'specialty'] },
    ],
    notice: expect.stringContaining('"1128b5"'),
  });
  expect(
    await reinstatements({
      ...filters,
      reinstated_from: '2026-10-02',
      reinstated_through: '2026-10-02',
    }),
  ).toMatchObject({
    entities_total: 1,
    individuals_total: 0,
    reinstatements: [{ name: 'Synthetic Older' }],
  });
  expect(await reinstatements({ ...filters, kind: 'individual' })).toMatchObject({
    entities_total: 0,
    individuals_total: 1,
    totalCount: 0,
    reinstatements: [],
  });
  expect(await reinstatements({ exclusion_type: 'retained-only' })).toMatchObject({
    reinstatements: [{ exclusion_type: { code: 'Retained-Only', status: 'unknown' } }],
  });
  expect(await reinstatements({ supplement_month: '2026-10', state: 'CA' })).toMatchObject({
    totalCount: 0,
    entities_total: 0,
    individuals_total: 0,
    reinstatements: [],
    notice: expect.stringMatching(/No retained reinstatement rows/),
  });
});

it('shows the published profile and retains evidence fields in full-detail mode', async () => {
  config.redactPii = false;
  await publish();
  const result = await reinstatements({ supplement_month: '2026-11', limit: 2 });
  expect(result).toMatchObject({
    pii_redacted: false,
    totalCount: 4,
    entities_total: 3,
    individuals_total: 1,
    reinstatements: [{ name: 'ROBOT TEST SYNTHWICK', kind: 'individual' }, { kind: 'entity' }],
  });
  expect(result.reinstatements[0]).toMatchObject({
    address,
    birth_year: 1980,
    category_matched_in: [],
    city: 'SYNTH CITY',
    dob: '1980-03-12',
    general: 'Café Care',
    npi,
    specialty: 'Synthetic Care',
    state: 'WA',
    upin: 'T12345',
    zip: '07001',
  });
  expect(Object.keys(result.reinstatements[0] ?? {}).sort()).toEqual([
    'address',
    'birth_year',
    'category_matched_in',
    'city',
    'dob',
    'exclusion_date',
    'exclusion_id',
    'exclusion_type',
    'general',
    'kind',
    'name',
    'npi',
    'reinstatement_date',
    'source_url',
    'specialty',
    'state',
    'supplement_month',
    'upin',
    'zip',
  ]);
  for (const field of ['dob', 'birth_year', 'npi', 'upin']) {
    expect(result.reinstatements[1]).not.toHaveProperty(field);
  }
  expect(await reinstatements({ category: 'café care', kind: 'individual' })).toMatchObject({
    reinstatements: [{ category_matched_in: ['general'] }],
  });
});

it.each([true, false])(
  'screens the same reinstatement profile by NPI and UPIN (redacted=%s)',
  async (redactPii) => {
    config.redactPii = redactPii;
    await publish();
    const result = screenIdentifierTool.output.parse(
      success(
        await runToolContract(screenIdentifierTool, {
          identifiers: [
            { type: 'npi', value: npi },
            { type: 'upin', value: 't12345' },
          ],
        }),
      ),
    );
    const [byNpi, byUpin] = result.results;
    expect(byNpi?.reinstated).toEqual(byUpin?.reinstated);
    expect(byNpi?.reinstated).toMatchObject([
      {
        kind: 'individual',
        general: 'Café Care',
        specialty: 'Synthetic Care',
        birth_year: 1980,
        npi,
        upin: 'T12345',
        state: 'WA',
        ...(!redactPii && { dob: '1980-03-12', city: 'SYNTH CITY', address, zip: '07001' }),
      },
    ]);
    if (redactPii) {
      for (const field of ['dob', 'city', 'address', 'zip']) {
        expect(byNpi?.reinstated[0]).not.toHaveProperty(field);
      }
    }
  },
);

it('lists a full capped page and continues at the effective offset', async () => {
  await publish(
    Array.from({ length: 103 }, (_, index) => ({
      BUSNAME: `Synthetic Provider ${index}`,
      REINDATE: '20261110',
      EXCLTYPE: '1128b5',
    })),
  );
  const first = await reinstatements({ supplement_month: '2026-11', limit: 200 });
  expect(first).toMatchObject({
    entities_total: 103,
    totalCount: 103,
    limit: 100,
    has_more: true,
    next_offset: 100,
  });
  expect(first.reinstatements).toHaveLength(100);
  const second = await reinstatements({
    supplement_month: '2026-11',
    limit: 200,
    offset: 100,
    snapshot_id: first.snapshot_id,
  });
  expect(second.reinstatements.map(({ name }) => name)).toEqual([
    'Synthetic Provider 100',
    'Synthetic Provider 101',
    'Synthetic Provider 102',
  ]);
  expect(second).toMatchObject({ has_more: false, next_offset: null });
});

it('reports reinstatement validation and operational errors on both surfaces', async () => {
  failure(
    await runToolContract(searchReinstatementsTool, {}),
    -32000,
    'mirror_not_ready',
    /mirror_status/,
  );
  await publish();
  for (const [input, reason, hint] of [
    [{ supplement_month: '2024-01' }, 'supplement_month_unavailable', /supplement_months/],
    [{ state: 'ZZ' }, 'invalid_state', /postal abbreviation/],
    [{ category: 'absent' }, 'unknown_category', /categories.*reinstatements/],
    [{ exclusion_type: '1128A(a)' }, 'unknown_exclusion_type', /exclusion_types.*reinstatements/],
    [
      { reinstated_from: '2026-11-02', reinstated_through: '2026-11-01' },
      'invalid_date_range',
      /on or after/,
    ],
  ] as const) {
    failure(await runToolContract(searchReinstatementsTool, input), -32007, reason, hint);
  }
  for (const [input, hint] of [
    [{ supplement_month: '2026-13' }, /YYYY-MM/],
    [{ reinstated_from: '2026-02-30' }, /YYYY-MM-DD/],
    [{ offset: -1 }, /offset/],
    [{ limit: 0 }, /limit/],
    [
      { ssn: 'SYNTHETIC-PRIVATE-MARKER' },
      /Supply only these fields: state, kind, limit, offset, snapshot_id, group_by, supplement_month, reinstated_from, reinstated_through, category, exclusion_type\./,
    ],
  ] as const) {
    const result = await runToolContract(searchReinstatementsTool, input);
    failure(result, -32602, 'invalid_arguments', hint);
    expect(JSON.stringify(result)).not.toContain('SYNTHETIC-PRIVATE-MARKER');
  }
});

it('returns operator recovery when the published database cannot be read', async () => {
  await writeFile(join(config.mirrorDir, 'redacted.sqlite'), 'deliberately invalid SQLite');
  failure(
    await runToolContract(searchReinstatementsTool, {}),
    -32010,
    'mirror_unavailable',
    /mirror (directory|remains)/,
  );
});
