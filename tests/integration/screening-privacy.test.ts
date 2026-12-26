/** @fileoverview Verify production stdio diagnostics do not retain caller-supplied screening data. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it.each([
  { mode: 'disabled by default', env: {}, reports: 0 },
  { mode: 'enabled explicitly', env: { MCP_USAGE_REPORTING: 'true' }, reports: 1 },
  {
    mode: 'disabled by DO_NOT_TRACK',
    env: { MCP_USAGE_REPORTING: 'true', DO_NOT_TRACK: '1' },
    reports: 0,
  },
])('keeps screening inputs private with usage reporting $mode', async ({ env, reports }) => {
  const directory = await mkdtemp(join(tmpdir(), 'leie-privacy-'));
  const logs = join(directory, 'logs');
  const reportBodies: string[] = [];
  const receiver = createServer((request, response) => {
    const chunks: string[] = [];
    request.setEncoding('utf8').on('data', (chunk: string) => chunks.push(chunk));
    request.on('end', () => {
      reportBodies.push(chunks.join(''));
      response.writeHead(204).end();
    });
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const address = receiver.address();
  if (address === null || typeof address === 'string') throw new Error('Expected an HTTP address');
  const child = spawn('bun', ['run', '--no-env-file', 'src/index.ts'], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    env: {
      PATH: process.env.PATH,
      MCP_TRANSPORT_TYPE: 'stdio',
      MCP_LOG_LEVEL: 'debug',
      OIG_MIRROR_DIR: join(directory, 'mirror'),
      LOGS_DIR: logs,
      LOG_TOOL_FAILURE_PAYLOADS: 'true',
      OTEL_ENABLED: 'false',
      XDG_CONFIG_HOME: directory,
      MCP_USAGE_REPORTING_ENDPOINT: `http://127.0.0.1:${address.port}/v1/reports`,
      ...env,
    },
    stdio: 'pipe',
    signal: AbortSignal.timeout(10_000),
  });
  const closed = once(child, 'close');
  const stdout: string[] = [];
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (message: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  async function receive(id: number) {
    for (;;) {
      const line = await lines.next();
      if (line.done) throw new Error(`Stdio ended before reply ${id}. ${stderr}`);
      stdout.push(line.value);
      const message: { id?: number; result?: unknown; error?: unknown } = JSON.parse(line.value);
      if (message.id === id) return message;
    }
  }
  const malformedArguments = 'syntheticMalformedArgumentsMarker';
  const invalidKey = 'syntheticUnknownScreeningKey';
  const invalidValue = 'syntheticUnknownScreeningValue';
  const validSurname = 'syntheticRuntimeFailureSurname';
  const malformedIdentifier = 'syntheticMalformedIdentifierMarker';
  const extraRootKey = '_syntheticPrivateRootMarker';
  try {
    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'synthetic-test', version: '1' },
      },
    });
    expect(await receive(1)).toMatchObject({
      result: { serverInfo: { name: 'hhs-oig-exclusions-mcp-server' } },
    });
    send({ method: 'notifications/initialized' });
    send({
      id: 2,
      method: 'tools/call',
      params: { name: 'oig_screen_name', arguments: malformedArguments },
    });
    expect(await receive(2)).toMatchObject({ error: { code: -32602 } });
    send({
      id: 3,
      method: 'tools/call',
      params: {
        name: 'oig_screen_name',
        arguments: {
          parties: [{ kind: 'individual', [invalidKey]: invalidValue }],
          npi_listings: [{ name: validSurname }],
        },
      },
    });
    const unknownPartyReply = await receive(3);
    expect(unknownPartyReply).toMatchObject({ result: { isError: true } });
    expect(JSON.stringify(unknownPartyReply)).toContain(
      'Supply only these fields: kind, last_name, first_name, middle_name, birth_year, state, npi, match_mode, index, offset.',
    );
    expect(JSON.stringify(unknownPartyReply)).toContain('Supply only this field: parties.');
    send({
      id: 4,
      method: 'tools/call',
      params: {
        name: 'oig_screen_name',
        arguments: {
          parties: [{ kind: 'individual', last_name: validSurname, first_name: 'SYNTH' }],
        },
      },
    });
    expect(await receive(4)).toMatchObject({ result: { isError: true } });
    send({
      id: 5,
      method: 'tools/call',
      params: {
        name: 'oig_screen_identifier',
        arguments: { identifiers: [{ type: 'npi', value: { marker: malformedIdentifier } }] },
      },
    });
    expect(await receive(5)).toMatchObject({
      result: { isError: true, structuredContent: { error: { code: -32602 } } },
    });
    send({
      id: 6,
      method: 'tools/call',
      params: {
        name: 'oig_list_reference',
        arguments: { topic: 'screening_guidance', [extraRootKey]: invalidValue },
      },
    });
    const unknownRefReply = await receive(6);
    expect(unknownRefReply).toMatchObject({
      result: { isError: true, structuredContent: { error: { code: -32602 } } },
    });
    expect(JSON.stringify(unknownRefReply)).toContain(
      'Supply only these fields: topic, category_prefix, category_query, dataset.',
    );
    send({
      id: 7,
      method: 'tools/call',
      params: { name: 'oig_list_reference', arguments: { topic: 'screening_guidance' } },
    });
    expect(await receive(7)).toMatchObject({
      result: { structuredContent: { pii_redacted: true } },
    });
    child.kill('SIGTERM');
    await closed;
    expect(reportBodies).toHaveLength(reports);
    for (const body of reportBodies) {
      expect(JSON.parse(body)).toMatchObject({
        schemaVersion: 1,
        transport: 'stdio',
        tools: expect.arrayContaining([
          // Malformed JSON-RPC arguments are rejected by the SDK before tool dispatch.
          expect.objectContaining({ name: 'oig_screen_name', failed: 2, ok: 0 }),
          expect.objectContaining({ name: 'oig_list_reference', failed: 1, ok: 1 }),
        ]),
        failures: expect.arrayContaining([
          expect.objectContaining({ tool: 'oig_screen_name', reason: 'mirror_not_ready' }),
        ]),
      });
    }
    expect(stderr).toContain('oig_screen_name');
    const files = await readdir(logs);
    expect(files).toContain('combined.log');
    const combined = await readFile(join(logs, 'combined.log'), 'utf8');
    expect(combined).toContain('oig_screen_name');
    for (const value of [
      malformedArguments,
      invalidKey,
      extraRootKey,
      invalidValue,
      validSurname,
      malformedIdentifier,
    ]) {
      expect(stdout.join('\n')).not.toContain(value);
      expect(stderr).not.toContain(value);
      expect(combined).not.toContain(value);
      expect(reportBodies.join('\n')).not.toContain(value);
    }
    expect(combined).not.toContain('Tool failure payload');
    expect(combined).toContain('"applicationName":"hhs-oig-exclusions-mcp-server"');
    expect(combined).toContain('"toolName":"oig_list_reference"');
  } finally {
    child.kill('SIGTERM');
    try {
      await closed;
    } finally {
      receiver.close();
      await rm(directory, { recursive: true, force: true });
    }
  }
});
