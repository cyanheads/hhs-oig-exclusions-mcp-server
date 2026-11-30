#!/usr/bin/env node
/** @fileoverview Operator entry point for initializing, refreshing, and verifying the LEIE mirror. */
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../config/server-config.js';
import { openMirrorStore } from '../services/mirror/mirror-store.js';
import type { MirrorStatus } from '../services/mirror/mirror-types.js';
import { RefreshError } from '../services/mirror/refresh-error.js';
import { refreshMirror } from '../services/mirror/refresh-mirror.js';

function summary(status: MirrorStatus) {
  const metadata = status.metadata;
  if (!metadata) throw new RefreshError('mirror_uninitialized');
  return {
    snapshot_id: metadata.snapshot_id,
    list_as_of: metadata.list_as_of,
    actions_through: metadata.actions_through,
    pii_redacted: metadata.redacted,
    active_raw_count: metadata.active_raw_count,
    active_row_count: metadata.active_row_count,
    reinstatement_row_count: metadata.reinstatement_row_count,
    supplement_month_count: status.supplements.length,
    addition_month_count: status.additions.length,
  };
}

async function main(args: string[]): Promise<void> {
  const [operation] = args;
  if (
    args.length !== 1 ||
    (operation !== 'init' && operation !== 'refresh' && operation !== 'verify')
  ) {
    process.stderr.write('Usage: hhs-oig-exclusions-mirror <init|refresh|verify>\n');
    process.exitCode = 2;
    return;
  }
  const config = getServerConfig();
  if (operation === 'verify') {
    const store = await openMirrorStore(config);
    try {
      process.stdout.write(`${JSON.stringify(summary(store.verify()))}\n`);
    } finally {
      store.close();
    }
    return;
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    const status = await refreshMirror(config, operation, controller.signal);
    process.stdout.write(`${JSON.stringify(summary(status))}\n`);
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof McpError && error.code === JsonRpcErrorCode.ConfigurationError) {
    // The message names each invalid OIG_* variable and what it accepts.
    process.stderr.write(`${error.message}\n`);
  } else {
    const failure =
      error instanceof RefreshError
        ? error
        : new RefreshError(
            error instanceof McpError && error.data?.reason === 'unsafe_mirror_permissions'
              ? 'unsafe_mirror_permissions'
              : 'store_failure',
          );
    process.stderr.write(`${failure.reason}: ${failure.message}\n`);
  }
  process.exitCode = 1;
}
