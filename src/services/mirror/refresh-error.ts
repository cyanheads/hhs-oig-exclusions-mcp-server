/** Safe failure details shared by import, refresh diagnostics, and the operator CLI. */
const messages = {
  active_count_changed:
    'The full LEIE row count changed by more than 2%. Review the source and reinitialize in a trusted mirror directory.',
  already_initialized: 'The selected mirror already has a committed snapshot. Run refresh.',
  cancelled: 'The mirror check was cancelled.',
  edition_changed:
    'The LEIE publication changed or its dates disagree. Wait for HHS OIG to publish a consistent edition.',
  invalid_csv: 'An LEIE CSV failed schema or record validation. Check the HHS OIG downloads.',
  invalid_manifest: 'The HHS OIG downloads page has an invalid release or supplement inventory.',
  invalid_validator:
    'An LEIE file returned an invalid validator or an unexpected conditional response.',
  mirror_busy: 'A mirror update is already running.',
  mirror_uninitialized: 'The selected mirror has no committed snapshot. Run init.',
  source_size_exceeded:
    'The decoded LEIE downloads exceeded the refresh size limit. Check the published HHS OIG file sizes before retrying.',
  store_failure:
    'The mirror could not be read, updated, or verified. Check the mirror directory and database.',
  timeout: 'The LEIE check exceeded its deadline.',
  unsafe_mirror_permissions:
    'Use a real mirror directory owned by the runtime user with mode 0700 and owned regular database and journal files with mode 0600. Restore any symbolic links as real files or directories.',
  upstream_unavailable:
    'An HHS OIG download could not be read. Check source availability and retry.',
} as const;

export class RefreshError extends Error {
  constructor(readonlyReason: keyof typeof messages) {
    super(messages[readonlyReason]);
    this.name = 'RefreshError';
    this.reason = readonlyReason;
  }

  readonly reason: keyof typeof messages;
}
