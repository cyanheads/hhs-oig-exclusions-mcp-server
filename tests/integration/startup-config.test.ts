/**
 * @fileoverview An unrecognized OIG_REDACT_PII stops the server and the mirror CLI before any work.
 * @module tests/integration/startup-config
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const unrecognized = 'synthetic-unrecognized-redaction';

it.each([
  ['server', ['src/index.ts']],
  ['mirror CLI', ['src/cli/mirror.ts', 'verify']],
])('%s exits with the variable name when OIG_REDACT_PII is unrecognized', async (_label, args) => {
  const directory = await mkdtemp(join(tmpdir(), 'leie-startup-'));
  try {
    const child = spawn('bun', ['run', '--no-env-file', ...args], {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      env: {
        PATH: process.env.PATH,
        MCP_TRANSPORT_TYPE: 'stdio',
        OIG_MIRROR_DIR: join(directory, 'mirror'),
        OIG_REDACT_PII: unrecognized,
        LOGS_DIR: join(directory, 'logs'),
        OTEL_ENABLED: 'false',
      },
      stdio: 'pipe',
      signal: AbortSignal.timeout(10_000),
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
    });
    const [code] = await once(child, 'close');
    expect(code).toBe(1);
    expect(output).toContain('OIG_REDACT_PII');
    expect(output).not.toContain(unrecognized);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
