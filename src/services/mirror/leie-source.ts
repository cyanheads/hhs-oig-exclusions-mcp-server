/** @fileoverview Discover and fetch the published HHS OIG LEIE edition. */
import { setTimeout } from 'node:timers/promises';
import { actionsThroughDate, calendarDate } from './leie-date.js';
import { RefreshError } from './refresh-error.js';

const origin = 'https://oig.hhs.gov';
const pagePath = '/exclusions/leie-database-supplement-downloads/';
const activePath = '/exclusions/downloadables/UPDATED.csv';
const supplementPath = /^\/exclusions\/downloadables\/(\d{4})\/(\d{2})(\d{2})(rein|excl)\.csv$/;
const transientStatus = new Set([408, 429, 500, 502, 503, 504]);

/** The canonical active file URL. */
export const activeUrl = origin + activePath;

interface MonthLink {
  month: string;
  url: string;
}

interface Manifest {
  actionsThrough: string;
  additions: MonthLink[];
  months: MonthLink[];
  releaseDate: string;
}

export interface Validators {
  etag: string | null;
  last_modified: string | null;
}

type Download = { kind: 'unchanged' } | { kind: 'body'; body: Uint8Array; validators: Validators };

// The active file is roughly 11–16 MB and supplements are usually tens of KB.
// Allow for growth, repeated edition reads and retries within a single refresh.
const MiB = 1024 * 1024;
const limits = {
  manifestBytes: 2 * MiB,
  activeBytes: 32 * MiB,
  supplementBytes: 2 * MiB,
  generationBytes: 128 * MiB,
};

function visibleText(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function monthFromLabel(label: string): string {
  const match = /^(\d{2})-(\d{4})$/.exec(label);
  if (!match?.[1] || !match[2] || !calendarDate(match[2], match[1], '01')) {
    throw new RefreshError('invalid_manifest');
  }
  return `${match[2]}-${match[1]}`;
}

function exactDownloadHref(href: string): string {
  return href.startsWith(`${origin}/`) ? href.slice(origin.length) : href;
}

function supplementMonth(path: string, kind?: 'rein' | 'excl'): string | undefined {
  const parts = supplementPath.exec(path);
  const year = parts?.[1];
  const month = parts?.[3];
  if (
    !year ||
    !month ||
    (kind && parts?.[4] !== kind) ||
    year.slice(2) !== parts?.[2] ||
    !calendarDate(year, month, '01')
  ) {
    return undefined;
  }
  return `${year}-${month}`;
}

/** Identify a persisted supplement only when it names the canonical OIG download. */
export function publishedSupplementMonth(
  url: string,
  kind: 'rein' | 'excl' = 'rein',
): string | undefined {
  return url.startsWith(`${origin}/`) ? supplementMonth(url.slice(origin.length), kind) : undefined;
}

/** Parse only the official release banner and labelled download links. */
export function parseManifest(html: string): Manifest {
  html = html.replace(/<!--[\s\S]*?-->/g, '');
  const banner = [
    ...html.matchAll(
      /<h3\b[^>]*>\s*(\d{2})-(\d{2})-(\d{4})\s*<\/h3>\s*<p\b[^>]*>\s*Last Update\s*<\/p>/gi,
    ),
  ];
  const [, month, day, year] = banner[0] ?? [];
  const releaseDate = month && day && year && calendarDate(year, month, day);
  if (banner.length !== 1 || !releaseDate) throw new RefreshError('invalid_manifest');

  const anchors = [...html.matchAll(/<a\b[^>]*\shref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)];
  const activeLabels = anchors.flatMap(([, , href, label]) => {
    const title = visibleText(label ?? '');
    const match = /^(\d{2}-\d{4}) Updated LEIE Database$/i.exec(title);
    if (!match?.[1]) return [];
    if (exactDownloadHref(href ?? '') !== activePath) throw new RefreshError('invalid_manifest');
    return [monthFromLabel(match[1])];
  });
  const actionMonth = activeLabels[0];
  if (activeLabels.length !== 1 || !actionMonth) throw new RefreshError('invalid_manifest');
  const actionsThrough = actionsThroughDate(releaseDate);
  if (!actionsThrough.startsWith(actionMonth)) throw new RefreshError('invalid_manifest');

  const links = new Map<string, MonthLink>();
  const additions = new Map<string, MonthLink>();
  for (const [, item = ''] of html.matchAll(/<li\b[^>]*>((?:(?!<li\b)[\s\S])*?)<\/li>/gi)) {
    const [, label, name] =
      /\b(\d{2}-\d{4}) (Reinstatements?|Exclusions?)\b/i.exec(visibleText(item)) ?? [];
    if (!label) continue;
    const kind = name?.toLowerCase().startsWith('exclusion') ? 'excl' : 'rein';
    const inventory = kind === 'excl' ? additions : links;
    const hrefs = [...item.matchAll(/<a\b[^>]*\shref\s*=\s*(["'])(.*?)\1/gi)];
    const href = hrefs[0]?.[2];
    const monthKey = monthFromLabel(label);
    const path = href ? exactDownloadHref(href) : '';
    if (
      hrefs.length !== 1 ||
      supplementMonth(path, kind) !== monthKey ||
      monthKey > actionMonth ||
      inventory.has(monthKey)
    ) {
      throw new RefreshError('invalid_manifest');
    }
    inventory.set(monthKey, { month: monthKey, url: origin + path });
  }
  if (!links.has(actionMonth)) throw new RefreshError('invalid_manifest');
  for (const [, , href = ''] of anchors) {
    const path = exactDownloadHref(href);
    if (!supplementPath.test(path)) continue;
    const month = supplementMonth(path);
    const inventory = path.endsWith('excl.csv') ? additions : links;
    if (!month || inventory.get(month)?.url !== origin + path)
      throw new RefreshError('invalid_manifest');
  }
  const sorted = (inventory: Map<string, MonthLink>) =>
    [...inventory.values()].sort((left, right) => left.month.localeCompare(right.month));
  return { releaseDate, actionsThrough, months: sorted(links), additions: sorted(additions) };
}

/** Parse an HTTP Last-Modified validator and return its UTC calendar date. */
export function validatorDate(value: string): string | undefined {
  const parsed = new Date(value);
  if (!Number.isNaN(parsed.valueOf()) && parsed.toUTCString() === value) {
    return parsed.toISOString().slice(0, 10);
  }
  return undefined;
}

function responseValidators(headers: Headers): Validators {
  const etag = headers.get('etag');
  const last_modified = headers.get('last-modified');
  if (
    (etag !== null && !/^(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"$/.test(etag)) ||
    (last_modified !== null && !validatorDate(last_modified))
  ) {
    throw new RefreshError('invalid_validator');
  }
  return { etag, last_modified };
}

function retryDelay(value: string | null, attempt: number): number {
  if (value && /^\d+$/.test(value)) return Number(value) * 1000;
  if (value && validatorDate(value)) return Math.max(0, Date.parse(value) - Date.now());
  return 500 * 2 ** attempt;
}

async function download(
  url: string,
  signal: AbortSignal,
  readBody: (body: ReadableStream<Uint8Array> | null) => Promise<Uint8Array>,
  previous?: Validators,
): Promise<Download> {
  const headers = new Headers({ 'Cache-Control': 'no-cache' });
  if (previous?.etag) headers.set('If-None-Match', previous.etag);
  else if (previous?.last_modified) headers.set('If-Modified-Since', previous.last_modified);
  for (let attempt = 0; attempt < 4; attempt++) {
    let retryAfter: string | null = null;
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
    try {
      const response = await fetch(url, { headers, signal: requestSignal, redirect: 'manual' });
      if (response.status === 304) {
        if (!previous || (!previous.etag && !previous.last_modified)) {
          throw new RefreshError('invalid_validator');
        }
        const validators = responseValidators(response.headers);
        if (
          (validators.etag && previous.etag && validators.etag !== previous.etag) ||
          (validators.last_modified &&
            previous.last_modified &&
            validators.last_modified !== previous.last_modified)
        ) {
          throw new RefreshError('invalid_validator');
        }
        return { kind: 'unchanged' };
      }
      if (response.status === 200) {
        const validators = responseValidators(response.headers);
        return { kind: 'body', body: await readBody(response.body), validators };
      }
      retryAfter = response.headers.get('retry-after');
      await response.body?.cancel();
      if (!transientStatus.has(response.status)) throw new RefreshError('upstream_unavailable');
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof RefreshError) throw error;
    }
    if (attempt < 3) {
      const delayMs = retryDelay(retryAfter, attempt);
      if (delayMs > 120_000) break;
      await setTimeout(delayMs, undefined, { signal });
    }
  }
  throw new RefreshError('upstream_unavailable');
}

/** Share a decoded-byte budget across the requests and retries of one refresh. */
export function createLeieSource(callerSignal: AbortSignal, byteLimits = limits) {
  const controller = new AbortController();
  const signal = AbortSignal.any([callerSignal, controller.signal]);
  let remaining = byteLimits.generationBytes;

  function boundedDownload(url: string, maxBytes: number, previous?: Validators) {
    return download(
      url,
      signal,
      async (body) => {
        if (!body) return new Uint8Array();
        const reader = body.getReader();
        let bytes = new Uint8Array();
        let size = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            signal.throwIfAborted();
            if (done) return bytes.subarray(0, size);
            if (value.byteLength > maxBytes - size || value.byteLength > remaining) {
              const failure = new RefreshError('source_size_exceeded');
              const cancelled = reader.cancel(failure);
              controller.abort(failure);
              try {
                await cancelled;
              } catch {
                // The aborted transport may reject cancellation. Preserve the size-limit error.
              }
              throw failure;
            }
            remaining -= value.byteLength;
            const nextSize = size + value.byteLength;
            if (nextSize > bytes.byteLength) {
              const grown = new Uint8Array(
                Math.min(maxBytes, Math.max(nextSize, bytes.byteLength * 2)),
              );
              grown.set(bytes);
              bytes = grown;
            }
            bytes.set(value, size);
            size = nextSize;
          }
        } finally {
          reader.releaseLock();
        }
      },
      previous,
    );
  }

  return {
    async fetchManifest(): Promise<Manifest> {
      const response = await boundedDownload(origin + pagePath, byteLimits.manifestBytes);
      if (response.kind !== 'body') throw new RefreshError('invalid_manifest');
      return parseManifest(new TextDecoder().decode(response.body));
    },
    fetchCsv(url: string, previous?: Validators): Promise<Download> {
      const path = exactDownloadHref(url);
      if (origin + path !== url || (path !== activePath && !supplementMonth(path))) {
        throw new RefreshError('invalid_manifest');
      }
      return boundedDownload(
        url,
        path === activePath ? byteLimits.activeBytes : byteLimits.supplementBytes,
        previous,
      );
    },
  };
}
