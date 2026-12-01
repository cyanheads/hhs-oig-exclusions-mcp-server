/** @fileoverview Category discovery and retained reference contracts over an imported mirror. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../src/config/server-config.js';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { refreshMirror } from '../../src/services/mirror/refresh-mirror.js';
import { closeServingMirror } from '../../src/services/mirror/serving-mirror.js';
import { fakeLeie } from '../helpers/synthetic-leie.js';

let config: ServerConfig;
vi.mock('../../src/config/server-config.js', () => ({ getServerConfig: () => config }));

beforeEach(async () => {
  config = { mirrorDir: await mkdtemp(join(tmpdir(), 'leie-reference-')), redactPii: true };
});

afterEach(async () => {
  try {
    await closeServingMirror();
  } finally {
    vi.unstubAllGlobals();
    await rm(config.mirrorDir, { recursive: true, force: true });
  }
});

async function reference(input: z.input<typeof listReferenceTool.input>) {
  const result = await runToolContract(listReferenceTool, input);
  expect(result.isError).not.toBe(true);
  expect(
    Object.assign(
      {},
      ...result.content.map((block) => {
        if (block.type !== 'text') throw new Error('Expected only text content blocks.');
        return JSON.parse(block.text);
      }),
    ),
  ).toEqual(result.structuredContent);
  return result;
}

async function importMirror() {
  const source = fakeLeie();
  source.replace([
    { BUSNAME: 'Synthetic Active', GENERAL: 'Retail Pharmacy', SPECIALTY: 'Pharmacy' },
  ]);
  source.replaceNovemberReinstatements([
    {
      BUSNAME: 'Synthetic Former',
      GENERAL: 'Retained Pharmacy',
      SPECIALTY: 'Pharmacy',
      EXCLTYPE: 'Retained Code',
      REINDATE: '20261103',
    },
  ]);
  await refreshMirror(config, 'init', new AbortController().signal);
}

const retail = { column: 'general', label: 'Retail Pharmacy', row_count: 1 };
const pharmacy = { column: 'specialty', label: 'Pharmacy', row_count: 1 };

describe('reference discovery', () => {
  it('preserves trimmed prefix and case matching, unfiltered order, and the cold authority catalog', async () => {
    const cold = await reference({ topic: 'exclusion_types' });
    expect(listReferenceTool.output.parse(cold.structuredContent).exclusion_types).toHaveLength(22);
    expect(cold.structuredContent).not.toHaveProperty('snapshot_id');
    await importMirror();
    expect(
      (await reference({ topic: 'categories', category_prefix: ' pHaR ' })).structuredContent,
    ).toMatchObject({ categories: [pharmacy] });
    expect((await reference({ topic: 'categories' })).structuredContent).toMatchObject({
      categories: [retail, pharmacy],
    });
  });

  it('matches substrings and intersects supplied filters without changing output order', async () => {
    await importMirror();
    expect(
      (await reference({ topic: 'categories', category_query: ' pHaR ' })).structuredContent,
    ).toMatchObject({ categories: [retail, pharmacy] });
    expect(
      (await reference({ topic: 'categories', category_prefix: 'ret', category_query: 'Pharm' }))
        .structuredContent,
    ).toMatchObject({ categories: [retail] });
    expect(
      (await reference({ topic: 'categories', category_prefix: 'ret', category_query: 'absent' }))
        .structuredContent,
    ).toMatchObject({ categories: [], notice: expect.stringMatching(/ret.*absent.*broaden/i) });
    expect(
      (await reference({ topic: 'categories', category_prefix: ' ', category_query: '\t' }))
        .structuredContent,
    ).toMatchObject({ categories: [retail, pharmacy] });
    expect(
      (await reference({ topic: 'categories', category_query: '.*' })).structuredContent,
    ).toMatchObject({ categories: [], notice: expect.stringContaining('.*') });
  });

  it('selects actual retained categories and codes and preserves other topics', async () => {
    await importMirror();
    expect(
      (await reference({ topic: 'categories', dataset: 'reinstatements', category_query: 'phar' }))
        .structuredContent,
    ).toMatchObject({
      categories: [{ column: 'general', label: 'Retained Pharmacy', row_count: 1 }, pharmacy],
    });
    expect(
      (await reference({ topic: 'exclusion_types', dataset: 'reinstatements' })).structuredContent,
    ).toMatchObject({
      exclusion_types: [
        expect.objectContaining({ code: '1128a1', status: 'documented', statute: '1128(a)(1)' }),
        expect.objectContaining({ code: 'Retained Code', status: 'unknown' }),
      ],
    });
    expect(
      listReferenceTool.output.parse(
        (await reference({ topic: 'exclusion_types', dataset: 'active' })).structuredContent,
      ).exclusion_types,
    ).toHaveLength(22);
    const status = await reference({
      topic: 'mirror_status',
      dataset: 'reinstatements',
      category_query: 'absent',
    });
    expect(status.structuredContent).toMatchObject({ mirror_status: { ready: true } });
    expect(status.structuredContent).not.toHaveProperty('notice');
  });

  it('requires a committed mirror for retained codes and rejects unknown datasets', async () => {
    for (const input of [
      { topic: 'exclusion_types', dataset: 'reinstatements' },
      { topic: 'categories', category_query: 'phar' },
    ] as const) {
      const result = await runToolContract(listReferenceTool, input);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          data: {
            reason: 'mirror_not_ready',
            recovery: { hint: expect.stringContaining('mirror_status') },
          },
        },
      });
      expect(JSON.stringify(result.content)).toContain('mirror_not_ready');
    }
    const invalid = await runToolContract(
      listReferenceTool,
      JSON.parse('{"topic":"categories","dataset":"unrecognized"}'),
    );
    expect(invalid.isError).toBe(true);
    expect(invalid.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_arguments' } },
    });
  });
});
