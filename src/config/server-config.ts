/**
 * @fileoverview Import and serving settings for the LEIE mirror.
 * @module config/server-config
 */

import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';
import { z } from 'zod';

const settings = z.object({
  mirrorDir: z.string().optional(),
  redactPii: z
    .string()
    .optional()
    .transform((value) => value?.trim().toLowerCase() !== 'false'),
});

export interface ServerConfig {
  mirrorDir: string;
  redactPii: boolean;
}

function cacheDirectory(env: NodeJS.ProcessEnv): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Caches');
  if (process.platform === 'win32') {
    return env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  }
  return env.XDG_CACHE_HOME && isAbsolute(env.XDG_CACHE_HOME)
    ? env.XDG_CACHE_HOME
    : join(homedir(), '.cache');
}

/** Resolve the serving or import mode from its own environment at startup. */
export function getServerConfig(env = process.env): ServerConfig {
  const config = parseEnvConfig(
    settings,
    {
      mirrorDir: 'OIG_MIRROR_DIR',
      redactPii: 'OIG_REDACT_PII',
    },
    env,
  );
  return {
    mirrorDir: resolve(
      config.mirrorDir ?? join(cacheDirectory(env), 'hhs-oig-exclusions-mcp-server'),
    ),
    redactPii: config.redactPii,
  };
}
