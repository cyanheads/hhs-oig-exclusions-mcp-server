/** @fileoverview Verify shared screening output schemas on the stdio MCP catalog. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { z } from '@cyanheads/mcp-ts-core';
import { expect, it } from 'vitest';

const reply = z.object({ id: z.number().optional(), result: z.unknown() });
const catalog = z.object({
  tools: z.array(
    z.object({
      name: z.string(),
      outputSchema: z
        .object({
          type: z.literal('object'),
          $defs: z.record(z.string(), z.json()).optional(),
        })
        .loose(),
    }),
  ),
});

it('emits locally resolvable schema references in both screening tools', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'leie-catalog-'));
  const child = spawn('bun', ['run', '--no-env-file', 'src/index.ts'], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    env: {
      PATH: process.env.PATH,
      MCP_TRANSPORT_TYPE: 'stdio',
      MCP_USAGE_REPORTING: 'false',
      OIG_MIRROR_DIR: join(directory, 'mirror'),
      LOGS_DIR: join(directory, 'logs'),
      OTEL_ENABLED: 'false',
    },
    stdio: ['pipe', 'pipe', 'ignore'],
    signal: AbortSignal.timeout(10_000),
  });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout });
  const send = (message: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  try {
    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'catalog-test', version: '1' },
      },
    });
    let result: unknown;
    for await (const line of lines) {
      const message = reply.parse(JSON.parse(line));
      if (message.id === 1) {
        expect(message.result).toMatchObject({ protocolVersion: '2025-11-25' });
        send({ method: 'notifications/initialized' });
        send({ id: 2, method: 'tools/list', params: {} });
      }
      if (message.id === 2) {
        result = message.result;
        break;
      }
    }

    const { tools } = catalog.parse(result);
    for (const name of ['oig_screen_name', 'oig_screen_identifier']) {
      const output = tools.find((tool) => tool.name === name)?.outputSchema;
      const references: string[] = [];
      JSON.stringify(output, (key, value) => {
        if (key === '$ref') references.push(z.string().parse(value));
        return value;
      });

      expect(references.filter((ref) => ref === '#/$defs/exclusionAuthority')).toHaveLength(
        name === 'oig_screen_name' ? 4 : 2,
      );
      expect(output?.$defs?.exclusionAuthority).toMatchObject({
        properties: { code: { type: 'string' }, source_url: { type: 'string' } },
      });
      for (const ref of references) {
        expect(ref).toMatch(/^#\/\$defs\//);
        expect(output?.$defs?.[ref.slice('#/$defs/'.length)]).toBeDefined();
      }
      if (name === 'oig_screen_name') {
        expect(references.filter((ref) => ref === '#/$defs/rosterQuery')).toHaveLength(2);
        expect(output?.$defs?.rosterQuery).toMatchObject({ oneOf: expect.any(Array) });
      }
    }
  } finally {
    lines.close();
    child.kill('SIGTERM');
    try {
      await closed;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});
