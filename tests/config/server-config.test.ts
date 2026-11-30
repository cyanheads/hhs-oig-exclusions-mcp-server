/**
 * @fileoverview Strict OIG_REDACT_PII parsing, with redaction on unless explicitly turned off.
 * @module tests/config/server-config
 */
import { describe, expect, it } from 'vitest';
import { getServerConfig } from '../../src/config/server-config.js';

const redact = (value?: string) =>
  getServerConfig({ OIG_MIRROR_DIR: '/synthetic/mirror', OIG_REDACT_PII: value }).redactPii;

describe('OIG_REDACT_PII', () => {
  it.each(['false', 'FALSE', '0', 'off', 'no'])('turns redaction off for %j', (value) => {
    expect(redact(value)).toBe(false);
  });

  it.each([undefined, '', 'true', '1', 'on'])('keeps redaction on for %j', (value) => {
    expect(redact(value)).toBe(true);
  });

  it('rejects an unrecognized value with the variable name instead of ignoring it', () => {
    expect(() => redact('synthetic-unrecognized')).toThrow(/OIG_REDACT_PII/);
  });
});
