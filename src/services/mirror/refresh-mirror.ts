/** @fileoverview Validate and atomically publish one LEIE generation under the refresh lock. */
import { createHash, randomUUID } from 'node:crypto';
import type { ServerConfig } from '../../config/server-config.js';
import { parseAdditionCsv, parseLeieCsv } from './leie-csv.js';
import { activeUrl, createLeieSource, type Validators, validatorDate } from './leie-source.js';
import { acquireRefreshLock, openMirrorStore } from './mirror-store.js';
import type {
  ActiveRow,
  MirrorCandidate,
  MirrorStatus,
  SourceRows,
  SupplementMonth,
  SupplementSource,
} from './mirror-types.js';
import { RefreshError } from './refresh-error.js';

type LeieSource = ReturnType<typeof createLeieSource>;
type ActiveEdition = {
  validators: Validators & { last_modified: string };
  digest: string;
  rawCount: number;
  rowCount: number;
  source: SourceRows<ActiveRow>;
};

async function collectActive(
  previous: MirrorStatus['metadata'],
  redactPii: boolean,
  signal: AbortSignal,
  source: LeieSource,
): Promise<ActiveEdition> {
  const reusable = previous
    ? { etag: previous.active_etag, last_modified: previous.active_last_modified }
    : undefined;
  const response = await source.fetchCsv(activeUrl, reusable);
  if (response.kind === 'unchanged') {
    if (!reusable || !previous) throw new RefreshError('invalid_validator');
    return {
      validators: reusable,
      digest: previous.active_digest,
      rawCount: previous.active_raw_count,
      rowCount: previous.active_row_count,
      source: { kind: 'reuse' },
    };
  }
  const { etag, last_modified } = response.validators;
  if (!last_modified) throw new RefreshError('invalid_validator');
  const parsed = await parseLeieCsv(response.body, { redactPii, signal });
  if (
    previous &&
    Math.abs(parsed.rawCount - previous.active_raw_count) * 100 > previous.active_raw_count * 2
  ) {
    throw new RefreshError('active_count_changed');
  }
  return {
    validators: { etag, last_modified },
    digest: parsed.digest,
    rawCount: parsed.rawCount,
    rowCount: parsed.rows.length,
    source: { kind: 'replace', rows: parsed.rows },
  };
}

async function collectSupplement<T>(
  link: Pick<SupplementMonth, 'month' | 'url'>,
  previous: SupplementMonth | undefined,
  source: LeieSource,
  parse: (
    body: Uint8Array,
  ) => Promise<{ digest: string; rawCount: number; rows: Omit<T, 'row_id'>[] }>,
): Promise<SupplementSource<T>> {
  const response = await source.fetchCsv(link.url, previous);
  if (response.kind === 'unchanged') {
    if (!previous) throw new RefreshError('invalid_validator');
    return { metadata: previous, source: { kind: 'reuse' } };
  }
  const parsed = await parse(response.body);
  return {
    metadata: {
      ...link,
      ...response.validators,
      digest: parsed.digest,
      raw_count: parsed.rawCount,
      row_count: parsed.rows.length,
    },
    source: { kind: 'replace', rows: parsed.rows },
  };
}

async function collectBatches<T, U>(
  items: readonly T[],
  collect: (item: T) => Promise<U>,
): Promise<U[]> {
  const collected: U[] = [];
  for (let start = 0; start < items.length; start += 4) {
    const results = await Promise.allSettled(items.slice(start, start + 4).map(collect));
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
      collected.push(result.value);
    }
  }
  return collected;
}

async function buildCandidate(
  current: MirrorStatus,
  redactPii: boolean,
  signal: AbortSignal,
  source: LeieSource,
): Promise<MirrorCandidate> {
  const previous = current.metadata;
  if (previous && previous.redacted !== redactPii) throw new RefreshError('store_failure');
  const manifest = await source.fetchManifest();
  const active = await collectActive(previous, redactPii, signal, source);
  const listAsOf = validatorDate(active.validators.last_modified);
  if (listAsOf !== manifest.releaseDate) throw new RefreshError('edition_changed');

  const previousMonths = new Map(current.supplements.map((source) => [source.url, source]));
  const supplements = await collectBatches(manifest.months, (link) =>
    collectSupplement(link, previousMonths.get(link.url), source, (body) =>
      parseLeieCsv(body, { redactPii, signal, month: link.month }),
    ),
  );
  const previousAdditions = new Map(current.additions.map((entry) => [entry.url, entry]));
  const additions = await collectBatches(manifest.additions, (link) =>
    collectSupplement(link, previousAdditions.get(link.url), source, (body) =>
      parseAdditionCsv(body, signal),
    ),
  );

  const confirmation = await source.fetchManifest();
  if (JSON.stringify(confirmation) !== JSON.stringify(manifest)) {
    throw new RefreshError('edition_changed');
  }
  const revalidated = await source.fetchCsv(activeUrl, active.validators);
  if (
    revalidated.kind === 'body' &&
    (createHash('sha256').update(revalidated.body).digest('hex') !== active.digest ||
      validatorDate(revalidated.validators.last_modified ?? '') !== listAsOf ||
      revalidated.validators.etag !== active.validators.etag ||
      revalidated.validators.last_modified !== active.validators.last_modified)
  ) {
    throw new RefreshError('edition_changed');
  }

  const inventory = (months: readonly SupplementMonth[]) =>
    JSON.stringify(months.map(({ month, url, digest }) => [month, url, digest]));
  const unchanged =
    previous &&
    previous.active_digest === active.digest &&
    previous.list_as_of === listAsOf &&
    previous.actions_through === manifest.actionsThrough &&
    inventory(current.supplements) === inventory(supplements.map(({ metadata }) => metadata)) &&
    inventory(current.additions) === inventory(additions.map(({ metadata }) => metadata));
  return {
    metadata: {
      snapshot_id: unchanged ? previous.snapshot_id : randomUUID(),
      list_as_of: listAsOf,
      actions_through: manifest.actionsThrough,
      redacted: redactPii,
      active_etag: active.validators.etag,
      active_last_modified: active.validators.last_modified,
      active_digest: active.digest,
      active_raw_count: active.rawCount,
      active_row_count: active.rowCount,
      reinstatement_row_count: supplements.reduce(
        (total, { metadata }) => total + metadata.row_count,
        0,
      ),
    },
    active: active.source,
    supplements,
    additions,
  };
}

/** Check the operation precondition, collect a stable release, and record safe diagnostics. */
export async function refreshMirror(
  config: ServerConfig,
  operation: 'init' | 'refresh',
  callerSignal: AbortSignal,
  byteLimits?: Parameters<typeof createLeieSource>[1],
): Promise<MirrorStatus> {
  const deadline = AbortSignal.timeout(120_000);
  const signal = AbortSignal.any([callerSignal, deadline]);
  const lock = await acquireRefreshLock(config.mirrorDir, config.redactPii);
  if (!lock) throw new RefreshError('mirror_busy');
  try {
    const store = await openMirrorStore(config);
    try {
      const current = store.getStatus();
      if (operation === 'init' && current.ready) throw new RefreshError('already_initialized');
      if (operation === 'refresh' && !current.ready) throw new RefreshError('mirror_uninitialized');
      const attemptedAt = new Date().toISOString();
      const source = createLeieSource(signal, byteLimits);
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            const candidate = await buildCandidate(current, config.redactPii, signal, source);
            signal.throwIfAborted();
            store.publish(candidate);
            break;
          } catch (error) {
            if (
              !(error instanceof RefreshError) ||
              error.reason !== 'edition_changed' ||
              attempt === 2
            ) {
              throw error;
            }
          }
        }
      } catch (error) {
        const failure = callerSignal.aborted
          ? new RefreshError('cancelled')
          : deadline.aborted
            ? new RefreshError('timeout')
            : error instanceof RefreshError
              ? error
              : new RefreshError('store_failure');
        store.recordCheck({ attemptedAt, outcome: 'failed', reason: failure.reason });
        throw failure;
      }
      store.recordCheck({ attemptedAt, outcome: 'success', succeededAt: new Date().toISOString() });
      return store.getStatus();
    } finally {
      store.close();
    }
  } finally {
    lock.close();
  }
}
