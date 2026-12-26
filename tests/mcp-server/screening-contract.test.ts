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
import { searchReinstatementsTool } from '../../src/mcp-server/tools/definitions/search-reinstatements.tool.js';
import {
  joinedInitials,
  normalizeName,
  splitGivenName,
} from '../../src/services/leie/normalize-name.js';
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
      {
        hits: [
          { name: 'LEE ANNA SYNTHWICK', match: part },
          {
            name: 'LEE ANN SYNTHWICK',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_name_from_middle'] },
          },
        ],
        reinstated: [],
      },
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

  it('prefers first_name_leading when stronger than whole-field without promoting single initials', async () => {
    const rows = [
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'ELIZABETH' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'ELIZABETH ANN' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'E' },
    ];
    await publish(rows, rows);
    const { results } = await screen([
      { ...party, first_name: 'Elizabeth A' },
      { ...party, first_name: 'E. Elizabeth' },
      { ...party, first_name: 'E. A.' },
    ]);
    expect(results).toMatchObject([
      {
        hits: [
          {
            name: 'ELIZABETH SYNTHWICK',
            match: {
              mode: 'fuzzy',
              fields_matched: ['last_name', 'first_name_leading'],
              similarity: { first: 1 },
            },
          },
          {
            name: 'ELIZABETH ANN SYNTHWICK',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_name'] },
          },
          {
            name: 'E SYNTHWICK',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_initial'] },
          },
        ],
        reinstated: [],
      },
      {
        hits: [
          {
            name: 'E SYNTHWICK',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_initial'] },
          },
        ],
        reinstated: [],
      },
      {
        hits: [
          {
            name: 'E SYNTHWICK',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_initial'] },
          },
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

  it('preserves suffix refusals, non-title tokens, last/middle names, prefix spacing, and unjoined fuzzy scoring', async () => {
    for (const sample of ['J.R.', 'S.R.', 'I.V.', 'Sir John', 'Do John', 'St. Clair']) {
      const normalized = normalizeName(sample, 'first');
      expect(normalizeName(normalized, 'first')).toBe(normalized);
    }
    expect(normalizeName('Dr. Smith', 'last')).toBe('DR SMITH');
    expect(normalizeName('Sr. Maria', 'last')).toBe('SR MARIA');
    expect(normalizeName('Dr. Lee', 'middle')).toBe('DR LEE');
    expect(normalizeName('Sir John', 'first')).toBe('SIR JOHN');
    expect(normalizeName('Do John', 'first')).toBe('DO JOHN');
    expect(normalizeName('St. Clair', 'first')).toBe('ST CLAIR');

    const rows = [
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'J R' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'S R' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'I V' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'C THOMAS' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'J', MIDNAME: 'B' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'J' },
      { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'ALI' },
    ];
    await publish(rows, rows);

    const redacted = await screen([
      { ...party, first_name: 'JR' },
      { ...party, first_name: 'SR' },
      { ...party, first_name: 'IV' },
      { ...party, first_name: 'J.R.' },
      { ...party, first_name: 'S.R.' },
      { ...party, first_name: 'I.V.' },
      { ...party, first_name: 'J.B.' },
      { ...party, first_name: 'JB' },
      { ...party, first_name: 'A. L.' },
    ]);
    expect(redacted.results).toMatchObject([
      { status: 'refused', reason: 'pii_redacted' },
      { status: 'refused', reason: 'pii_redacted' },
      { status: 'refused', reason: 'pii_redacted' },
      {
        status: 'screened',
        query: { first_name: 'J R' },
        hits: [
          { name: 'J R SYNTHWICK', match: { mode: 'strict' } },
          {
            name: 'J B SYNTHWICK',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_initial'] },
          },
          {
            name: 'J SYNTHWICK',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_initial'] },
          },
        ],
        reinstated: [{ name: 'J R SYNTHWICK' }],
      },
      {
        status: 'screened',
        query: { first_name: 'S R' },
        hits: [{ name: 'S R SYNTHWICK', match: { mode: 'strict' } }],
      },
      {
        status: 'screened',
        query: { first_name: 'I V' },
        hits: [{ name: 'I V SYNTHWICK', match: { mode: 'strict' } }],
      },
      {
        status: 'screened',
        hits: [
          {
            name: 'J B SYNTHWICK',
            match: {
              mode: 'fuzzy',
              fields_matched: ['last_name', 'given_name_split'],
              similarity: { first: 1 },
            },
          },
          {
            name: 'J SYNTHWICK',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_initial'] },
          },
        ],
      },
      {
        status: 'screened',
        hits: expect.arrayContaining([
          expect.objectContaining({
            name: 'J SYNTHWICK',
            match: expect.objectContaining({
              mode: 'fuzzy',
              fields_matched: ['last_name', 'first_initial'],
            }),
          }),
        ]),
      },
      { status: 'screened', total: 0, hits: [] },
    ]);

    config.redactPii = false;
    await publish(rows, rows);
    const fullDetail = await screen([
      { ...party, first_name: 'JR' },
      { ...party, first_name: 'SR' },
      { ...party, first_name: 'IV' },
      { ...party, first_name: 'C T', match_mode: 'prefix' },
    ]);
    expect(fullDetail.results).toMatchObject([
      { status: 'refused', reason: 'missing_name' },
      { status: 'refused', reason: 'missing_name' },
      { status: 'refused', reason: 'missing_name' },
      {
        status: 'screened',
        query: { first_name: 'C T' },
        hits: [{ name: 'C THOMAS SYNTHWICK', match: { mode: 'prefix' } }],
      },
    ]);
  });

  it('ranks exact blank-middle first_name_leading ahead of weaker fuzzy matches', async () => {
    const rows = [
      { LASTNAME: 'GARCIA', FIRSTNAME: 'MARITZA' },
      { LASTNAME: 'GARCIA', FIRSTNAME: 'MARILU' },
      { LASTNAME: 'GARCIA', FIRSTNAME: 'MARIA', MIDNAME: 'LOUISA' },
      { LASTNAME: 'GARCIA', FIRSTNAME: 'MARIA' },
      { LASTNAME: 'GARCIA', FIRSTNAME: 'MARIA', MIDNAME: 'ISABEL' },
      { LASTNAME: 'GARCIA', FIRSTNAME: 'MARIELA' },
    ];
    await publish(rows, rows);
    const { results } = await screen([
      { kind: 'individual', last_name: 'Garcia', first_name: 'Maria Elena' },
    ]);
    const screened = results[0];
    if (screened?.status !== 'screened') throw new Error('Expected a screened result.');
    expect(screened.hits.map((hit) => [hit.name, hit.match.fields_matched[1]])).toEqual([
      ['MARIA GARCIA', 'first_name_leading'],
      ['MARITZA GARCIA', 'first_name_leading'],
      ['MARIELA GARCIA', 'first_name_leading'],
      ['MARILU GARCIA', 'first_name_leading'],
      ['MARIA LOUISA GARCIA', 'first_name'],
      ['MARIA ISABEL GARCIA', 'first_name'],
    ]);
    expect(screened.hits[0]?.match.similarity?.first).toBe(1);
    expect(screened.hits[2]?.match.similarity?.first).toBeGreaterThan(0.94);
    expect(screened.hits[4]?.match.similarity?.first).toBeLessThan(0.9);
  });

  it('matches full-FIRSTNAME middle names behind all higher fuzzy routes without demoting stronger hits', async () => {
    const rows = [
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'ADRIANA', MIDNAME: 'ELIZABETH' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'E' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'ELISABETH' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'E', MIDNAME: 'ELIZABETH' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'ELIZABETH MARIE' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'ELIZABETH' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'MARNIE', MIDNAME: 'MARIE' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'ADRIANA', MIDNAME: 'MARIE' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'ELIZABETH', MIDNAME: 'ANN' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'ADRIANA', MIDNAME: 'ELIZABETH ANN' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'E', MIDNAME: 'ELIZABETH ANN' },
    ];
    await publish(rows, rows);
    const { results } = await screen([
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Elizabeth' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Marie' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Elizabeth Ann' },
    ]);

    const elizabeth = results[0];
    if (elizabeth?.status !== 'screened') throw new Error('Expected a screened result.');
    expect(
      elizabeth.hits.map((hit) => [hit.name, hit.match.mode, hit.match.fields_matched[1]]),
    ).toEqual([
      ['ELIZABETH QUXWHITFELD', 'strict', 'first_name'],
      ['ELIZABETH ANN QUXWHITFELD', 'strict', 'first_name'],
      ['E ELIZABETH QUXWHITFELD', 'fuzzy', 'first_name_from_middle'],
      ['ELIZABETH MARIE QUXWHITFELD', 'fuzzy', 'first_name_part'],
      ['ELISABETH QUXWHITFELD', 'fuzzy', 'first_name'],
      ['E ELIZABETH ANN QUXWHITFELD', 'fuzzy', 'first_name_from_middle'],
      ['E QUXWHITFELD', 'fuzzy', 'first_initial'],
      ['ADRIANA ELIZABETH QUXWHITFELD', 'fuzzy', 'first_name_from_middle'],
      ['ADRIANA ELIZABETH ANN QUXWHITFELD', 'fuzzy', 'first_name_from_middle'],
    ]);
    expect(elizabeth.reinstated.map(({ name }) => name)).toEqual([
      'ELIZABETH QUXWHITFELD',
      'ELIZABETH ANN QUXWHITFELD',
    ]);

    const marie = results[1];
    if (marie?.status !== 'screened') throw new Error('Expected a screened result.');
    expect(marie.hits.map((hit) => [hit.name, hit.match.fields_matched[1]])).toEqual([
      ['ELIZABETH MARIE QUXWHITFELD', 'first_name_part'],
      ['MARNIE MARIE QUXWHITFELD', 'first_name'],
      ['ADRIANA MARIE QUXWHITFELD', 'first_name_from_middle'],
    ]);

    const elizabethAnn = results[2];
    if (elizabethAnn?.status !== 'screened') throw new Error('Expected a screened result.');
    expect(elizabethAnn.hits.map((hit) => [hit.name, hit.match.fields_matched[1]])).toEqual([
      ['ELIZABETH QUXWHITFELD', 'first_name_leading'],
      ['ELIZABETH ANN QUXWHITFELD', 'given_name_split'],
      ['E ELIZABETH ANN QUXWHITFELD', 'first_name_from_middle'],
      ['ELISABETH QUXWHITFELD', 'first_name_leading'],
      ['E ELIZABETH QUXWHITFELD', 'first_name_from_middle'],
      ['ELIZABETH MARIE QUXWHITFELD', 'first_name_leading'],
      ['E QUXWHITFELD', 'first_initial'],
      ['ADRIANA ELIZABETH ANN QUXWHITFELD', 'first_name_from_middle'],
      ['ADRIANA ELIZABETH QUXWHITFELD', 'first_name_from_middle'],
    ]);
  });

  it('matches initial-first given_name_split on full FIRSTNAME without matching initials or blank middle', async () => {
    const rows = [
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'ADRIANA', MIDNAME: 'ELIZABETH' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'ADRIANA', MIDNAME: 'E' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'ADRIANA' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'A', MIDNAME: 'ELIZABETH' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'ANDREW', MIDNAME: 'JOHN' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'BARBARA', MIDNAME: 'JOHN' },
    ];
    await publish(rows, rows);
    const { results } = await screen([
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'A. Elizabeth' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'A. Elisabeth' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'A. E.' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'A. John' },
    ]);
    expect(results).toMatchObject([
      {
        total: 2,
        hits: [
          {
            name: 'ADRIANA ELIZABETH QUXWHITFELD',
            match: {
              mode: 'fuzzy',
              fields_matched: ['last_name', 'given_name_split'],
              similarity: { first: 1 },
            },
          },
          {
            name: 'A ELIZABETH QUXWHITFELD',
            match: {
              mode: 'fuzzy',
              fields_matched: ['last_name', 'given_name_split'],
              similarity: { first: 1 },
            },
          },
        ],
        reinstated: [],
      },
      {
        total: 2,
        hits: [
          {
            name: 'ADRIANA ELIZABETH QUXWHITFELD',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'given_name_split'] },
          },
          {
            name: 'A ELIZABETH QUXWHITFELD',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'given_name_split'] },
          },
        ],
        reinstated: [],
      },
      {
        total: 1,
        hits: [
          {
            name: 'A ELIZABETH QUXWHITFELD',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'given_name_split'] },
          },
        ],
        reinstated: [],
      },
      {
        total: 3,
        hits: [
          {
            name: 'ANDREW JOHN QUXWHITFELD',
            match: {
              mode: 'fuzzy',
              fields_matched: ['last_name', 'given_name_split'],
              similarity: { first: 1 },
            },
          },
          {
            name: 'A ELIZABETH QUXWHITFELD',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_initial'] },
          },
          {
            name: 'BARBARA JOHN QUXWHITFELD',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_name_from_middle'] },
          },
        ],
        reinstated: [],
      },
    ]);
  });

  it('pages demoted first_name_from_middle candidates and leaves prefix mode unchanged', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({
      LASTNAME: 'QUXWHITFELD',
      FIRSTNAME: `ZOE${index}`,
      MIDNAME: 'ELIZABETH',
    }));
    config.redactPii = false;
    await publish(rows, rows);
    const { results } = await screen([
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Elizabeth' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Elizabeth', offset: 10 },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Elizabeth', offset: 20 },
      {
        kind: 'individual',
        last_name: 'Quxwhitfeld',
        first_name: 'Elizabeth',
        match_mode: 'prefix',
      },
    ]);
    expect(results).toMatchObject([
      { total: 12, fuzzy_capped: true, next_offset: 10, reinstated: [] },
      { total: 12, fuzzy_capped: false, next_offset: null, reinstated: [] },
      {
        total: 12,
        hits: [],
        fuzzy_capped: false,
        next_offset: null,
        notice: expect.stringContaining('no further'),
      },
      { total: 0, hits: [], prefix_capped: false, next_offset: null, reinstated: [] },
    ]);
    if (results[0]?.status !== 'screened' || results[1]?.status !== 'screened') {
      throw new Error('Expected screened results.');
    }
    expect(results[0].hits).toHaveLength(10);
    expect(results[1].hits).toHaveLength(2);
  });

  it('strips leading courtesy titles in first_name and splitGivenName while preserving standalone DR and suffix refusals', async () => {
    const rows = [
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'CAROLYN' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'DR' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'MARY' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'CHRISTOPHERJOHN' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'ADRIANA', MIDNAME: 'ELIZABETH' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'MARIA' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'MARITZA' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'J', MIDNAME: 'B' },
    ];
    await publish(rows, rows);

    const titledCarolyns = [
      'Dr. Carolyn',
      'Mr. Carolyn',
      'Mrs. Carolyn',
      'Ms. Carolyn',
      'Miss Carolyn',
      'Prof. Carolyn',
      'Rev. Carolyn',
      'Fr. Carolyn',
      'Sr. Carolyn',
      'Sister Carolyn',
      'Rev. Dr. Carolyn',
      'Prof. Dr. Carolyn',
    ];
    const { results } = await screen([
      ...titledCarolyns.map((first_name) => ({
        kind: 'individual' as const,
        last_name: 'Quxwhitfeld',
        first_name,
      })),
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'DR' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Dr.' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Dr. Jr.' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Rev. Sr.' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Sr. Mary' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Mary Sr.' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Dr. Mary Jr.' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Dr. Christopherjohn' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Dr. A. Elizabeth' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Dr. Maria Elena' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Dr. J. B.' },
    ]);

    for (let i = 0; i < titledCarolyns.length; i++) {
      expect(results[i]).toMatchObject({
        status: 'screened',
        query: { first_name: 'CAROLYN' },
        total: 1,
        hits: [{ name: 'CAROLYN QUXWHITFELD', match: { mode: 'strict' } }],
        reinstated: [{ name: 'CAROLYN QUXWHITFELD' }],
      });
    }
    const offset = titledCarolyns.length;
    expect(results.slice(offset)).toMatchObject([
      {
        status: 'screened',
        query: { first_name: 'DR' },
        hits: [{ name: 'DR QUXWHITFELD', match: { mode: 'strict' } }],
        reinstated: [{ name: 'DR QUXWHITFELD' }],
      },
      {
        status: 'screened',
        query: { first_name: 'DR' },
        hits: [{ name: 'DR QUXWHITFELD', match: { mode: 'strict' } }],
        reinstated: [{ name: 'DR QUXWHITFELD' }],
      },
      { status: 'refused', reason: 'pii_redacted' },
      { status: 'refused', reason: 'pii_redacted' },
      {
        status: 'screened',
        query: { first_name: 'MARY' },
        hits: [{ name: 'MARY QUXWHITFELD', match: { mode: 'strict' } }],
        reinstated: [{ name: 'MARY QUXWHITFELD' }],
      },
      {
        status: 'screened',
        query: { first_name: 'MARY' },
        hits: [{ name: 'MARY QUXWHITFELD', match: { mode: 'strict' } }],
        reinstated: [{ name: 'MARY QUXWHITFELD' }],
      },
      {
        status: 'screened',
        query: { first_name: 'MARY' },
        hits: [{ name: 'MARY QUXWHITFELD', match: { mode: 'strict' } }],
        reinstated: [{ name: 'MARY QUXWHITFELD' }],
      },
      {
        status: 'screened',
        query: { first_name: 'CHRISTOPHERJOHN' },
        hits: [{ name: 'CHRISTOPHERJOHN QUXWHITFELD', match: { mode: 'strict' } }],
        reinstated: [{ name: 'CHRISTOPHERJOHN QUXWHITFELD' }],
      },
      {
        status: 'screened',
        query: { first_name: 'A ELIZABETH' },
        hits: [
          {
            name: 'ADRIANA ELIZABETH QUXWHITFELD',
            match: {
              mode: 'fuzzy',
              fields_matched: ['last_name', 'given_name_split'],
              similarity: { first: 1 },
            },
          },
        ],
      },
      {
        status: 'screened',
        query: { first_name: 'MARIA ELENA' },
        hits: [
          {
            name: 'MARIA QUXWHITFELD',
            match: {
              mode: 'fuzzy',
              fields_matched: ['last_name', 'first_name_leading'],
              similarity: { first: 1 },
            },
          },
          {
            name: 'MARITZA QUXWHITFELD',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_name_leading'] },
          },
        ],
      },
      {
        status: 'screened',
        query: { first_name: 'J B' },
        hits: [
          {
            name: 'J B QUXWHITFELD',
            match: {
              mode: 'fuzzy',
              fields_matched: ['last_name', 'given_name_split'],
              similarity: { first: 1 },
            },
          },
        ],
      },
    ]);
    expect(splitGivenName('Dr. A. Elizabeth')).toEqual({ first: 'A', middle: 'ELIZABETH' });
    expect(splitGivenName('Dr. J. B.')).toEqual({ first: 'J', middle: 'B' });

    config.redactPii = false;
    await publish(rows, rows);
    const fullDetailRefusals = await screen([
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Dr. Jr.' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Rev. Sr.' },
    ]);
    expect(fullDetailRefusals.results).toMatchObject([
      { status: 'refused', reason: 'missing_name' },
      { status: 'refused', reason: 'missing_name' },
    ]);
  });

  it('matches joined and spaced initials strictly across active and reinstatement rows without fuzzy joining', async () => {
    expect(joinedInitials('J B')).toBe('JB');
    expect(joinedInitials('R C')).toBe('RC');
    expect(joinedInitials('J B C')).toBe('JBC');
    expect(joinedInitials('JB')).toBe('JB');
    expect(joinedInitials('J')).toBe('J');
    expect(joinedInitials('')).toBe('');
    expect(joinedInitials('C THOMAS')).toBe('C THOMAS');
    expect(joinedInitials('A 1')).toBe('A 1');

    const rows = [
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'JB' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'J B' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'R C' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'J', MIDNAME: 'B' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'J' },
      { LASTNAME: 'QUXWHITFELD', FIRSTNAME: 'ALI' },
      { LASTNAME: 'SMITH', FIRSTNAME: 'JB' },
    ];
    await publish(rows, rows);
    const { results } = await screen([
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'J.B.' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'J B' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'J.B. Jr.' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'Dr. J. B.' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'JB' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'RC' },
      { kind: 'individual', last_name: 'Smyth', first_name: 'J.B.' },
      { kind: 'individual', last_name: 'Quxwhitfeld', first_name: 'A. L.' },
    ]);

    const bothJbStrict = [
      {
        name: 'JB QUXWHITFELD',
        match: {
          mode: 'strict',
          fields_matched: ['last_name', 'first_name'],
          similarity: { last: 1, first: 1 },
        },
      },
      {
        name: 'J B QUXWHITFELD',
        match: {
          mode: 'strict',
          fields_matched: ['last_name', 'first_name'],
          similarity: { last: 1, first: 1 },
        },
      },
    ];
    const bothJbReinstated = [{ name: 'JB QUXWHITFELD' }, { name: 'J B QUXWHITFELD' }];
    for (let i = 0; i < 4; i++) {
      expect(results[i]).toMatchObject({
        status: 'screened',
        query: { first_name: 'J B' },
        hits: [
          ...bothJbStrict,
          {
            name: 'J B QUXWHITFELD',
            match: {
              mode: 'fuzzy',
              fields_matched: ['last_name', 'given_name_split'],
              similarity: { first: 1 },
            },
          },
          {
            name: 'J QUXWHITFELD',
            match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_initial'] },
          },
        ],
        reinstated: bothJbReinstated,
      });
    }
    expect(results[4]).toMatchObject({
      status: 'screened',
      query: { first_name: 'JB' },
      hits: [
        ...bothJbStrict,
        {
          name: 'J B QUXWHITFELD',
          match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_initial'] },
        },
        {
          name: 'J QUXWHITFELD',
          match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_initial'] },
        },
      ],
      reinstated: bothJbReinstated,
    });
    expect(results[5]).toMatchObject({
      status: 'screened',
      query: { first_name: 'RC' },
      hits: [
        {
          name: 'R C QUXWHITFELD',
          match: {
            mode: 'strict',
            fields_matched: ['last_name', 'first_name'],
            similarity: { last: 1, first: 1 },
          },
        },
      ],
      reinstated: [{ name: 'R C QUXWHITFELD' }],
    });
    expect(results[6]).toMatchObject({
      status: 'screened',
      query: { last_name: 'SMYTH', first_name: 'J B' },
      hits: [
        {
          name: 'JB SMITH',
          match: {
            mode: 'fuzzy',
            fields_matched: ['last_name', 'first_name'],
            similarity: { first: 1 },
          },
        },
      ],
      reinstated: [],
    });
    expect(results[7]).toMatchObject({
      status: 'screened',
      query: { first_name: 'A L' },
      total: 0,
      hits: [],
      reinstated: [],
    });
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

  it('keeps existing identifier guidance for listed, invalid, and exclusion_id lookups and unaffected name notices', async () => {
    const listedNpi = '1000000004';
    const unusedNpi = '1000000012';
    const listedId = createHash('sha256')
      .update('SYNTHWICK|ROBOT|TEST||1128a1|20240101')
      .digest('hex')
      .slice(0, 16);
    const reinstatedOnlyId = createHash('sha256')
      .update('REINONLY|ALEX|||1128a1|20230501')
      .digest('hex')
      .slice(0, 16);
    await publish(
      [
        { ...person, NPI: listedNpi, UPIN: 'T12345' },
        { LASTNAME: 'SMITH', FIRSTNAME: 'JO' },
        { LASTNAME: 'SMITH', FIRSTNAME: 'AL' },
        { LASTNAME: 'SMITH', FIRSTNAME: 'MI' },
        { LASTNAME: 'SMITH', FIRSTNAME: 'JB' },
        { BUSNAME: 'X' },
      ],
      [
        { ...person, NPI: listedNpi, UPIN: 'T12345' },
        { LASTNAME: 'REINONLY', FIRSTNAME: 'ALEX', EXCLDATE: '20230501' },
      ],
    );
    const identifierOutput = screenIdentifierTool.output.parse(
      success(
        await runToolContract(screenIdentifierTool, {
          identifiers: [
            { type: 'npi', value: listedNpi },
            { type: 'upin', value: 'T12345' },
            { type: 'npi', value: '1234567890' },
            { type: 'upin', value: '00000' },
            { type: 'exclusion_id', value: 'not-hex' },
            { type: 'exclusion_id', value: listedId },
            { type: 'exclusion_id', value: reinstatedOnlyId },
            { type: 'exclusion_id', value: 'abcdef0123456789' },
          ],
        }),
      ),
    );
    const activeListedGuidance =
      'Active-list candidates matched the LEIE snapshot dated 2026-12-06. Verify candidates with SSN for individuals or EIN for entities in the OIG Online Searchable Database at https://exclusions.oig.hhs.gov/. Keep SSN and EIN out of tool calls. Reinstatement dates and supplement months are shown separately. Check identity and current eligibility with OIG. See https://oig.hhs.gov/exclusions/leie-database-supplement-downloads/.';
    const ordinaryNoMatch =
      'No active-list candidates matched the LEIE snapshot dated 2026-12-06. This result does not establish clearance. Screen nicknames and former names separately and consult the OIG Online Searchable Database at https://exclusions.oig.hhs.gov/. The LEIE omits CMS exclusions outside this OIG feed. See https://oig.hhs.gov/faqs/exclusions-faq/.';
    expect(identifierOutput.results.map(({ status, guidance }) => ({ status, guidance }))).toEqual([
      { status: 'listed', guidance: activeListedGuidance },
      { status: 'listed', guidance: activeListedGuidance },
      { status: 'invalid', guidance: 'Supply a 10-digit NPI with a valid CMS check digit.' },
      {
        status: 'invalid',
        guidance:
          'Supply a UPIN with five or six ASCII letters or digits. All-zero values are absent.',
      },
      {
        status: 'invalid',
        guidance: 'Supply a previously returned 16-character hexadecimal exclusion ID.',
      },
      { status: 'listed', guidance: activeListedGuidance },
      {
        status: 'reinstated',
        guidance: `${ordinaryNoMatch} Reinstatement dates and supplement months are shown separately. Check identity and current eligibility with OIG. See https://oig.hhs.gov/exclusions/leie-database-supplement-downloads/.`,
      },
      {
        status: 'not_found',
        guidance: `Rescreen the name with oig_screen_name. A profile correction or an expired reinstatement supplement can make a held ID disappear. ${ordinaryNoMatch}`,
      },
    ]);

    const nameOutput = await screen([
      { kind: 'individual', first_name: 'Jo', last_name: 'Smith' },
      { kind: 'individual', first_name: 'Al', last_name: 'Smith' },
      { kind: 'individual', first_name: 'Mi', last_name: 'Smith' },
      { kind: 'individual', first_name: 'JB', last_name: 'Smith' },
      { kind: 'individual', first_name: 'J. Thomas', last_name: 'Smith' },
      { kind: 'entity', name: 'X' },
      { kind: 'entity', name: 'No Match Entity', npi: unusedNpi },
      { kind: 'individual', first_name: 'Robot', last_name: 'Synthwick', npi: listedNpi },
    ]);
    for (const entry of nameOutput.results) {
      expect(entry.status).toBe('screened');
      expect(entry.notice).not.toContain('This entry gives only');
      expect(entry.notice).not.toContain('Review npi_listings');
      expect('npi_listings' in entry).toBe(false);
    }

    config.redactPii = false;
    await closeServingMirror();
    await publish([{ LASTNAME: 'SMITH', FIRSTNAME: 'JOHN' }]);
    const prefixOutput = await screen([
      { kind: 'individual', first_name: 'J', last_name: 'S', match_mode: 'prefix' },
    ]);
    expect(prefixOutput.results[0]).toMatchObject({ status: 'screened', total: 1 });
    expect(prefixOutput.results[0]?.notice).not.toContain('This entry gives only');
  });

  it('explains sparse NPI and UPIN coverage on not_found and reinstated identifier lookups', async () => {
    const reinstatedNpi = '1000000020';
    const missingNpi = '1000000038';
    await publish(
      [{ BUSNAME: 'ACTIVE WITHOUT IDS' }],
      [
        { BUSNAME: 'REINSTATED BY NPI LLC', NPI: reinstatedNpi },
        { BUSNAME: 'REINSTATED BY UPIN LLC', UPIN: 'U55555' },
      ],
    );
    const output = screenIdentifierTool.output.parse(
      success(
        await runToolContract(screenIdentifierTool, {
          identifiers: [
            { type: 'npi', value: missingNpi },
            { type: 'upin', value: 'ZZZZZ' },
            { type: 'npi', value: reinstatedNpi },
            { type: 'upin', value: 'u55555' },
          ],
        }),
      ),
    );
    const npiMissing =
      'No active-list candidates matched the LEIE snapshot dated 2026-12-06. This result does not establish clearance. OIG publishes no NPI for most LEIE rows, so an excluded party can be missing from this lookup. Screen the name with oig_screen_name, and consult the OIG Online Searchable Database at https://exclusions.oig.hhs.gov/. The LEIE omits CMS exclusions outside this OIG feed. See https://oig.hhs.gov/faqs/exclusions-faq/.';
    const upinMissing = npiMissing.replace('no NPI for', 'no UPIN for');
    const reinstatedSuffix =
      'Reinstatement dates and supplement months are shown separately. Check identity and current eligibility with OIG. See https://oig.hhs.gov/exclusions/leie-database-supplement-downloads/.';
    expect(output.results.map(({ status, guidance }) => ({ status, guidance }))).toEqual([
      { status: 'not_found', guidance: npiMissing },
      { status: 'not_found', guidance: upinMissing },
      { status: 'reinstated', guidance: `${npiMissing} ${reinstatedSuffix}` },
      { status: 'reinstated', guidance: `${upinMissing} ${reinstatedSuffix}` },
    ]);
    for (const entry of output.results) {
      expect(entry.guidance).not.toContain('Screen nicknames and former names separately');
    }
    expect(screenIdentifierTool.description).toMatch(/NPI and UPIN/i);
    expect(screenIdentifierTool.description).toContain('oig_screen_name');
  });

  it('appends an initials-only notice in standard mode for individuals regardless of hit count', async () => {
    await publish([
      { LASTNAME: 'SMITH', FIRSTNAME: 'J' },
      { LASTNAME: 'BAKER', FIRSTNAME: 'JB' },
      { LASTNAME: 'S', FIRSTNAME: 'JOHN' },
      { LASTNAME: 'S', FIRSTNAME: 'J' },
      { LASTNAME: 'JONES', FIRSTNAME: 'JOHN' },
    ]);
    const firstOnly =
      'This entry gives only initials for the first name, so rows published with a full first name cannot match. Resubmit with the whole name, or look up the NPI with oig_screen_identifier.';
    const lastOnly =
      'This entry gives only an initial for the last name, so rows published with a full last name cannot match. Resubmit with the whole name, or look up the NPI with oig_screen_identifier.';
    const bothFields =
      'This entry gives only initials for the first and last names, so rows published with full names cannot match. Resubmit with the whole name, or look up the NPI with oig_screen_identifier.';

    const { results } = await screen([
      { kind: 'individual', first_name: 'J', last_name: 'Jones' },
      { kind: 'individual', first_name: 'J. R.', last_name: 'Jones' },
      { kind: 'individual', first_name: 'Dr. J', last_name: 'Jones' },
      { kind: 'individual', first_name: 'Dr. J. R.', last_name: 'Jones' },
      { kind: 'individual', first_name: 'A. B. C.', last_name: 'Jones' },
      { kind: 'individual', first_name: 'F', middle_name: 'Nicole', last_name: 'Jones' },
      { kind: 'individual', first_name: 'J', last_name: 'Smith' },
      { kind: 'individual', first_name: 'J. B.', last_name: 'Baker' },
      { kind: 'individual', first_name: 'John', last_name: 'Q' },
      { kind: 'individual', first_name: 'John', last_name: 'S' },
      { kind: 'individual', first_name: 'J', last_name: 'Q' },
      { kind: 'individual', first_name: 'J', last_name: 'S' },
      { kind: 'individual', first_name: 'J.', last_name: 'Jones' },
      { kind: 'individual', first_name: 'J Jr.', last_name: 'Jones' },
    ]);
    const expected: [number, string, number][] = [
      [0, firstOnly, 0],
      [1, firstOnly, 0],
      [2, firstOnly, 0],
      [3, firstOnly, 0],
      [4, firstOnly, 0],
      [5, firstOnly, 0],
      [6, firstOnly, 1],
      [7, firstOnly, 1],
      [8, lastOnly, 0],
      [9, lastOnly, 1],
      [10, bothFields, 0],
      [11, bothFields, 1],
      [12, firstOnly, 0],
      [13, firstOnly, 0],
    ];
    for (const [idx, suffix, minTotal] of expected) {
      const entry = results[idx];
      if (entry?.status !== 'screened') throw new Error(`Expected screened result at ${idx}.`);
      expect(entry.notice.endsWith(` ${suffix}`), `index ${idx}: ${entry.notice}`).toBe(true);
      if (minTotal === 0) expect(entry.total).toBe(0);
      else expect(entry.total).toBeGreaterThanOrEqual(minTotal);
    }
    // Verify J. B. -> JB strict joined-initial match still carries the initials-only notice.
    expect(results[7]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'JB BAKER', match: { mode: 'strict' } }],
    });
  });

  it('prevents all-initials inputs from matching full-FIRSTNAME rows via spaced middle names and refuses multi-title-only names', async () => {
    await publish([
      { LASTNAME: 'SEAMTEST', FIRSTNAME: 'ADRIANA', MIDNAME: 'B C' },
      { LASTNAME: 'SEAMTEST', FIRSTNAME: 'ADRIANA', MIDNAME: 'B CARL' },
      { LASTNAME: 'SEAMTEST', FIRSTNAME: 'WILLIAM', MIDNAME: 'J B' },
      { LASTNAME: 'SEAMTEST', FIRSTNAME: 'PEGGY', MIDNAME: 'A LEE' },
      { LASTNAME: 'INITSEAM', FIRSTNAME: 'A', MIDNAME: 'B C' },
      { LASTNAME: 'SEAMTEST', FIRSTNAME: 'ADRIANA', MIDNAME: 'MARY LOU' },
      { LASTNAME: 'SEAMTEST', FIRSTNAME: 'ADRIANA', MIDNAME: 'E MARY' },
      { LASTNAME: 'SEAMTEST', FIRSTNAME: 'DR' },
    ]);
    const { results } = await screen([
      // All-initials inputs must not match full-FIRSTNAME rows through spaced middle names.
      { kind: 'individual', first_name: 'A. B. C.', last_name: 'Seamtest' },
      { kind: 'individual', first_name: 'J. B.', last_name: 'Seamtest' },
      { kind: 'individual', first_name: 'A. L.', last_name: 'Seamtest' },
      // Controls: initial-FIRSTNAME row still preserves 0.3.2 behavior; multi-char middle tokens still match.
      { kind: 'individual', first_name: 'B. C.', last_name: 'Initseam' },
      { kind: 'individual', first_name: 'A. Mary Lou', last_name: 'Seamtest' },
      { kind: 'individual', first_name: 'A. E. Mary', last_name: 'Seamtest' },
      // Multi-title-only inputs refuse instead of collapsing to DR, while standalone Dr. still matches DR.
      { kind: 'individual', first_name: 'Mr. Dr.', last_name: 'Seamtest' },
      { kind: 'individual', first_name: 'Rev. Dr.', last_name: 'Seamtest' },
      { kind: 'individual', first_name: 'Sr. Dr.', last_name: 'Seamtest' },
      { kind: 'individual', first_name: 'Dr.', last_name: 'Seamtest' },
    ]);
    expect(results[0]).toMatchObject({ status: 'screened', total: 0, hits: [] });
    expect(results[1]).toMatchObject({ status: 'screened', total: 0, hits: [] });
    expect(results[2]).toMatchObject({ status: 'screened', total: 0, hits: [] });
    expect(results[3]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [
        {
          name: 'A B C INITSEAM',
          match: { mode: 'fuzzy', fields_matched: ['last_name', 'first_name_from_middle'] },
        },
      ],
    });
    expect(results[4]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [
        {
          name: 'ADRIANA MARY LOU SEAMTEST',
          match: { mode: 'fuzzy', fields_matched: ['last_name', 'given_name_split'] },
        },
      ],
    });
    expect(results[5]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [
        {
          name: 'ADRIANA E MARY SEAMTEST',
          match: { mode: 'fuzzy', fields_matched: ['last_name', 'given_name_split'] },
        },
      ],
    });
    expect(results[6]).toMatchObject({ status: 'refused', reason: 'pii_redacted' });
    expect(results[7]).toMatchObject({ status: 'refused', reason: 'pii_redacted' });
    expect(results[8]).toMatchObject({ status: 'refused', reason: 'pii_redacted' });
    expect(results[9]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'DR SEAMTEST', match: { mode: 'strict' } }],
    });
  });

  it('surfaces unmatched active, reinstated, and mixed NPI listings with row_id dedup and notice composition', async () => {
    const activeOnlyNpi = '1000000004';
    const reinOnlyNpi = '1000000012';
    const mixedNpi = '1000000020';
    const multiRowNpi = '1000000038';
    const extraNpi = '1000000046';
    const sharedRowIdNpi = '1000000053';
    await publish(
      [
        // row_id 1 in active: matched by name for sharedRowIdNpi, while row_id 1 in reinstatements has a DIFFERENT name with the same NPI.
        { LASTNAME: 'MATCHED', FIRSTNAME: 'ALICE', NPI: sharedRowIdNpi },
        { BUSNAME: 'ORBIT MARKETING', NPI: activeOnlyNpi, EXCLDATE: '20240201' },
        {
          BUSNAME: 'FUTURE WAIVER CLINIC',
          NPI: mixedNpi,
          EXCLDATE: '20990101',
          WAIVERDATE: '20261103',
          WVRSTATE: 'WA',
        },
        // Two distinct rows sharing one exclusion_id and one NPI.
        {
          LASTNAME: 'DUPGROUP',
          FIRSTNAME: 'MARIA',
          NPI: multiRowNpi,
          ADDRESS: '100 FIRST ST',
          EXCLDATE: '20240301',
        },
        {
          LASTNAME: 'DUPGROUP',
          FIRSTNAME: 'MARIA',
          NPI: multiRowNpi,
          ADDRESS: '200 SECOND ST',
          EXCLDATE: '20240301',
        },
        { LASTNAME: 'NAMEHIT', FIRSTNAME: 'CLAIRE', NPI: extraNpi, EXCLDATE: '20240401' },
        { BUSNAME: 'OTHER ENTITY UNDER SAME NPI', NPI: extraNpi, EXCLDATE: '20240501' },
      ],
      [
        // row_id 1 in reinstatements: different name from active row_id 1, same sharedRowIdNpi.
        { BUSNAME: 'OTHER REINSTATED ENTITY', NPI: sharedRowIdNpi, EXCLDATE: '20210101' },
        { BUSNAME: 'JS ATLANTIC DENTAL PC', NPI: reinOnlyNpi, EXCLDATE: '20220101' },
        { BUSNAME: 'MIXED REINSTATED CLINIC', NPI: mixedNpi, EXCLDATE: '20200101' },
      ],
    );

    const { results } = await screen([
      // 0: Active-only NPI match under DBA name
      { kind: 'entity', name: 'Option 1 Genetics', npi: activeOnlyNpi },
      // 1: Reinstated-only NPI match under unrelated name
      { kind: 'entity', name: 'Completely Unrelated Entity', npi: reinOnlyNpi },
      // 2: Mixed active (future_effective + waiver) + reinstated NPI match under unrelated individual name
      { kind: 'individual', first_name: 'Unrelated', last_name: 'Person', npi: mixedNpi },
      // 3: Multi-row exclusion_id group queried under unrelated name -> both rows kept in npi_listings
      { kind: 'entity', name: 'Unrelated DBA', npi: multiRowNpi },
      // 4: Multi-row exclusion_id group queried under matching name -> both matched, npi_listings omitted
      { kind: 'individual', first_name: 'Maria', last_name: 'Dupgroup', npi: multiRowNpi },
      // 5: Name match + extra active NPI listing -> verifyCandidate appears once
      { kind: 'individual', first_name: 'Claire', last_name: 'Namehit', npi: extraNpi },
      // 6: Active row_id 1 matched by name, reinstatement row_id 1 under another name with same NPI
      { kind: 'individual', first_name: 'Alice', last_name: 'Matched', npi: sharedRowIdNpi },
      // 7: Short first name + active NPI under another name
      { kind: 'individual', first_name: 'J', last_name: 'Unrelated', npi: activeOnlyNpi },
      // 8: Refused party with a listed NPI still refuses without npi_listings
      { kind: 'entity', name: '', npi: activeOnlyNpi },
    ]);

    const npiLead =
      'The supplied NPI is on file for LEIE rows under another name. Review npi_listings.';
    const verifyText =
      'Verify candidates with SSN for individuals or EIN for entities in the OIG Online Searchable Database at https://exclusions.oig.hhs.gov/. Keep SSN and EIN out of tool calls.';

    expect(results[0]).toMatchObject({
      status: 'screened',
      total: 0,
      hits: [],
      reinstated: [],
      npi_listings: {
        exclusions: [{ name: 'ORBIT MARKETING', npi: activeOnlyNpi }],
        reinstated: [],
      },
    });
    expect(
      results[0]?.notice.startsWith(
        `${npiLead} No active-list names matched the LEIE snapshot dated 2026-12-06.`,
      ),
    ).toBe(true);
    expect(results[0]?.notice).toContain(verifyText);
    expect(results[0]?.notice).not.toContain('No active-list candidates matched');

    expect(results[1]).toMatchObject({
      status: 'screened',
      total: 0,
      hits: [],
      reinstated: [],
      npi_listings: {
        exclusions: [],
        reinstated: [{ name: 'JS ATLANTIC DENTAL PC', npi: reinOnlyNpi }],
      },
    });
    expect(
      results[1]?.notice.startsWith(
        `${npiLead} No active-list names matched the LEIE snapshot dated 2026-12-06.`,
      ),
    ).toBe(true);
    expect(results[1]?.notice).not.toContain(verifyText);
    expect(results[1]?.notice).toContain(
      'Reinstatement dates and supplement months are shown separately.',
    );

    expect(results[2]).toMatchObject({
      status: 'screened',
      total: 0,
      hits: [],
      reinstated: [],
      npi_listings: {
        exclusions: [
          {
            name: 'FUTURE WAIVER CLINIC',
            future_effective: true,
            waiver: { date: '2026-11-03', state: 'WA' },
          },
        ],
        reinstated: [{ name: 'MIXED REINSTATED CLINIC' }],
      },
    });
    expect(results[2]?.notice.startsWith(`${npiLead} No active-list names matched`)).toBe(true);
    expect(results[2]?.notice).toContain(verifyText);
    expect(results[2]?.notice).toContain(
      'Some candidates have an exclusion date later than today.',
    );
    expect(results[2]?.notice).toContain('The waiver fields reflect the published record.');
    expect(results[2]?.notice).toContain(
      'Reinstatement dates and supplement months are shown separately.',
    );

    expect(results[3]).toMatchObject({
      status: 'screened',
      total: 0,
      npi_listings: {
        exclusions: [
          { name: 'MARIA DUPGROUP', npi: multiRowNpi },
          { name: 'MARIA DUPGROUP', npi: multiRowNpi },
        ],
        reinstated: [],
      },
    });

    expect(results[4]).toMatchObject({ status: 'screened', total: 2 });
    expect('npi_listings' in (results[4] ?? {})).toBe(false);
    expect(results[4]?.notice).not.toContain(npiLead);

    expect(results[5]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'CLAIRE NAMEHIT' }],
      npi_listings: {
        exclusions: [{ name: 'OTHER ENTITY UNDER SAME NPI', npi: extraNpi }],
        reinstated: [],
      },
    });
    expect(
      results[5]?.notice.startsWith(
        `${npiLead} Active-list candidates matched the LEIE snapshot dated 2026-12-06.`,
      ),
    ).toBe(true);
    expect(results[5]?.notice.split(verifyText)).toHaveLength(2);

    expect(results[6]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'ALICE MATCHED' }],
      reinstated: [],
      npi_listings: {
        exclusions: [],
        reinstated: [{ name: 'OTHER REINSTATED ENTITY', npi: sharedRowIdNpi }],
      },
    });
    expect(results[6]?.notice).toContain(
      'Reinstatement dates and supplement months are shown separately.',
    );

    expect(results[7]).toMatchObject({
      status: 'screened',
      total: 0,
      npi_listings: {
        exclusions: [{ name: 'ORBIT MARKETING', npi: activeOnlyNpi }],
        reinstated: [],
      },
    });
    expect(results[7]?.notice.startsWith(`${npiLead} No active-list names matched`)).toBe(true);
    expect(
      results[7]?.notice.endsWith(
        'This entry gives only initials for the first name, so rows published with a full first name cannot match. Resubmit with the whole name, or look up the NPI with oig_screen_identifier.',
      ),
    ).toBe(true);
    expect(results[8]).toMatchObject({ status: 'refused', reason: 'missing_name' });
    expect('npi_listings' in (results[8] ?? {})).toBe(false);
  });

  it('deduplicates npi_listings across all pages and preserves them on later, past-end, and prefix pages', async () => {
    const page2OnlyNpi = '1000000004';
    const page2PlusOtherNpi = '1000000012';
    const fuzzyRows = Array.from({ length: 12 }, (_, idx) => ({
      LASTNAME: 'SYNTHFUZZ',
      FIRSTNAME: 'ROBOT',
      EXCLDATE: `202501${String(12 - idx).padStart(2, '0')}`,
      ADDRESS: `Row ${idx}`,
      ...(idx === 10 && { NPI: page2OnlyNpi }),
      ...(idx === 11 && { NPI: page2PlusOtherNpi }),
    }));
    await publish([
      ...fuzzyRows,
      {
        BUSNAME: 'UNRELATED NPI ENTITY',
        NPI: page2PlusOtherNpi,
        EXCLDATE: '20990101',
        WAIVERDATE: '20261103',
        WVRSTATE: 'WA',
      },
    ]);

    const queryBase = { kind: 'individual' as const, last_name: 'Synthfuz', first_name: 'Robot' };
    const { results } = await screen([
      // Page 1, 2, past-end for page2OnlyNpi -> matched on page 2, never leaked into npi_listings
      { ...queryBase, npi: page2OnlyNpi, offset: 0 },
      { ...queryBase, npi: page2OnlyNpi, offset: 10 },
      { ...queryBase, npi: page2OnlyNpi, offset: 20 },
      // Page 1, 2, past-end for page2PlusOtherNpi -> only unrelated row appears on every page
      { ...queryBase, npi: page2PlusOtherNpi, offset: 0 },
      { ...queryBase, npi: page2PlusOtherNpi, offset: 10 },
      { ...queryBase, npi: page2PlusOtherNpi, offset: 20 },
    ]);

    for (const idx of [0, 1, 2]) {
      expect(results[idx]).toMatchObject({ status: 'screened', total: 12 });
      expect('npi_listings' in (results[idx] ?? {})).toBe(false);
    }
    const verifyText =
      'Verify candidates with SSN for individuals or EIN for entities in the OIG Online Searchable Database at https://exclusions.oig.hhs.gov/. Keep SSN and EIN out of tool calls.';
    for (const idx of [3, 4, 5]) {
      expect(results[idx]).toMatchObject({
        status: 'screened',
        total: 12,
        npi_listings: {
          exclusions: [{ name: 'UNRELATED NPI ENTITY', npi: page2PlusOtherNpi }],
          reinstated: [],
        },
      });
      expect(results[idx]?.notice).toContain(
        idx === 4
          ? 'The supplied NPI is on file for LEIE rows under another name. Review npi_listings. Active-list candidates matched'
          : 'The supplied NPI is on file for LEIE rows under another name. Review npi_listings. The supplied NPI matches a name candidate at offset 10. Active-list candidates matched',
      );
      expect(results[idx]?.notice.split(verifyText)).toHaveLength(2);
      expect(results[idx]?.notice).toContain(
        'Some candidates have an exclusion date later than today.',
      );
      expect(results[idx]?.notice).toContain('The waiver fields reflect the published record.');
    }
    expect(results[3]?.notice).toContain('Resubmit this party with offset 10 to continue.');
    expect(results[5]?.notice).toContain('There are no further candidates at this offset.');

    // Prefix mode in full-detail also populates npi_listings for unmatched rows
    config.redactPii = false;
    await closeServingMirror();
    await publish([
      ...fuzzyRows,
      { BUSNAME: 'UNRELATED NPI ENTITY', NPI: page2PlusOtherNpi, EXCLDATE: '20240101' },
    ]);
    const prefixResult = await screen([
      { kind: 'individual', last_name: 'Synth', match_mode: 'prefix', npi: page2PlusOtherNpi },
    ]);
    expect(prefixResult.results[0]).toMatchObject({
      status: 'screened',
      total: 12,
      prefix_capped: true,
      npi_listings: {
        exclusions: [{ name: 'UNRELATED NPI ENTITY', npi: page2PlusOtherNpi }],
        reinstated: [],
      },
    });
  });

  it.each([true, false])(
    'enforces PII redaction on npi_listings (redacted=%s)',
    async (redactPii) => {
      config.redactPii = redactPii;
      const targetNpi = '1000000004';
      await publish(
        [
          {
            ...person,
            NPI: targetNpi,
            LASTNAME: 'HIDDENACTIVE',
            FIRSTNAME: 'JANE',
          },
          {
            BUSNAME: 'VISIBLE ENTITY CITY LLC',
            NPI: targetNpi,
            CITY: 'PORTLAND',
            STATE: 'OR',
            ADDRESS: '500 ENTITY AVE',
            ZIP: '97201',
          },
        ],
        [
          {
            ...person,
            NPI: targetNpi,
            LASTNAME: 'HIDDENREIN',
            FIRSTNAME: 'JANE',
          },
        ],
      );
      if (redactPii) {
        await closeServingMirror();
        const db = await openSqlite(join(config.mirrorDir, 'redacted.sqlite'));
        try {
          db.statement(
            'UPDATE active SET dob = ?, address = ?, city = ?, zip = ? WHERE last_name = ?',
          ).run('1980-03-12', address, 'SYNTH CITY', '07001', 'HIDDENACTIVE');
          db.statement(
            'UPDATE reinstatements SET dob = ?, address = ?, city = ?, zip = ? WHERE last_name = ?',
          ).run('1980-03-12', address, 'SYNTH CITY', '07001', 'HIDDENREIN');
        } finally {
          db.close();
        }
      }

      const { results } = await screen([
        { kind: 'entity', name: 'Completely Different Name', npi: targetNpi },
      ]);
      const entry = results[0];
      expect(entry).toMatchObject({
        status: 'screened',
        total: 0,
        npi_listings: {
          exclusions: [
            {
              name: 'VISIBLE ENTITY CITY LLC',
              npi: targetNpi,
              city: 'PORTLAND',
              ...(!redactPii && { address: '500 ENTITY AVE', zip: '97201' }),
            },
            {
              name: 'JANE TEST HIDDENACTIVE',
              npi: targetNpi,
              ...(!redactPii && { dob: '1980-03-12', address, city: 'SYNTH CITY', zip: '07001' }),
            },
          ],
          reinstated: [
            {
              name: 'JANE TEST HIDDENREIN',
              npi: targetNpi,
              ...(!redactPii && { dob: '1980-03-12', address, city: 'SYNTH CITY', zip: '07001' }),
            },
          ],
        },
      });
      if (redactPii) {
        const serialized = JSON.stringify(entry);
        for (const secret of [
          '1980-03-12',
          address,
          'SYNTH CITY',
          '07001',
          '500 ENTITY AVE',
          '97201',
        ]) {
          expect(serialized).not.toContain(secret);
        }
      }
    },
  );

  it('folds non-NFKD Latin letters and apostrophe variants across active and reinstatement screening (#45)', async () => {
    const active = [
      { LASTNAME: 'DO', FIRSTNAME: 'QUXLEY' },
      { LASTNAME: 'STRAUSS', FIRSTNAME: 'HANS' },
      { LASTNAME: 'SORENSEN', FIRSTNAME: 'SOVEN' },
      { LASTNAME: 'LUKASZ', FIRSTNAME: 'MAREK' },
      { LASTNAME: 'DIYARBAKIR', FIRSTNAME: 'DENIZ' },
      { LASTNAME: 'AEGIR', FIRSTNAME: 'SOL' },
      { LASTNAME: 'COEUR', FIRSTNAME: 'REMI' },
      { LASTNAME: 'THOR', FIRSTNAME: 'ARNE' },
      { LASTNAME: "O'BRIEN", FIRSTNAME: 'NORA' },
      { BUSNAME: "O'BRIEN CARE INC" },
    ];
    await publish(active, active);
    const { results } = await screen([
      { kind: 'individual', first_name: 'Quxley', last_name: 'Đỗ' },
      { kind: 'individual', first_name: 'Hans', last_name: 'Strauß' },
      { kind: 'individual', first_name: 'Hans', last_name: 'STRAUẞ' },
      { kind: 'individual', first_name: 'Soven', last_name: 'Sørensen' },
      { kind: 'individual', first_name: 'Marek', last_name: 'Łukasz' },
      { kind: 'individual', first_name: 'Deniz', last_name: 'Diyarbakır' },
      { kind: 'individual', first_name: 'Sol', last_name: 'Ǽgir' },
      { kind: 'individual', first_name: 'Remi', last_name: 'Cœur' },
      { kind: 'individual', first_name: 'Arne', last_name: 'Þór' },
      { kind: 'individual', first_name: 'Nora', last_name: 'O`Brien' },
      { kind: 'individual', first_name: 'Nora', last_name: 'O´Brien' },
      { kind: 'individual', first_name: 'Nora', last_name: 'OʻBrien' },
      { kind: 'individual', first_name: 'Nora', last_name: 'OʽBrien' },
      { kind: 'individual', first_name: 'Nora', last_name: 'O′Brien' },
      { kind: 'individual', first_name: 'Nora', last_name: 'O＇Brien' },
      { kind: 'individual', first_name: 'Nora', last_name: 'O｀Brien' },
      { kind: 'entity', name: 'O`Brien Care Inc' },
    ]);
    expect(results[0]).toMatchObject({
      status: 'screened',
      query: { last_name: 'DO', first_name: 'QUXLEY' },
      total: 1,
      hits: [{ name: 'QUXLEY DO', match: { mode: 'strict' } }],
      reinstated: [{ name: 'QUXLEY DO' }],
    });
    if (results[0]?.status === 'screened') {
      expect(results[0].notice).not.toContain('only an initial for the last name');
    }
    for (const entry of results.slice(1)) {
      expect(entry).toMatchObject({
        status: 'screened',
        total: 1,
        hits: [{ match: { mode: 'strict' } }],
        reinstated: [expect.objectContaining({ supplement_month: '2026-11' })],
      });
    }
  });

  it('keeps token containment ahead of higher similarity for a single business name', async () => {
    await publish([{ BUSNAME: 'HOME CARES' }, { BUSNAME: 'COMMUNITY HOME CARE' }]);
    const { results } = await screen([{ kind: 'entity', name: 'Home Care' }]);
    expect(results[0]).toMatchObject({
      total: 2,
      hits: [
        { name: 'COMMUNITY HOME CARE', match: { fields_matched: ['name_tokens'] } },
        { name: 'HOME CARES', match: { fields_matched: ['name'] } },
      ],
    });
  });

  it('interleaves fuzzy business names and keeps the best evidence across pages (#50)', async () => {
    const legal = 'HARMONY HOME HEALTH CARE LLC';
    const generic = Array.from({ length: 14 }, (_, i) => ({
      BUSNAME: `HOME CARE ${String.fromCharCode(65 + i)}`,
    }));
    await publish([{ BUSNAME: legal, NPI: npi }, ...generic, { BUSNAME: 'MASON MEDICAL SUPPLY' }]);
    const combined = {
      kind: 'entity',
      name: 'Harmoni Home Health Care LLC dba Home Care',
      npi,
    } as const;
    const { results } = await screen([
      combined,
      { ...combined, offset: 10 },
      { ...combined, offset: 20 },
      { ...combined, name: 'Home Care dba Harmoni Home Health Care LLC' },
      { kind: 'entity', name: 'Mason Medical Supplies LLC dba Home Care' },
    ]);
    const [first, second, past, reversed, mason] = results;
    if (
      first?.status !== 'screened' ||
      second?.status !== 'screened' ||
      reversed?.status !== 'screened' ||
      mason?.status !== 'screened'
    ) {
      throw new Error('Expected screened business entries.');
    }
    for (const page of [first, reversed]) {
      expect(page.hits.slice(0, 2).find((hit) => hit.name === legal)?.match).toMatchObject({
        mode: 'fuzzy',
        fields_matched: ['name'],
        corroboration: { npi: 'match' },
      });
      expect(page.notice).toContain('HARMONI HOME HEALTH CARE');
      expect(page.notice).not.toContain('matches a name candidate at offset');
      expect(page).not.toHaveProperty('npi_listings');
    }
    expect(first).toMatchObject({ total: 15, next_offset: 10, fuzzy_capped: true });
    expect(first.hits).toHaveLength(10);
    expect(second).toMatchObject({ total: 15, next_offset: null, fuzzy_capped: false });
    expect(second.notice).toContain('matches a name candidate at offset 0');
    expect(second).not.toHaveProperty('npi_listings');
    expect([...first.hits, ...second.hits].map((hit) => hit.name).sort()).toEqual(
      [legal, ...generic.map((row) => row.BUSNAME)].sort(),
    );
    expect(past).toMatchObject({
      total: 15,
      hits: [],
      next_offset: null,
      notice: expect.stringContaining('no further candidates'),
    });
    expect(mason.hits[0]?.name).toBe('MASON MEDICAL SUPPLY');
  });

  it('splits punctuated queries and published aliases in both datasets (#51)', async () => {
    const rows = [
      { BUSNAME: 'ABRH CARE INC', NPI: npi },
      { BUSNAME: 'FORDHAM, INC.[DBA]DUNCAN DRUGS' },
      { BUSNAME: 'S.H.E. D / B / A OPELIKA CARE' },
    ];
    await publish(rows, rows);
    const { results } = await screen([
      { kind: 'entity', name: 'Sunrise Holdings LLC DBA. ABRH Care Inc', npi },
      { kind: 'entity', name: 'Sunrise Holdings Inc.dba ABRH Care Inc' },
      { kind: 'entity', name: 'Sunrise Holdings LLC—F / K / A “ABRH Care Inc”' },
      { kind: 'entity', name: 'First Group [aka] Other Name “t / a” ABRH Care Inc' },
      { kind: 'entity', name: 'Duncan Drugs Pharmacy' },
      { kind: 'entity', name: 'Fordham Insurance' },
      { kind: 'entity', name: 'SHE' },
      { kind: 'entity', name: 'Sunrise Holdings LLC 7dba ABRH Care Inc' },
    ]);
    expect(results[0]).toMatchObject({ query: { name: 'SUNRISE HOLDINGS LLC DBA ABRH' } });
    expect(results[0]).not.toHaveProperty('npi_listings');
    for (const entry of results.slice(0, 4)) {
      expect(entry).toMatchObject({
        total: 1,
        hits: [{ name: 'ABRH CARE INC', match: { mode: 'strict' } }],
        reinstated: [{ name: 'ABRH CARE INC' }],
        notice: expect.stringContaining('split business name: ABRH CARE.'),
      });
    }
    expect(results[4]).toMatchObject({
      hits: [
        { name: rows[1]?.BUSNAME, match: { mode: 'strict', fields_matched: ['name_truncated'] } },
      ],
      reinstated: [{ name: rows[1]?.BUSNAME }],
    });
    expect(results[5]).toMatchObject({ hits: [{ match: { mode: 'fuzzy' } }], reinstated: [] });
    expect(results[6]).toMatchObject({
      hits: [{ name: rows[2]?.BUSNAME, match: { mode: 'strict' } }],
      reinstated: [{ name: rows[2]?.BUSNAME }],
    });
    expect(results[7]).toMatchObject({ total: 0, hits: [], reinstated: [] });
  });

  it('screens business alias markers on queries and published rows without false splits or premature truncation (#44)', async () => {
    const entityNpi = '1234567893';
    const secondNpi = '1245319599';
    const rows = [
      { BUSNAME: 'ABRH CARE INC', NPI: entityNpi },
      { BUSNAME: 'SUNRISE HOME HEALTH LLC' },
      { BUSNAME: 'DBA RED CROSS HOME CARE, INC' },
      { BUSNAME: 'FORDHAM, INC, DBA DUNCAN DRUGS' },
      { BUSNAME: 'S.H.E. DBA OPELIKA HEALTH CARE' },
      { BUSNAME: 'ADBA CARE INC' },
      { BUSNAME: 'AKANE HEALTH LLC' },
      { BUSNAME: 'WOUND HEALING ASSOCIATES OF TA' },
      { BUSNAME: 'UNMARKED PARENTHESES (CLINIC)' },
      { BUSNAME: 'STRAUSS HEALTH LLC', NPI: secondNpi },
      { BUSNAME: "O'BRIEN CARE INC" },
      { BUSNAME: 'NORTHBAY SYNTHETIC CARE INC' },
    ];
    await publish(rows, [
      { BUSNAME: 'ABRH CARE INC', NPI: entityNpi },
      { BUSNAME: 'FORDHAM, INC, DBA DUNCAN DRUGS' },
      { BUSNAME: 'DBA RED CROSS HOME CARE, INC' },
      { BUSNAME: 'NORTHBAY SYNTHETIC CARE INC' },
    ]);

    const { results } = await screen([
      { kind: 'entity', name: 'ABRH Care Inc dba Sunrise Home Health', npi: entityNpi },
      { kind: 'entity', name: 'Sunrise Holdings LLC dba ABRH Care Inc' },
      { kind: 'entity', name: 'Foo, Inc., d/b/a: ABRH Care Inc' },
      { kind: 'entity', name: 'Foo (d. b. a. ABRH Care Inc)' },
      { kind: 'entity', name: 'Foo d b a ABRH Care Inc' },
      { kind: 'entity', name: 'Foo a.k.a. ABRH Care Inc' },
      { kind: 'entity', name: 'Foo f/k/a ABRH Care Inc' },
      { kind: 'entity', name: 'Foo n/k/a ABRH Care Inc' },
      { kind: 'entity', name: 'Foo t/a ABRH Care Inc' },
      { kind: 'entity', name: 'Foo doing business as ABRH Care Inc' },
      { kind: 'entity', name: 'Foo also known as ABRH Care Inc' },
      { kind: 'entity', name: 'Foo formerly known as ABRH Care Inc' },
      { kind: 'entity', name: 'Foo now known as ABRH Care Inc' },
      { kind: 'entity', name: 'Foo trading as ABRH Care Inc' },
      { kind: 'entity', name: 'Alpha Corp dba Beta LLC fka ABRH Care Inc' },
      { kind: 'entity', name: 'Inc dba ABRH Care Inc' },
      { kind: 'entity', name: 'dba ABRH Care Inc' },
      { kind: 'entity', name: 'ABRH Care Inc dba' },
      { kind: 'entity', name: 'dba' },
      { kind: 'entity', name: 'Red Cross Home Care, Inc.' },
      { kind: 'entity', name: 'SHE' },
      { kind: 'entity', name: 'Fordham, Inc., dba Duncan Drugs' },
      { kind: 'entity', name: 'Duncan Drugs Pharmacy' },
      { kind: 'entity', name: 'Opelika Health Care Center' },
      { kind: 'entity', name: 'Fordham Insurance' },
    ]);

    expect(results[0]).toMatchObject({
      status: 'screened',
      query: { name: 'ABRH CARE INC DBA SUNRISE HOME' },
      total: 2,
      hits: [
        { name: 'ABRH CARE INC', match: { mode: 'strict', corroboration: { npi: 'match' } } },
        { name: 'SUNRISE HOME HEALTH LLC', match: { mode: 'strict' } },
      ],
      reinstated: [{ name: 'ABRH CARE INC' }],
    });
    expect(results[0]).not.toHaveProperty('npi_listings');
    if (results[0]?.status === 'screened') {
      expect(results[0].notice).toContain('ABRH CARE, SUNRISE HOME HEALTH');
    }

    expect(results[1]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'ABRH CARE INC', match: { mode: 'strict' } }],
      reinstated: [{ name: 'ABRH CARE INC' }],
    });
    if (results[1]?.status === 'screened') {
      expect(results[1].notice).toContain('ABRH CARE');
      expect(results[1].notice).not.toContain('SUNRISE HOLDINGS');
    }

    for (const entry of results.slice(2, 18)) {
      expect(entry).toMatchObject({
        status: 'screened',
        total: 1,
        hits: [{ name: 'ABRH CARE INC', match: { mode: 'strict' } }],
      });
    }
    expect(results[18]).toMatchObject({ status: 'screened', query: { name: 'DBA' } });
    if (results[18]?.status === 'screened') {
      expect(results[18].notice).not.toMatch(/split business name/i);
    }
    expect(results[19]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'DBA RED CROSS HOME CARE, INC', match: { mode: 'strict' } }],
      reinstated: [{ name: 'DBA RED CROSS HOME CARE, INC' }],
    });
    expect(results[20]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'S.H.E. DBA OPELIKA HEALTH CARE', match: { mode: 'strict' } }],
    });
    expect(results[21]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'FORDHAM, INC, DBA DUNCAN DRUGS', match: { mode: 'strict' } }],
      reinstated: [{ name: 'FORDHAM, INC, DBA DUNCAN DRUGS' }],
    });
    if (results[21]?.status === 'screened') {
      expect(results[21].notice).not.toMatch(/split business name/i);
    }
    expect(results[22]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [
        {
          name: 'FORDHAM, INC, DBA DUNCAN DRUGS',
          match: { mode: 'strict', fields_matched: ['name_truncated'] },
        },
      ],
    });
    expect(results[23]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [
        {
          name: 'S.H.E. DBA OPELIKA HEALTH CARE',
          match: { mode: 'strict', fields_matched: ['name_truncated'] },
        },
      ],
    });
    expect(results[24]).toMatchObject({
      status: 'screened',
      hits: [
        {
          name: 'FORDHAM, INC, DBA DUNCAN DRUGS',
          match: { mode: 'fuzzy', fields_matched: ['name'] },
        },
      ],
    });

    const second = await screen([
      { kind: 'entity', name: 'Adba Care' },
      { kind: 'entity', name: 'Akane Health' },
      { kind: 'entity', name: 'Wound Healing Associates of TA' },
      { kind: 'entity', name: 'Clinic' },
      { kind: 'entity', name: 'Fordham Insurance Partners' },
      { kind: 'entity', name: 'O`Brien Care dba Strauß Health', npi: secondNpi },
      {
        kind: 'entity',
        name: 'Northbay Synthetic Care Limited Liability Company dba Other Clinic',
      },
      {
        kind: 'entity',
        name: 'Northbay Synthetic Care Limited Liability Company dba Northbay Synthetic Care Limited Partnership',
      },
    ]);
    expect(second.results[0]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'ADBA CARE INC', match: { mode: 'strict' } }],
    });
    expect(second.results[1]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'AKANE HEALTH LLC', match: { mode: 'strict' } }],
    });
    expect(second.results[2]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'WOUND HEALING ASSOCIATES OF TA', match: { mode: 'strict' } }],
    });
    expect(second.results[3]).toMatchObject({
      status: 'screened',
      hits: [
        {
          name: 'UNMARKED PARENTHESES (CLINIC)',
          match: { mode: 'fuzzy', fields_matched: ['name_tokens'] },
        },
      ],
    });
    expect(second.results[4]).toMatchObject({ status: 'screened', total: 0, hits: [] });
    expect(second.results[5]).toMatchObject({
      status: 'screened',
      total: 2,
      hits: [
        { name: 'STRAUSS HEALTH LLC', match: { mode: 'strict', corroboration: { npi: 'match' } } },
        { name: "O'BRIEN CARE INC", match: { mode: 'strict' } },
      ],
      notice: expect.stringContaining('OBRIEN CARE, STRAUSS HEALTH'),
    });
    expect(second.results[5]).not.toHaveProperty('npi_listings');
    expect(second.results[6]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'NORTHBAY SYNTHETIC CARE INC', match: { mode: 'strict' } }],
      reinstated: [{ name: 'NORTHBAY SYNTHETIC CARE INC' }],
      notice: expect.stringContaining(
        'Matched under split business name: NORTHBAY SYNTHETIC CARE LIMITE.',
      ),
    });
    expect(second.results[7]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'NORTHBAY SYNTHETIC CARE INC', match: { mode: 'strict' } }],
      reinstated: [{ name: 'NORTHBAY SYNTHETIC CARE INC' }],
      notice: expect.stringContaining(
        'Matched under split business name: NORTHBAY SYNTHETIC CARE LIMITE.',
      ),
    });
    if (second.results[7]?.status === 'screened') {
      expect(second.results[7].notice).not.toContain(
        'NORTHBAY SYNTHETIC CARE LIMITE, NORTHBAY SYNTHETIC CARE LIMITE',
      );
    }
  });

  it('skips compound surname particles and single-letter tokens while preserving exact, joined, non-particle, and LE matches (#46)', async () => {
    const rows = [
      { LASTNAME: 'VAN ZZYZX', FIRSTNAME: 'ROBERT' },
      { LASTNAME: 'VAN QUXWHITFELD', FIRSTNAME: 'ROBERT' },
      { LASTNAME: 'DE LA ZZYZX', FIRSTNAME: 'MARIA' },
      { LASTNAME: 'ST ZZYZX', FIRSTNAME: 'CLAIRE' },
      { LASTNAME: 'EL ZZYZX', FIRSTNAME: 'OMAR' },
      { LASTNAME: 'AL HADDAD', FIRSTNAME: 'NADA' },
      { LASTNAME: 'VAN DYKE', FIRSTNAME: 'CARL' },
      { LASTNAME: 'VAN DYKE', FIRSTNAME: 'PAUL' },
      { LASTNAME: 'VAN', FIRSTNAME: 'PAUL' },
      { LASTNAME: 'DEL ROSARIO', FIRSTNAME: 'LUIS' },
      { LASTNAME: 'DE LA CRUZ', FIRSTNAME: 'ANA' },
      { LASTNAME: 'VANDER HORST', FIRSTNAME: 'ERIK' },
      { LASTNAME: 'VANDEN ZZYZX', FIRSTNAME: 'ERIK' },
      { LASTNAME: 'O QUXWHITFELD', FIRSTNAME: 'SEAN' },
      { LASTNAME: "O'BRIEN", FIRSTNAME: 'SEAN' },
      { LASTNAME: 'O CONNOR', FIRSTNAME: 'SEAN' },
      { LASTNAME: 'LE GATE', FIRSTNAME: 'LINH' },
      { LASTNAME: 'LE TRAN', FIRSTNAME: 'LINH' },
    ];
    await publish(rows);
    const { results } = await screen([
      { kind: 'individual', first_name: 'Robert', last_name: 'Van Brimble' },
      { kind: 'individual', first_name: 'Maria', last_name: 'De La Brimble' },
      { kind: 'individual', first_name: 'Claire', last_name: 'St Brimble' },
      { kind: 'individual', first_name: 'Omar', last_name: 'El Brimble' },
      { kind: 'individual', first_name: 'Nada', last_name: 'Ali' },
      { kind: 'individual', first_name: 'Carl', last_name: 'Vann' },
      { kind: 'individual', first_name: 'Luis', last_name: 'Dell' },
      { kind: 'individual', first_name: 'Erik', last_name: 'Vander Brimble' },
      { kind: 'individual', first_name: 'Erik', last_name: 'Vanden Brimble' },
      { kind: 'individual', first_name: 'Sean', last_name: 'O Brimble' },
      { kind: 'individual', first_name: 'Sean', last_name: 'O`Brien' },
      { kind: 'individual', first_name: 'Paul', last_name: 'Van' },
      { kind: 'individual', first_name: 'Paul', last_name: 'Vandyke' },
      { kind: 'individual', first_name: 'Ana', last_name: 'Delacruz' },
      { kind: 'individual', first_name: 'Ana', last_name: 'Cruz' },
      { kind: 'individual', first_name: 'Paul', last_name: 'Dyke' },
      { kind: 'individual', first_name: 'Erik', last_name: 'Vanderhorst' },
      { kind: 'individual', first_name: 'Linh', last_name: 'Le' },
      { kind: 'individual', first_name: 'Linh', last_name: 'Le-Nguyen' },
    ]);

    for (const idx of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      expect(results[idx], `expected total 0 at index ${idx}`).toMatchObject({
        status: 'screened',
        total: 0,
        hits: [],
      });
    }
    expect(results[10]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: "SEAN O'BRIEN", match: { mode: 'strict' } }],
    });
    expect(results[11]).toMatchObject({
      status: 'screened',
      total: 2,
      hits: [
        { name: 'PAUL VAN', match: { mode: 'strict' } },
        {
          name: 'PAUL VAN DYKE',
          match: { mode: 'fuzzy', fields_matched: ['surname_part', 'first_name'] },
        },
      ],
    });
    expect(results[12]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'PAUL VAN DYKE', match: { mode: 'fuzzy' } }],
    });
    expect(results[13]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'ANA DE LA CRUZ', match: { mode: 'fuzzy' } }],
    });
    expect(results[14]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [
        {
          name: 'ANA DE LA CRUZ',
          match: { mode: 'fuzzy', fields_matched: ['surname_part', 'first_name'] },
        },
      ],
    });
    expect(results[15]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [
        {
          name: 'PAUL VAN DYKE',
          match: { mode: 'fuzzy', fields_matched: ['surname_part', 'first_name'] },
        },
      ],
    });
    expect(results[16]).toMatchObject({
      status: 'screened',
      total: 1,
      hits: [{ name: 'ERIK VANDER HORST', match: { mode: 'fuzzy' } }],
    });
    expect(results[17]).toMatchObject({
      status: 'screened',
      total: 2,
    });
    expect(results[18]).toMatchObject({
      status: 'screened',
      total: 2,
    });
  });

  it('reports off-page NPI candidate offsets across standard, entity, split-side, and prefix pages (#43)', async () => {
    const sharedNpi = '1234567893';
    const otherNpi = '1245319599';
    const entityNpi = '1000000004';
    const fuzzySmiths = Array.from({ length: 12 }, (_, idx) => ({
      LASTNAME: 'SMITH',
      FIRSTNAME: 'PATRICIA',
      MIDNAME: 'ANN',
      EXCLDATE: `202401${String(25 - idx).padStart(2, '0')}`,
      ADDRESS: `Smith row ${idx}`,
      ...(idx === 10 && { NPI: sharedNpi }),
    }));
    const strictSmith = {
      LASTNAME: 'SMITH',
      FIRSTNAME: 'ANN',
      EXCLDATE: '20260101',
      NPI: otherNpi,
    };
    const otherNameSameNpi = {
      LASTNAME: 'QUXLEY',
      FIRSTNAME: 'ZED',
      EXCLDATE: '20250101',
      NPI: sharedNpi,
    };
    const fuzzyEntities = Array.from({ length: 12 }, (_, idx) => ({
      BUSNAME: `ALPHA CARE CENTER ${String.fromCharCode(65 + idx)}`,
      EXCLDATE: `202402${String(25 - idx).padStart(2, '0')}`,
      ...(idx === 11 && { NPI: entityNpi }),
    }));
    await publish([strictSmith, ...fuzzySmiths, otherNameSameNpi, ...fuzzyEntities]);

    const { results } = await screen([
      { kind: 'individual', first_name: 'Ann', last_name: 'Smith', npi: sharedNpi, offset: 0 },
      { kind: 'individual', first_name: 'Ann', last_name: 'Smith', npi: sharedNpi, offset: 10 },
      { kind: 'individual', first_name: 'Ann', last_name: 'Smith', npi: sharedNpi, offset: 20 },
      { kind: 'individual', first_name: 'Ann', last_name: 'Smith', npi: otherNpi, offset: 10 },
      {
        kind: 'entity',
        name: 'Other Org dba Alpha Care Center',
        npi: entityNpi,
        offset: 0,
      },
      {
        kind: 'entity',
        name: 'Other Org dba Alpha Care Center',
        npi: entityNpi,
        offset: 10,
      },
    ]);

    expect(results[0]).toMatchObject({
      status: 'screened',
      total: 13,
      npi_listings: { exclusions: [{ name: 'ZED QUXLEY' }] },
      notice: expect.stringContaining(
        'The supplied NPI is on file for LEIE rows under another name. Review npi_listings. The supplied NPI matches a name candidate at offset 10. Active-list candidates matched',
      ),
    });
    expect(results[1]).toMatchObject({
      status: 'screened',
      total: 13,
      hits: [
        expect.objectContaining({
          match: expect.objectContaining({
            corroboration: expect.objectContaining({ npi: 'match' }),
          }),
        }),
        expect.anything(),
      ],
    });
    if (results[1]?.status === 'screened') {
      expect(results[1].notice).not.toContain('matches a name candidate at offset');
    }
    expect(results[2]).toMatchObject({
      status: 'screened',
      total: 13,
      hits: [],
      notice: expect.stringContaining('The supplied NPI matches a name candidate at offset 10.'),
    });
    expect(results[3]).toMatchObject({
      status: 'screened',
      notice: expect.stringContaining('The supplied NPI matches a name candidate at offset 0.'),
    });
    expect(results[4]).toMatchObject({
      status: 'screened',
      total: 12,
      notice: expect.stringContaining('The supplied NPI matches a name candidate at offset 10.'),
    });
    expect(results[4]).not.toHaveProperty('npi_listings');
    if (results[5]?.status === 'screened') {
      expect(results[5].notice).not.toContain('matches a name candidate at offset');
    }

    // Multiple off-page offsets + prefix mode in full-detail mode
    config.redactPii = false;
    await closeServingMirror();
    await publish([
      { LASTNAME: 'PREFIXA', FIRSTNAME: 'JANE', EXCLDATE: '20260120', NPI: sharedNpi },
      ...Array.from({ length: 10 }, (_, idx) => ({
        LASTNAME: `PREFIXB${idx}`,
        FIRSTNAME: 'JANE',
        EXCLDATE: `202601${String(19 - idx).padStart(2, '0')}`,
      })),
      { LASTNAME: 'PREFIXC', FIRSTNAME: 'JANE', EXCLDATE: '20251201', NPI: sharedNpi },
      { LASTNAME: 'PREFIXD', FIRSTNAME: 'JANE', EXCLDATE: '20251101', NPI: sharedNpi },
    ]);
    const prefixRes = await screen([
      {
        kind: 'individual',
        last_name: 'PREFIX',
        match_mode: 'prefix',
        npi: sharedNpi,
        offset: 0,
      },
      {
        kind: 'individual',
        last_name: 'PREFIX',
        match_mode: 'prefix',
        npi: sharedNpi,
        offset: 20,
      },
    ]);
    // At offset 0, PREFIXA is on-page while PREFIXC and PREFIXD are both on offset 10 -> singular offset 10
    expect(prefixRes.results[0]).toMatchObject({
      status: 'screened',
      notice: expect.stringContaining('The supplied NPI matches a name candidate at offset 10.'),
    });
    // At offset 20 (past end), PREFIXA is at 0 and PREFIXC/D are at 10 -> plural offsets 0, 10
    expect(prefixRes.results[1]).toMatchObject({
      status: 'screened',
      hits: [],
      notice: expect.stringContaining('The supplied NPI matches name candidates at offsets 0, 10.'),
    });
  });

  it('reports single-month reinstatement_coverage on both screening tools (#48)', async () => {
    const upstream = fakeLeie();
    const baseFetch = upstream.fetch.getMockImplementation();
    if (!baseFetch) throw new Error('Expected mock fetch implementation.');
    upstream.fetch.mockImplementation(async (input, options) => {
      if (input === 'https://oig.hhs.gov/exclusions/leie-database-supplement-downloads/') {
        return new Response(`<h3>12-06-2026</h3><p>Last Update</p>
          <a href="https://oig.hhs.gov/exclusions/downloadables/UPDATED.csv">11-2026 Updated LEIE Database</a>
          <li>11-2026 Reinstatements <a href="https://oig.hhs.gov/exclusions/downloadables/2026/2611rein.csv">CSV</a></li>`);
      }
      return baseFetch(input, options);
    });
    await refreshMirror(config, 'init', new AbortController().signal);
    expect(
      screenNameTool.output.parse(
        success(await runToolContract(screenNameTool, { parties: [party] })),
      ),
    ).toMatchObject({ reinstatement_coverage: { from: '2026-11', through: '2026-11' } });
    expect(
      screenIdentifierTool.output.parse(
        success(await runToolContract(screenIdentifierTool, { identifiers: [identifier] })),
      ),
    ).toMatchObject({ reinstatement_coverage: { from: '2026-11', through: '2026-11' } });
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
    const unknownEntityParty = {
      kind: 'entity' as const,
      name: 'Synthetic Square Inc',
      [privateField]: privateValue,
    };
    const unknownIdentifier = { ...identifier, [privateField]: privateValue };
    const unknownFilter = { [privateField]: privateValue, limit: 1 };
    const cases = [
      {
        result: await runToolContract(screenNameTool, { parties: [...parties, unknownParty] }),
        expected:
          'Supply only these fields: kind, last_name, first_name, middle_name, birth_year, state, npi, match_mode, index, offset.',
      },
      {
        result: await runToolContract(screenNameTool, { parties: [unknownEntityParty] }),
        expected: 'Supply only these fields: kind, name, state, npi, match_mode, index, offset.',
      },
      {
        result: await runToolContract(screenIdentifierTool, {
          identifiers: [identifier],
          [privateField]: privateValue,
        }),
        expected: 'Supply only this field: identifiers.',
      },
      {
        result: await runToolContract(screenIdentifierTool, { identifiers: [unknownIdentifier] }),
        expected: 'Supply only these fields: type, value, index.',
      },
      {
        result: await runToolContract(searchExclusionsTool, unknownFilter),
        expected:
          'Supply only these fields: state, kind, limit, offset, snapshot_id, group_by, category, exclusion_type, excluded_from, excluded_through, added_in.',
      },
    ];
    for (const { result, expected } of cases) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error: { code: -32602 } });
      expect(JSON.stringify(result)).toContain(expected);
      expect(JSON.stringify(result)).not.toContain(privateField);
      expect(JSON.stringify(result)).not.toContain(privateValue);
    }

    // #48: reinstatement_coverage present on screening tools, absent on discovery & reference tools
    expect(
      screenNameTool.output.parse(
        success(await runToolContract(screenNameTool, { parties: [party] })),
      ),
    ).toMatchObject({ reinstatement_coverage: { from: '2026-10', through: '2026-11' } });
    expect(
      screenIdentifierTool.output.parse(
        success(await runToolContract(screenIdentifierTool, { identifiers: [identifier] })),
      ),
    ).toMatchObject({ reinstatement_coverage: { from: '2026-10', through: '2026-11' } });
    for (const nonScreening of [
      success(await runToolContract(searchExclusionsTool, {})),
      success(await runToolContract(searchReinstatementsTool, {})),
      success(await runToolContract(listReferenceTool, { topic: 'mirror_status' })),
    ]) {
      expect(nonScreening).not.toHaveProperty('reinstatement_coverage');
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
