/** @fileoverview MCP contracts over a synthetic, production-imported LEIE snapshot. */
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { z } from '@cyanheads/mcp-ts-core';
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
import { activeRows, address, fakeLeie, npi, person } from '../helpers/synthetic-leie.js';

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
    const nameResult = await runToolContract(screenNameTool, {
      parties: [{ kind: 'entity', name: 'A&B Inc' }],
    });
    failure(nameResult, -32010, 'mirror_unavailable', /mirror (directory|remains)/);
    expect(JSON.stringify(nameResult)).not.toContain(config.mirrorDir);
  });
});

describe('screening regressions', () => {
  type NameInput = z.input<typeof screenNameTool.input>['parties'][number];
  type IdentifierInput = z.input<typeof screenIdentifierTool.input>['identifiers'][number];

  type ActiveRows = Parameters<ReturnType<typeof fakeLeie>['replace']>[0];

  async function publish(
    rows: ActiveRows,
    reinstatements: ActiveRows = [{ BUSNAME: 'THE SYNTHETIC HOME HEALTH STOR' }],
  ) {
    const upstream = fakeLeie();
    upstream.replace(rows);
    upstream.replaceNovemberReinstatements(
      reinstatements.map((row) => ({ ...row, REINDATE: '20261103' })),
    );
    await refreshMirror(config, 'init', new AbortController().signal);
  }

  async function screen(parties: NameInput[]) {
    return screenNameTool.output.parse(success(await runToolContract(screenNameTool, { parties })));
  }

  it('preserves exact business evidence, literal long-form names, and ordinary fuzzy ranking', async () => {
    const rows = [
      'DC CENTER INC',
      'DC PAIN CENTER INC',
      'COMPANY',
      'PROFESSIONAL MEDICAL TRANSPORT',
    ].map((BUSNAME) => ({ BUSNAME }));
    await publish(rows, rows);
    const { results } = await screen([
      { kind: 'entity', name: 'DC Center, Inc.' },
      { kind: 'entity', name: 'Company' },
      { kind: 'entity', name: 'Professional Medical Transport' },
      { kind: 'entity', name: 'Professional Medical Transport', match_mode: 'prefix' },
    ]);
    expect(results).toMatchObject([
      {
        query: { name: 'DC CENTER' },
        hits: [
          {
            name: 'DC CENTER INC',
            match: { mode: 'strict', similarity: { name: 1 }, fields_matched: ['name'] },
          },
          { name: 'DC PAIN CENTER INC', match: { mode: 'fuzzy', fields_matched: ['name_tokens'] } },
        ],
        reinstated: [{ name: 'DC CENTER INC' }],
      },
      { query: { name: 'COMPANY' }, hits: [{ name: 'COMPANY', match: { mode: 'strict' } }] },
      { hits: [{ name: 'PROFESSIONAL MEDICAL TRANSPORT', match: { mode: 'strict' } }] },
      {
        status: 'refused',
        reason: 'invalid_match_mode',
        notice: expect.stringContaining('standard mode'),
      },
    ]);
  });

  it('keeps full given names exact and interior entity initials meaningful', async () => {
    const rows = [
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'MI OK', MIDNAME: 'SONG' },
      { BUSNAME: 'SYNTHETIC P C VENTURES' },
      { BUSNAME: 'THE INC' },
    ];
    await publish(rows, rows);
    const { results } = await screen([
      { ...party, first_name: 'Mi Ok' },
      { ...party, first_name: 'M', middle_name: 'Song' },
      { kind: 'entity', name: 'Synthetic Ventures' },
      { kind: 'entity', name: 'Synthetic P C Ventures' },
      { kind: 'entity', name: 'The Inc.' },
    ]);
    expect(results).toMatchObject([
      {
        hits: [{ name: 'MI OK SONG SYNTHWICK', match: { mode: 'strict' } }],
        reinstated: [{ name: 'MI OK SONG SYNTHWICK' }],
      },
      { hits: [], reinstated: [] },
      { hits: [{ match: { mode: 'fuzzy' } }], reinstated: [] },
      {
        hits: [{ name: 'SYNTHETIC P C VENTURES', match: { mode: 'strict' } }],
        reinstated: [{ name: 'SYNTHETIC P C VENTURES' }],
      },
      { hits: [{ name: 'THE INC', match: { mode: 'strict' } }], reinstated: [{ name: 'THE INC' }] },
    ]);
  });

  it('matches whole tokens of a compound published FIRSTNAME as paged active candidates', async () => {
    const rows = [
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'LEE', MIDNAME: 'ANN' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'LEE ANNA' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'MI OK', MIDNAME: 'SONG' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'O BERGAMOT' },
      ...Array.from({ length: 20 }, (_, index) => ({
        LASTNAME: 'SYNTHWICK',
        FIRSTNAME: `MI SYNTH${index}`,
      })),
    ];
    await publish(rows, rows);

    const { results } = await screen([
      { ...party, first_name: 'Lee', middle_name: 'Anna' },
      { ...party, first_name: 'Lee' },
      { ...party, first_name: 'Anna' },
      { ...party, first_name: 'Mi', middle_name: 'Ok' },
      { ...party, first_name: 'Mi' },
      { ...party, first_name: 'M', middle_name: 'Song' },
      { ...party, first_name: 'O' },
      { ...party, first_name: 'Okra' },
      { ...party, first_name: 'Ok', last_name: 'Unrelated' },
    ]);
    const part = { mode: 'fuzzy', fields_matched: ['last_name', 'first_name_part'] };
    const lee = {
      hits: [
        { name: 'LEE ANN SYNTHWICK', match: { mode: 'strict' } },
        { name: 'LEE ANNA SYNTHWICK', match: part },
      ],
      reinstated: [{ name: 'LEE ANN SYNTHWICK' }],
    };
    expect(results).toMatchObject([
      lee,
      lee,
      { hits: [{ name: 'LEE ANNA SYNTHWICK', match: part }], reinstated: [] },
      {
        total: 21,
        next_offset: 10,
        hits: [
          { name: 'MI OK SONG SYNTHWICK', match: part },
          ...Array.from({ length: 9 }, () => ({ match: part })),
        ],
        reinstated: [],
      },
      { total: 21, next_offset: 10, reinstated: [] },
      { total: 0, hits: [], reinstated: [] },
      { total: 0, hits: [], reinstated: [] },
      { total: 0, hits: [], reinstated: [] },
      { total: 0, hits: [], reinstated: [] },
    ]);

    const names = new Set<string>();
    let offset = 0;
    for (const next of [10, 20, null]) {
      const result = (await screen([{ ...party, first_name: 'Mi', offset }])).results[0];
      if (result?.status !== 'screened') throw new Error('Expected a screened result.');
      expect(result).toMatchObject({ total: 21, next_offset: next, reinstated: [] });
      for (const hit of result.hits) names.add(hit.name);
      offset = next ?? 30;
    }
    expect(names.size).toBe(21);
    expect((await screen([{ ...party, first_name: 'Mi', offset }])).results[0]).toMatchObject({
      total: 21,
      hits: [],
      next_offset: null,
      notice: expect.stringContaining('no further'),
    });
  });

  it('equates ampersands and AND in ordinary and full-width entity matches', async () => {
    const ampersand = 'A & H VITAMINS SUPPLY CORP';
    const conjunction = 'Q AND Z FLATWARE CORP';
    const cutAmpersand = 'SYNTHWIDE A & H SUPPLIES, INC.';
    const cutConjunction = 'SYNTHWIDE Z AND Q MERCANTILE C';
    const cutAtA = 'SYNTHWIDE INVENTORY SUPPLIES A';
    const cutAtAn = 'SYNTHWIDE SYNTHETIC STOCKS, AN';
    const short = 'SYNTHWIDE K & M SUPPLY BUILD';
    expect(cutAmpersand).toHaveLength(30);
    expect(cutConjunction).toHaveLength(30);
    expect(cutAtA).toHaveLength(30);
    expect(cutAtAn).toHaveLength(30);
    expect(short).toHaveLength(28);
    const strictNames = [ampersand, conjunction, cutAmpersand, cutConjunction, cutAtA, cutAtAn];
    const rows = [...strictNames, short].map((BUSNAME) => ({ BUSNAME }));
    await publish(rows, rows);

    const { results } = await screen([
      { kind: 'entity', name: 'A and H Vitamins Supply Corp' },
      { kind: 'entity', name: 'Q & Z Flatware Corp' },
      { kind: 'entity', name: 'Synthwide A and H Supplies, Inc. of Seattle' },
      { kind: 'entity', name: 'Synthwide Z & Q Mercantile Company of Seattle' },
      { kind: 'entity', name: 'Synthwide Inventory Supplies and Equipment' },
      { kind: 'entity', name: 'Synthwide Synthetic Stocks & Bonds' },
      { kind: 'entity', name: 'Synthwide K and M Supply Building of Seattle' },
      { kind: 'entity', name: 'Synthwide A and H Supplies Partners of Seattle' },
    ]);
    for (const [index, name] of strictNames.entries()) {
      const result = results[index];
      if (result?.status !== 'screened') throw new Error('Expected a screened result.');
      expect(result.hits[0]).toMatchObject({
        name,
        match: { mode: 'strict', fields_matched: [index < 2 ? 'name' : 'name_truncated'] },
      });
      expect(result.reinstated).toMatchObject([{ name }]);
    }
    for (const result of results.slice(strictNames.length)) {
      if (result.status !== 'screened') throw new Error('Expected a screened result.');
      expect(result.hits.every(({ match }) => match.mode === 'fuzzy')).toBe(true);
      expect(result.reinstated).toEqual([]);
    }
  });

  it('refuses ampersand-only names and preserves a literal AND name', async () => {
    const rows = [{ BUSNAME: 'AND' }, { BUSNAME: 'A & H VITAMINS SUPPLY' }];
    await publish(rows, rows);
    const { results } = await screen([
      { kind: 'entity', name: '&' },
      { kind: 'entity', name: '& INC' },
      { kind: 'entity', name: 'AND' },
      { kind: 'entity', name: 'AND LLC' },
    ]);
    const refused = {
      status: 'refused',
      reason: 'missing_name',
      notice: expect.stringContaining('letter or digit'),
    };
    const literal = {
      query: { name: 'AND' },
      total: 1,
      hits: [{ name: 'AND', match: { mode: 'strict' } }],
      reinstated: [{ name: 'AND' }],
    };
    expect(results).toMatchObject([refused, refused, literal, literal]);
  });

  it('finds omitted connectors in either dataset and preserves published qualifiers', async () => {
    const cut = 'SYNTHWIDE A & H SUPPLIES, INC.';
    expect(cut).toHaveLength(30);
    const examples = ['A B INC', 'X & Z LLC', 'STOCKS & BONDS', cut];
    const rows = examples.map((BUSNAME) => ({ BUSNAME }));
    await publish(rows, rows);
    const { results } = await screen([
      ...[
        'A&B, Inc.',
        'X Z LLC',
        'Stocks Bonds',
        'Synthwide A H Supplies Inc of Seattle',
        'Stocks AND Bonds',
        'StocksBonds',
        'Synthwide A H Supplies Partners of Seattle',
      ].map((name) => ({ kind: 'entity' as const, name })),
    ]);
    for (const [index, name] of [...examples, examples[2]].entries()) {
      expect(results[index]).toMatchObject({
        hits: [
          {
            name,
            match: { mode: 'strict', fields_matched: [index === 3 ? 'name_truncated' : 'name'] },
          },
        ],
        reinstated: [{ name }],
      });
    }
    expect(results[0]?.query).toMatchObject({ name: 'A & B' });
    for (const result of results.slice(5)) {
      if (result.status !== 'screened') throw new Error('Expected a screened result.');
      expect(result.hits.every(({ match }) => match.mode === 'fuzzy')).toBe(true);
      expect(result.reinstated).toEqual([]);
    }
  });

  it.each([
    ['INCORPORATED', 'INC'],
    ['COMPANY', 'CO'],
    ['LIMITED', 'LTD'],
    ['LIMITED LIABILITY COMPANY', 'LLC'],
    ['LIMITED LIABILITY PARTNERSHIP', 'LLP'],
    ['PROFESSIONAL LIMITED LIABILITY COMPANY', 'PLLC'],
    ['PROFESSIONAL CORPORATION', 'PC'],
    ['PROFESSIONAL ASSOCIATION', 'PA'],
    ['LIMITED PARTNERSHIP', 'LP'],
  ])('matches trailing %s, %s and no designation', async (long, short) => {
    const names = [`F ${long}`, `VR ${short}`];
    const rows = names.map((BUSNAME) => ({ BUSNAME }));
    await publish(rows, rows);
    const { results } = await screen(
      [`F ${short}`, `VR ${long}`, 'F', 'VR'].map((name) => ({ kind: 'entity' as const, name })),
    );
    for (const [index, result] of results.entries()) {
      const name = names[index % names.length];
      expect(result).toMatchObject({
        hits: expect.arrayContaining([
          expect.objectContaining({
            name,
            match: expect.objectContaining({ mode: 'strict' }),
          }),
        ]),
        reinstated: [{ name }],
      });
    }
  });

  it('completes a source-width long form without overlooking a different qualifier', async () => {
    const cut = 'SYNTHWIDE, PROFESSIONAL ASSOCI';
    const short = 'OTHER PROFESSIONAL ASSOCIA';
    expect(cut).toHaveLength(30);
    const rows = [cut, short].map((BUSNAME) => ({ BUSNAME }));
    await publish(rows, rows);
    const { results } = await screen(
      [
        'Synthwide PA',
        'Synthwide Professional Association',
        'Synthwide Professional Corporation',
        'Other Professional Association',
      ].map((name) => ({ kind: 'entity' as const, name })),
    );
    for (const result of results.slice(0, 2)) {
      expect(result).toMatchObject({
        hits: [{ name: cut, match: { mode: 'strict', fields_matched: ['name_truncated'] } }],
        reinstated: [{ name: cut }],
      });
    }
    for (const result of results.slice(2)) {
      if (result.status !== 'screened') throw new Error('Expected a screened result.');
      expect(result.hits.every(({ match }) => match.mode === 'fuzzy')).toBe(true);
      expect(result.reinstated).toEqual([]);
    }
  });

  it('continues literal full-width LIMITED through longer designations', async () => {
    const name = 'DR. SMITHS, HOME CARE, LIMITED';
    expect(name).toHaveLength(30);
    const rows = [name, 'DR SMITHS, HOME CARE, LIMITED', 'DR. SMITHS, HOME CARE, LTD....'].map(
      (BUSNAME) => ({ BUSNAME }),
    );
    await publish(rows, rows);
    const { results } = await screen(
      ['Partnership', 'Liability Company', 'Liability Partnership'].map((form) => ({
        kind: 'entity' as const,
        name: `Dr. Smiths, Home Care, Limited ${form} of Texas`,
      })),
    );
    for (const result of results) {
      if (result.status !== 'screened') throw new Error('Expected a screened result.');
      expect(result.hits.filter(({ match }) => match.mode === 'strict')).toMatchObject([
        { name, match: { fields_matched: ['name_truncated'] } },
      ]);
      expect(result.reinstated).toMatchObject([{ name }]);
    }
  });

  it.each([
    'C',
    'CO',
    'COR',
    'CORP',
    'CORPO',
    'CORPOR',
    'CORPORA',
    'CORPORAT',
    'CORPORATI',
    'CORPORATIO',
    'CORPORATION',
  ])('matches Corp and Corporation at a full-width %s boundary', async (fragment) => {
    const head = fragment === 'CORPORATION' ? 'NORTHWOOD VENTURES' : 'NORTHWOODS VENTURES';
    const name = `${head.padEnd(29 - fragment.length, '.')} ${fragment}`;
    expect(name).toHaveLength(30);
    const rows = [{ BUSNAME: name }];
    await publish(rows, rows);
    const { results } = await screen(
      ['Corp', 'Corporation', 'Corp of Texas', 'Corporation of Texas', 'Labs of Texas'].map(
        (form) => ({
          kind: 'entity' as const,
          name: `${head} ${form}`,
        }),
      ),
    );
    for (const [i, result] of results.entries()) {
      if (result.status !== 'screened') throw new Error('Expected a screened result.');
      if (i === 4) {
        expect(result.hits.every(({ match }) => match.mode === 'fuzzy')).toBe(true);
        expect(result.reinstated).toEqual([]);
        continue;
      }
      // Corporation of Texas itself normalizes to the 30-character key ending in CORPORATIO.
      const whole =
        (i < 2 && ['CO', 'CORP', 'CORPORATION'].includes(fragment)) ||
        (i === 3 && fragment === 'CORPORATIO');
      expect(result.hits).toMatchObject([
        { name, match: { mode: 'strict', fields_matched: [whole ? 'name' : 'name_truncated'] } },
      ]);
      expect(result.reinstated).toMatchObject([{ name }]);
    }
  });

  it('requires full source width and a complete Corp token for an inferred abbreviation', async () => {
    const rows = [
      { BUSNAME: 'NORTHWOODS VENTURES CORPORATI' },
      { BUSNAME: 'NORTHWOODS VENTURES CORPORATIO' },
    ];
    await publish(rows, rows);
    const { results } = await screen([
      { kind: 'entity', name: 'Northwoods Ventures Corp' },
      { kind: 'entity', name: 'Northwoods Ventures Corps of Texas' },
    ]);
    for (const [index, result] of results.entries()) {
      if (result.status !== 'screened') throw new Error('Expected a screened result.');
      const expected = index === 0 ? [{ name: 'NORTHWOODS VENTURES CORPORATIO' }] : [];
      expect(result.hits.filter(({ match }) => match.mode === 'strict')).toMatchObject(expected);
      expect(result.reinstated).toMatchObject(expected);
    }
  });

  it('keeps short names made entirely of legal designations distinct', async () => {
    const name = 'CORPORATION LIMITED';
    const rows = [{ BUSNAME: name }];
    await publish(rows, rows);
    const { results } = await screen(
      [name, 'Corporation Company', 'Corporation Professional Corporation'].map((name) => ({
        kind: 'entity' as const,
        name,
      })),
    );
    expect(results[0]).toMatchObject({
      hits: [{ name, match: { mode: 'strict', fields_matched: ['name'] } }],
      reinstated: [{ name }],
    });
    for (const result of results.slice(1)) {
      if (result.status !== 'screened') throw new Error('Expected a screened result.');
      expect(result.hits.filter(({ match }) => match.mode === 'strict')).toEqual([]);
      expect(result.reinstated).toEqual([]);
    }
  });

  it('keeps whole-name priority and the professional designation intact at full width', async () => {
    const name = 'SYNTH PROFESSIONAL CORPORATION';
    expect(name).toHaveLength(30);
    const rows = [{ BUSNAME: name }];
    await publish(rows, rows);
    const { results } = await screen(
      ['Synth PC', 'Synth PC of Texas', 'Synth Corp of Texas'].map((name) => ({
        kind: 'entity' as const,
        name,
      })),
    );
    expect(results).toMatchObject([
      {
        hits: [{ name, match: { mode: 'strict', fields_matched: ['name'] } }],
        reinstated: [{ name }],
      },
      {
        hits: [{ name, match: { mode: 'strict', fields_matched: ['name_truncated'] } }],
        reinstated: [{ name }],
      },
      { reinstated: [] },
    ]);
  });

  it('keeps LIMITED distinct from a longer liability designation on the width path', async () => {
    const cut = 'SYNTHWIDE LANTERN PRACTICE LTD';
    expect(cut).toHaveLength(30);
    const rows = [{ BUSNAME: cut }];
    await publish(rows, rows);
    const { results } = await screen(
      [
        'Synthwide Lantern Practice Limited of Seattle',
        'Synthwide Lantern Practice Limited Liability Company of Seattle',
      ].map((name) => ({ kind: 'entity' as const, name })),
    );
    expect(results[0]).toMatchObject({
      hits: [{ name: cut, match: { mode: 'strict', fields_matched: ['name_truncated'] } }],
      reinstated: [{ name: cut }],
    });
    const result = results[1];
    if (result?.status !== 'screened') throw new Error('Expected a screened result.');
    expect(result.hits.every(({ match }) => match.mode === 'fuzzy')).toBe(true);
    expect(result.reinstated).toEqual([]);
  });

  it('keeps an initial apart from a spaced legal designation at the source width', async () => {
    const cut = 'SYNTHWIDE HOME SERVICES, A P C';
    expect(cut).toHaveLength(30);
    const rows = [{ BUSNAME: cut }];
    await publish(rows, rows);
    const { results } = await screen([
      { kind: 'entity', name: 'Synthwide Home Services APC Holdings' },
      { kind: 'entity', name: 'Synthwide Home Services A P.C. Holdings' },
    ]);
    const [joinedStem, separatedDesignation] = results;
    if (joinedStem?.status !== 'screened') throw new Error('Expected a screened result.');
    expect(joinedStem.hits.every(({ match }) => match.mode !== 'strict')).toBe(true);
    expect(joinedStem.reinstated).toEqual([]);
    expect(separatedDesignation).toMatchObject({
      hits: [{ name: cut, match: { mode: 'strict', fields_matched: ['name_truncated'] } }],
      reinstated: [{ name: cut }],
    });
  });

  it('joins dotted or spaced initials without coalescing published rows', async () => {
    const cut = 'SYNTHWIDE D C SUPPLIES GROUP I';
    expect(cut).toHaveLength(30);
    const rows = ['P M O S LLC', 'JS ATLANTIC DENTAL PC', 'GS CARE CORP', 'G S CARE CORP', cut].map(
      (BUSNAME) => ({ BUSNAME }),
    );
    await publish(rows, rows);
    const { results } = await screen(
      [
        'PMOS LLC',
        'J.S. Atlantic Dental, P.C.',
        'GS Care Corp',
        'Synthwide DC Supplies Group Inc.',
        'Synthwide DC Supplies Group Partners',
      ].map((name) => ({ kind: 'entity' as const, name })),
    );
    for (const [index, name] of ['P M O S LLC', 'JS ATLANTIC DENTAL PC'].entries()) {
      expect(results[index]).toMatchObject({
        hits: [{ name, match: { mode: 'strict' } }],
        reinstated: [{ name }],
      });
    }
    expect(results[2]).toMatchObject({
      total: 2,
      hits: ['GS CARE CORP', 'G S CARE CORP'].map((name) => ({ name, match: { mode: 'strict' } })),
      reinstated: expect.arrayContaining(
        [{ name: 'GS CARE CORP' }, { name: 'G S CARE CORP' }].map((entry) =>
          expect.objectContaining(entry),
        ),
      ),
    });
    expect(results[3]).toMatchObject({
      hits: [{ name: cut, match: { mode: 'strict', fields_matched: ['name_truncated'] } }],
      reinstated: [{ name: cut }],
    });
    expect(results[4]).toMatchObject({ reinstated: [] });
  });

  it.each(['PC', 'PA', 'LLC', 'LLP', 'PLLC', 'LP'])(
    'matches plain, dotted, spaced, and omitted trailing %s on both sides',
    async (designation) => {
      const dotted = `${[...designation].join('.')}.`;
      const spaced = [...designation].join(' ');
      const names = [
        `SYNTHETIC CLINIC, ${dotted}`,
        `SYNTHETIC APOTHECARY ${spaced}`,
        `SYNTHETIC OPTICS ${designation}`,
      ];
      const rows = names.map((BUSNAME) => ({ BUSNAME }));
      await publish(rows, rows);
      const { results } = await screen([
        { kind: 'entity', name: `Synthetic Clinic ${designation}` },
        { kind: 'entity', name: `Synthetic Apothecary ${dotted}` },
        { kind: 'entity', name: `Synthetic Optics ${spaced}` },
        { kind: 'entity', name: 'Synthetic Clinic' },
        { kind: 'entity', name: 'Synthetic Apothecary' },
        { kind: 'entity', name: 'Synthetic Optics' },
      ]);
      for (const [index, result] of results.entries()) {
        const name = names[index % names.length];
        if (result.status !== 'screened') throw new Error('Expected a screened result.');
        expect(result.hits[0]).toMatchObject({ name, match: { mode: 'strict' } });
        expect(result.reinstated).toMatchObject([{ name }]);
      }
    },
  );

  it('matches alternate designation spelling at the original field boundary', async () => {
    const plain = 'SYNTHWIDE APOTHECARY GROUP PC.';
    const spaced = 'SYNTHWIDE CLOTHIERS GROUP P C.';
    expect(plain).toHaveLength(30);
    expect(spaced).toHaveLength(30);
    const rows = [plain, spaced].map((BUSNAME) => ({ BUSNAME }));
    await publish(rows, rows);
    const { results } = await screen([
      { kind: 'entity', name: 'Synthwide Apothecary Group, P.C. of Seattle' },
      { kind: 'entity', name: 'Synthwide Clothiers Group PC of Seattle' },
      { kind: 'entity', name: 'Synthwide Apothecary Group P Crafts of Seattle' },
      { kind: 'entity', name: 'Synthwide Clothiers Group P Crafts of Seattle' },
      { kind: 'entity', name: 'Synthwide Clothiers Group Partners of Seattle' },
    ]);
    for (const [index, name] of [plain, spaced].entries()) {
      const result = results[index];
      if (result?.status !== 'screened') throw new Error('Expected a screened result.');
      expect(result.hits[0]).toMatchObject({
        name,
        match: { mode: 'strict', fields_matched: ['name_truncated'] },
      });
      expect(result.reinstated).toMatchObject([{ name }]);
    }
    for (const result of results.slice(2)) {
      if (result.status !== 'screened') throw new Error('Expected a screened result.');
      expect(result.hits.every(({ match }) => match.mode === 'fuzzy')).toBe(true);
      expect(result.reinstated).toEqual([]);
    }
  });

  it('keeps partial legal designation evidence across plain and dotted field boundaries', async () => {
    const dotted = 'SYNTHWIDE LANTERN PRACTICE L.L';
    const plain = 'SYNTHWIDE LANTERN PRACTICES LL';
    expect(dotted).toHaveLength(30);
    expect(plain).toHaveLength(30);
    const rows = [dotted, plain].map((BUSNAME) => ({ BUSNAME }));
    await publish(rows, rows);

    const { results } = await screen([
      { kind: 'entity', name: 'Synthwide Lantern Practice LLC of Seattle' },
      { kind: 'entity', name: 'Synthwide Lantern Practices L.L.C. of Seattle' },
      { kind: 'entity', name: 'Synthwide Lantern Practice Lloyd of Seattle' },
      { kind: 'entity', name: 'Synthwide Lantern Practices L. Lloyd of Seattle' },
      { kind: 'entity', name: 'Synthwide Lantern Practice L C Corners of Seattle' },
    ]);
    for (const [index, name] of [dotted, plain].entries()) {
      const result = results[index];
      if (result?.status !== 'screened') throw new Error('Expected a screened result.');
      expect(result.hits[0]).toMatchObject({
        name,
        match: { mode: 'strict', fields_matched: ['name_truncated'] },
      });
      expect(result.reinstated).toMatchObject([{ name }]);
    }
    for (const result of results.slice(2)) {
      if (result.status !== 'screened') throw new Error('Expected a screened result.');
      expect(result.hits.every(({ match }) => match.mode === 'fuzzy')).toBe(true);
      expect(result.reinstated).toEqual([]);
    }
  });

  it('keeps the prior width and fuzzy similarity for a long ordinary entity name', async () => {
    const name = 'SYNTHETIC APOTHECARY SUPPLY RX';
    await publish([{ BUSNAME: name }]);
    const { results } = await screen([
      { kind: 'entity', name: 'Synthetic Apothecary Supply Fittings for Vermont' },
    ]);
    expect(results).toMatchObject([
      {
        query: { name: 'SYNTHETIC APOTHECARY SUPPLY FI' },
        hits: [{ name, match: { mode: 'fuzzy', similarity: { name: 0.9733333333333334 } } }],
        reinstated: [],
      },
    ]);
  });

  it('keeps a qualifying whole-name or first-initial route without a middle name', async () => {
    const rows = [
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'ELIZABETH' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'E' },
    ];
    await publish(rows, rows);
    const { results } = await screen([{ ...party, first_name: 'Elizabeth A' }]);
    expect(results).toMatchObject([
      {
        hits: [
          { match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_name'] } },
          { match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_initial'] } },
        ],
        reinstated: [],
      },
    ]);
  });

  it('uses an agreeing middle initial in either direction without relaxing full names', async () => {
    const rows = ['E', 'ELIZABETH', 'ELLEN', 'P'].map((MIDNAME) => ({
      LASTNAME: 'EXAMPLE',
      FIRSTNAME: 'ANN',
      MIDNAME,
    }));
    await publish(rows, rows);
    const { results } = await screen(
      ['Ann Elizabeth', 'Ann E.', 'Ann Peter', 'Ann Z'].map((first_name) => ({
        ...party,
        last_name: 'Example',
        first_name,
        middle_name: 'Wilma',
      })),
    );
    const split = (middle: string) => ({
      name: `ANN ${middle} EXAMPLE`,
      match: {
        mode: 'fuzzy',
        fields_matched: ['last_name', 'given_name_split'],
        similarity: { first: 1 },
        corroboration: { middle_name: 'mismatch' },
      },
    });
    // Even conflicting initials retain the independent whole-field ANN vs ANN Z match.
    const whole = (middle: string) => ({
      name: `ANN ${middle} EXAMPLE`,
      match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_name'] },
    });
    expect(results).toMatchObject([
      { hits: [split('E'), split('ELIZABETH')], reinstated: [] },
      { hits: [split('E'), split('ELIZABETH'), split('ELLEN'), whole('P')], reinstated: [] },
      { hits: [split('P')], reinstated: [] },
      { hits: [whole('E'), whole('ELIZABETH'), whole('ELLEN'), whole('P')], reinstated: [] },
    ]);
  });

  it('uses only leading evidence with blank or suffix-only middle fields in standard mode', async () => {
    const rows = ['', 'JR', 'ELLA'].map((MIDNAME) => ({
      LASTNAME: 'EXAMPLE',
      FIRSTNAME: 'AMY',
      MIDNAME,
    }));
    rows.push({ LASTNAME: 'EXAMPLE', FIRSTNAME: 'AMY ELIZABETH', MIDNAME: '' });
    config.redactPii = false;
    await publish(rows, rows);
    const input = {
      ...party,
      last_name: 'Example',
      first_name: 'Amy Elizabeth',
      middle_name: 'Lou',
    };
    const { results } = await screen([
      input,
      { ...input, match_mode: 'prefix' },
      { ...input, last_name: 'Unrelated' },
    ]);
    const leading = {
      mode: 'fuzzy',
      fields_matched: ['last_name', 'first_name_leading'],
      similarity: { first: 1 },
      corroboration: { middle_name: 'not_on_file' },
    };
    const exact = { name: 'AMY ELIZABETH EXAMPLE' };
    expect(results).toMatchObject([
      {
        total: 3,
        hits: [
          { ...exact, match: { mode: 'strict' } },
          { name: 'AMY EXAMPLE', match: leading },
          { name: 'AMY JR EXAMPLE', match: leading },
        ],
        reinstated: [exact],
      },
      { hits: [{ ...exact, match: { mode: 'prefix' } }], reinstated: [exact] },
      { total: 0, hits: [], reinstated: [] },
    ]);
  });

  it('uses split given names and an initial-only row’s full middle name in standard mode', async () => {
    await publish([
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'JOHN', MIDNAME: 'PHILIP' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'JOHN', MIDNAME: 'ZEBEDIAH' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'JOHN', MIDNAME: 'ALEXANDRIA' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'JOHN' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'C', MIDNAME: 'STAN' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'Q', MIDNAME: 'S' },
    ]);
    const { results } = await screen([
      { ...party, first_name: 'John Philip', middle_name: 'James' },
      { ...party, first_name: 'Stan' },
      { ...party, first_name: 'John Alexandria' },
      { ...party, first_name: 'John' },
      { ...party, last_name: 'Unrelated', first_name: 'John Philip' },
    ]);
    expect(results).toMatchObject([
      {
        total: 2,
        hits: [
          {
            name: 'JOHN PHILIP SYNTHWICK',
            match: {
              mode: 'fuzzy',
              fields_matched: ['last_name', 'given_name_split'],
              corroboration: { middle_name: 'mismatch' },
            },
          },
          {
            name: 'JOHN SYNTHWICK',
            match: {
              mode: 'fuzzy',
              fields_matched: ['last_name', 'first_name_leading'],
              corroboration: { middle_name: 'not_on_file' },
            },
          },
        ],
        reinstated: [],
      },
      {
        total: 1,
        hits: [
          {
            name: 'C STAN SYNTHWICK',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_name_from_middle'] },
          },
        ],
      },
      {
        total: 2,
        hits: [
          { name: 'JOHN ALEXANDRIA SYNTHWICK', match: { mode: 'fuzzy' } },
          {
            name: 'JOHN SYNTHWICK',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_name_leading'] },
          },
        ],
      },
      { total: 4, hits: Array.from({ length: 4 }, () => ({ match: { mode: 'strict' } })) },
      { total: 0, hits: [] },
    ]);
  });

  it('corroborates a single agreeing middle initial in either direction', async () => {
    await publish([
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'ROBOT', MIDNAME: 'LEE' },
      { LASTNAME: 'SYNTHSTONE', FIRSTNAME: 'ROBOT', MIDNAME: 'A' },
    ]);
    const { results } = await screen([
      { ...party, middle_name: 'l.' },
      { ...party, last_name: 'Synthstone', middle_name: 'Ann' },
      { ...party, middle_name: 'Lara' },
      { ...party, middle_name: 'K' },
      { ...party, middle_name: 'Lee' },
      { ...party, middle_name: ' ' },
    ]);
    expect(results).toMatchObject(
      ['initial_match', 'initial_match', 'mismatch', 'mismatch', 'match', 'not_supplied'].map(
        (middle_name) => ({
          hits: [{ match: { mode: 'strict', corroboration: { middle_name } } }],
        }),
      ),
    );
  });

  it('ignores an optional leading article in entity names and full-width entity evidence', async () => {
    const truncated = 'THE SYNTHETIC HOME HEALTH STOR';
    expect(truncated).toHaveLength(30);
    await publish([
      { BUSNAME: 'SYNTHETIC HOME HEALTH CARE INC' },
      { BUSNAME: truncated },
      { BUSNAME: 'VISIT THE CLINIC' },
      { LASTNAME: 'THE ROBOT', FIRSTNAME: 'TEST' },
    ]);
    const { results } = await screen([
      { kind: 'entity', name: 'The Synthetic Home Health Care, Inc.' },
      { kind: 'entity', name: 'Synthetic Home Health Store of Springfield' },
      { kind: 'entity', name: 'Visit The Clinic' },
      { kind: 'individual', last_name: 'The Robot', first_name: 'Test' },
    ]);
    expect(results[0]).toMatchObject({
      hits: expect.arrayContaining([
        expect.objectContaining({
          name: 'SYNTHETIC HOME HEALTH CARE INC',
          match: expect.objectContaining({ mode: 'strict' }),
        }),
      ]),
    });
    expect(results[1]).toMatchObject({
      hits: expect.arrayContaining([
        expect.objectContaining({
          name: truncated,
          match: expect.objectContaining({ mode: 'strict', fields_matched: ['name_truncated'] }),
        }),
      ]),
      reinstated: [{ name: truncated }],
    });
    expect(results[2]).toMatchObject({ query: { name: 'VISIT THE CLINIC' } });
    expect(results[3]).toMatchObject({ query: { last_name: 'THE ROBOT' } });
  });

  it('round-trips deferred inputs and positions across three screening calls', async () => {
    await publish([{ LASTNAME: 'SYNTHWICK', FIRSTNAME: 'ROBOT', NPI: npi }]);
    const refused = { kind: 'entity', name: '' } as const;
    const firstNames = await screen([...Array.from({ length: 50 }, () => party), refused, party]);
    expect(firstNames.results.map(({ index }) => index)).toEqual(
      Array.from({ length: 25 }, (_, index) => index),
    );
    const secondNames = await screen(firstNames.deferred);
    expect(secondNames.results.map(({ index }) => index)).toEqual(
      Array.from({ length: 25 }, (_, index) => index + 25),
    );
    const thirdNames = await screen(secondNames.deferred);
    expect(thirdNames.results).toMatchObject([
      { index: 50, status: 'refused', reason: 'missing_name' },
      { index: 51, status: 'screened' },
    ]);
    expect(thirdNames.deferred).toEqual([]);
    expect(
      (await screen([party, { ...party, index: 0 }])).results.map(({ index }) => index),
    ).toEqual([0, 0]);

    const ids = async (identifiers: IdentifierInput[]) =>
      screenIdentifierTool.output.parse(
        success(await runToolContract(screenIdentifierTool, { identifiers })),
      );
    const firstIds = await ids([
      ...Array.from({ length: 200 }, () => identifier),
      { ...identifier, value: 'bad' },
      { ...identifier, index: 0 },
    ]);
    expect(firstIds.results.map(({ index }) => index)).toEqual(
      Array.from({ length: 100 }, (_, index) => index),
    );
    const secondIds = await ids(firstIds.deferred);
    expect(secondIds.results.map(({ index }) => index)).toEqual(
      Array.from({ length: 100 }, (_, index) => index + 100),
    );
    const thirdIds = await ids(secondIds.deferred);
    expect(thirdIds.results).toMatchObject([
      { index: 200, status: 'invalid', guidance: expect.stringContaining('check digit') },
      { index: 0, status: 'listed' },
    ]);
    expect(thirdIds.deferred).toEqual([]);
  });

  it('rejects invalid roster positions and offsets as invalid arguments', async () => {
    await publish([{ BUSNAME: 'BLUE FOX' }]);
    for (const value of [-1, 0.5]) {
      for (const response of [
        await runToolContract(screenNameTool, { parties: [{ ...party, index: value }] }),
        await runToolContract(screenIdentifierTool, {
          identifiers: [{ ...identifier, index: value }],
        }),
        await runToolContract(screenNameTool, { parties: [{ ...party, offset: value }] }),
      ]) {
        expect(response.isError).toBe(true);
        expect(response.structuredContent).toMatchObject({
          error: { code: -32602, data: { reason: 'invalid_arguments' } },
        });
        expect(wireText(response)).toContain('Input validation error');
      }
    }
  });

  it('pages fuzzy entity and full-detail prefix candidates without re-emitting strict hits', async () => {
    config.redactPii = false;
    await publish([
      { BUSNAME: 'BLUE FOX' },
      { BUSNAME: 'BLUE & FOX' },
      { BUSNAME: 'BLUE FROG' },
      ...Array.from({ length: 21 }, (_, index) => ({ BUSNAME: `FOX BLUE CLINIC ${index}` })),
      ...Array.from({ length: 21 }, (_, index) => ({
        LASTNAME: 'TESTFAMILY',
        FIRSTNAME: `TEST${index}`,
      })),
    ]);
    const business = { kind: 'entity', name: 'Blue Fox', state: 'OR' } as const;
    const prefix = {
      kind: 'individual',
      last_name: 'Testfamily',
      first_name: 'Test',
      match_mode: 'prefix',
    } as const;
    const collect = async (input: NameInput, total: number, firstPageSize: number) => {
      const names: string[] = [];
      let offset = 0;
      for (const next of [10, 20, null]) {
        const result = (await screen([{ ...input, ...(offset > 0 && { offset }) }])).results[0];
        if (result?.status !== 'screened') throw new Error('Expected screened results.');
        expect(result.total).toBe(total);
        expect(result.next_offset).toBe(next);
        if (offset === 0) expect(result.hits).toHaveLength(firstPageSize);
        if (next !== null) expect(result.notice).toContain(`offset ${next}`);
        names.push(...result.hits.map(({ name }) => name));
        offset = next ?? 30;
      }
      expect(new Set(names).size).toBe(total);
      const beyond = (await screen([{ ...input, offset }])).results[0];
      expect(beyond).toMatchObject({
        total,
        hits: [],
        next_offset: null,
        notice: expect.stringMatching(/no further|exhausted/i),
      });
      expect(beyond?.notice).not.toContain('No active-list candidates matched');
      return names;
    };
    const names = await collect(business, 24, 12);
    expect(names.slice(0, 2)).toEqual(['BLUE FOX', 'BLUE & FOX']);
    expect(names.slice(2, -1)).toEqual(
      Array.from({ length: 21 }, (_, i) => `FOX BLUE CLINIC ${i}`),
    );
    expect(names.at(-1)).toBe('BLUE FROG');
    expect(await collect(prefix, 21, 10)).toEqual(
      Array.from({ length: 21 }, (_, i) => `TEST${i} TESTFAMILY`),
    );
    expect((await screen([{ ...business, name: 'Unrelated Entity' }])).results[0]).toMatchObject({
      total: 0,
      hits: [],
      next_offset: null,
      notice: expect.stringContaining('No active-list candidates matched'),
    });
  });
});

it.each([true, false])(
  'reports strict reinstatement corroboration without filtering candidates (redacted=%s)',
  async (redactPii) => {
    config.redactPii = redactPii;
    const upstream = fakeLeie();
    upstream.replaceNovemberReinstatements([
      { ...person, REINDATE: '20261103' },
      { LASTNAME: person.LASTNAME, FIRSTNAME: person.FIRSTNAME, STATE: 'OR', REINDATE: '20261104' },
      { BUSNAME: 'Synthetic Reinstated', STATE: 'WA', CITY: 'SYNTH CITY', REINDATE: '20261103' },
    ]);
    await refreshMirror(config, 'init', new AbortController().signal);
    const result = screenNameTool.output.parse(
      success(
        await runToolContract(screenNameTool, {
          parties: [
            { ...party, middle_name: 'T.', birth_year: 1980, state: 'OR', npi },
            party,
            { kind: 'entity', name: 'Synthetic Reinstated', state: 'WA', npi },
            { ...party, first_name: 'Robit' },
          ],
        }),
      ),
    );
    expect(result.results).toMatchObject([
      {
        reinstated: [
          {
            name: 'ROBOT SYNTHWICK',
            corroboration: {
              middle_name: 'not_on_file',
              birth_year: 'not_on_file',
              state: 'match',
              npi: 'not_on_file',
            },
          },
          {
            name: 'ROBOT TEST SYNTHWICK',
            birth_year: 1980,
            npi,
            state: 'WA',
            corroboration: {
              middle_name: 'initial_match',
              birth_year: 'match',
              state: 'mismatch',
              npi: 'match',
            },
            ...(!redactPii && { dob: '1980-03-12', city: 'SYNTH CITY', address, zip: '07001' }),
          },
        ],
      },
      {
        reinstated: [
          { name: 'ROBOT SYNTHWICK' },
          {
            name: 'ROBOT TEST SYNTHWICK',
            corroboration: {
              middle_name: 'not_supplied',
              birth_year: 'not_supplied',
              state: 'not_supplied',
              npi: 'not_supplied',
            },
          },
        ],
      },
      {
        reinstated: [
          {
            kind: 'entity',
            city: 'SYNTH CITY',
            corroboration: { state: 'match', npi: 'not_on_file' },
          },
        ],
      },
      { reinstated: [] },
    ]);
    const first = result.results[0];
    if (redactPii && first?.status === 'screened') {
      for (const field of ['dob', 'city', 'address', 'zip'])
        expect(first.reinstated[1]).not.toHaveProperty(field);
    }
  },
);

describe('published LEIE', () => {
  let upstream: ReturnType<typeof fakeLeie>;

  beforeEach(async () => {
    upstream = fakeLeie();
    await refreshMirror(config, 'init', new AbortController().signal);
  });

  it('preserves article-only entities and treats an absent middle name as missing evidence', async () => {
    upstream.replace(activeRows.map((row, index) => (index === 4 ? { BUSNAME: 'THE INC' } : row)));
    await refreshMirror(config, 'refresh', new AbortController().signal);
    const result = success(
      await runToolContract(screenNameTool, {
        parties: [
          { kind: 'entity', name: 'The Inc.' },
          { ...party, middle_name: 'Test' },
        ],
      }),
    );
    expect(result).toMatchObject({
      results: [
        { hits: [{ name: 'THE INC', match: { mode: 'strict' } }] },
        {
          hits: [
            { match: { corroboration: { middle_name: 'match' } } },
            { match: { corroboration: { middle_name: 'match' } } },
            {
              match: {
                mode: 'fuzzy',
                fields_matched: ['last_name', 'first_initial'],
                corroboration: { middle_name: 'not_on_file' },
              },
            },
          ],
        },
      ],
    });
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

  it('matches business names cut at the 30-character field against the full legal name', async () => {
    const cutShort = 'SYNTHWIDE HEALTH, INC. OF NORT';
    const complete = 'SYNTHWIDE HEALTH INC OF NORT';
    const cutAtDesignation = 'SYNTHWIDE HOME CARE SERVICES I';
    expect([cutShort.length, cutAtDesignation.length]).toEqual([30, 30]);
    upstream.replace(
      activeRows.map((row, index) =>
        index === 4
          ? { ...row, BUSNAME: cutShort }
          : index === 5
            ? { ...row, BUSNAME: complete }
            : index === 6
              ? { BUSNAME: cutAtDesignation, EXCLDATE: '20250601' }
              : row,
      ),
    );
    upstream.replaceNovemberReinstatements([
      { BUSNAME: cutShort, EXCLDATE: '20200101', REINDATE: '20261103' },
    ]);
    await refreshMirror(config, 'refresh', new AbortController().signal);
    const { results } = screenNameTool.output.parse(
      success(
        await runToolContract(screenNameTool, {
          parties: [
            { kind: 'entity', name: 'Synthwide Health Inc of Northern California' },
            { kind: 'entity', name: 'Synthwide Home Care Services, Inc.' },
            { kind: 'entity', name: 'Synthwide Health Partners of Northern California' },
          ],
        }),
      ),
    );
    const evidence = (index: number) => {
      const result = results[index];
      if (result?.status !== 'screened') throw new Error('Expected a screened result.');
      return {
        hits: result.hits.map(({ name, match }) => [name, match.mode, match.fields_matched]),
        reinstated: result.reinstated.map(({ name }) => name),
      };
    };
    const full = evidence(0);
    expect(full.hits[0]).toEqual([cutShort, 'strict', ['name_truncated']]);
    expect(full.hits).toContainEqual([complete, 'fuzzy', ['name']]);
    expect(full.reinstated).toEqual([cutShort]);
    expect(evidence(1).hits[0]).toEqual([cutAtDesignation, 'strict', ['name_truncated']]);
    const other = evidence(2);
    expect(other.hits.filter(([, mode]) => mode === 'strict')).toEqual([]);
    expect(other.reinstated).toEqual([]);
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

  it('reads a full category label as the published label OIG cut at 20 characters', async () => {
    upstream.replace(
      activeRows.map((row) =>
        'BUSNAME' in row && row.BUSNAME === 'Synthetic Square Inc'
          ? { ...row, GENERAL: 'SYNTHETIC BENEFIT MA', SPECIALTY: 'SYNTHETIC BENEFIT MA' }
          : row,
      ),
    );
    await refreshMirror(config, 'refresh', new AbortController().signal);
    expect(
      success(
        await runToolContract(searchExclusionsTool, { category: 'Synthetic Benefit Manager' }),
      ),
    ).toMatchObject({
      exclusions: [{ name: 'Synthetic Square Inc', category_matched_in: ['general', 'specialty'] }],
      notice: expect.stringContaining('"SYNTHETIC BENEFIT MA", which OIG cuts at 20 characters'),
    });
    failure(
      await runToolContract(searchExclusionsTool, { category: 'Synthetic Benefit Mx' }),
      -32007,
      'unknown_category',
      /categories/,
    );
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

  it('says why a discovery page is empty and what to change', async () => {
    const notice = async (input: Record<string, unknown>) =>
      searchExclusionsTool.output.parse(success(await runToolContract(searchExclusionsTool, input)))
        .notice;
    expect(await notice({ offset: 5 })).toMatch(
      /^This page is empty because offset 5 is past the last of the 2 visible rows\. Restart at offset 0/,
    );
    expect(await notice({ kind: 'individual' })).toMatch(
      /^This page is empty because all 15 matching rows are individuals\. Use oig_screen_name or oig_screen_identifier .* withheld from discovery pages\.$/,
    );
    expect(await notice({ excluded_through: '2025-12-31' })).toMatch(
      /^This page is empty because all 3 matching rows are individuals\./,
    );
    expect(await notice({ state: 'pr', exclusion_type: '1128a1' })).toMatch(
      /^This page is empty because no active row matches every supplied filter \(state, exclusion_type\)\. Filters combine with AND/,
    );
    expect(await notice({ limit: 1 })).not.toContain('This page is empty');
    config.redactPii = false;
    expect(await notice({ kind: 'individual', offset: 15 })).toMatch(
      /^This page is empty because offset 15 is past the last of the 15 visible rows\./,
    );
    const stale = await runToolContract(searchExclusionsTool, { snapshot_id: 'never-issued' });
    failure(stale, -32007, 'snapshot_changed', /Restart at offset zero/i);
    expect(wireText(stale)).toContain('does not match the current LEIE release');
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
