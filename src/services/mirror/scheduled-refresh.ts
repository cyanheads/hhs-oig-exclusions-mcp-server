/**
 * @fileoverview Runs daily HTTP mirror refreshes off the request thread.
 * @module services/mirror/scheduled-refresh
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { schedulerService } from '@cyanheads/mcp-ts-core/utils';
import { servingMirror } from './serving-mirror.js';

const run = promisify(execFile);
const jobId = 'leie-refresh';

/** Register the HTTP refresh job and return its shutdown hook. First import is operator-run. */
export async function scheduleRefresh(): Promise<() => Promise<void>> {
  const shutdown = new AbortController();
  let running: Promise<void> | undefined;

  async function refresh(): Promise<void> {
    const store = await servingMirror();
    if (shutdown.signal.aborted || !store.getStatus().ready) return;
    const cli = fileURLToPath(new URL('../../cli/mirror.js', import.meta.url));
    try {
      await run(process.execPath, [cli, 'refresh'], {
        signal: shutdown.signal,
        timeout: 10 * 60_000,
      });
    } catch (error) {
      if (shutdown.signal.aborted) return;
      throw error;
    }
  }

  await schedulerService.schedule(
    jobId,
    '17 3 * * *',
    async () => {
      running = refresh();
      try {
        await running;
      } finally {
        running = undefined;
      }
    },
    'Check the current LEIE snapshot and reinstatement supplements',
  );
  schedulerService.start(jobId);
  return async () => {
    schedulerService.remove(jobId);
    shutdown.abort();
    await running;
  };
}
