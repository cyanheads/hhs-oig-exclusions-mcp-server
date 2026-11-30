/**
 * @fileoverview Opens the configured LEIE database for MCP readers and releases it on shutdown.
 * @module services/mirror/serving-mirror
 */
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../config/server-config.js';
import { openMirrorStore } from './mirror-store.js';
import type { MirrorStore, SnapshotReader } from './mirror-types.js';

let opening: Promise<MirrorStore> | undefined;

/** Failed opens can be retried after an operator repairs the mirror directory. */
export function servingMirror(): Promise<MirrorStore> {
  opening ??= openMirrorStore(getServerConfig()).catch((error: unknown) => {
    opening = undefined;
    throw error;
  });
  return opening;
}

/** Run a dataset-backed tool against a single published edition. */
export async function readSnapshot<T>(read: (snapshot: SnapshotReader) => T): Promise<T> {
  const result = (await servingMirror()).withSnapshot(read);
  if (result === undefined) {
    throw serviceUnavailable('The LEIE mirror has no completed import.', {
      reason: 'mirror_not_ready',
      recovery: {
        hint: 'Check oig_list_reference with topic mirror_status and retry after the operator initializes the mirror.',
      },
    });
  }
  return result;
}

/** Release the shared reader once request handling has stopped. */
export async function closeServingMirror(): Promise<void> {
  (await opening)?.close();
  opening = undefined;
}
