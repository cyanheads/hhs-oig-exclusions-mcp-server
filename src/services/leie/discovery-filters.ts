/** @fileoverview Resolve discovery filter values against the selected dataset's vocabulary. */
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { normalizeDiscovery } from '../mirror/mirror-schema.js';
import type { Dataset, SnapshotReader } from '../mirror/mirror-types.js';
import { authorityCatalog } from './authority-reference.js';

const categoryWidth = 20;

/** Resolve a category label or its unique published truncation within the selected dataset. */
export function resolveCategory(snapshot: SnapshotReader, value: string, dataset: Dataset) {
  const labels = snapshot.categories(dataset).map(({ label }) => label);
  const category = normalizeDiscovery(value);
  if (labels.some((label) => normalizeDiscovery(label) === category)) return { category };
  if (category.length > categoryWidth) {
    const prefix = category.slice(0, categoryWidth).trimEnd();
    const matches = new Set(labels.filter((label) => normalizeDiscovery(label) === prefix));
    const [publishedAs] = matches;
    if (matches.size === 1 && publishedAs !== undefined) return { category: prefix, publishedAs };
  }
  const message =
    dataset === 'active'
      ? 'The category is absent from this release. Use oig_list_reference with topic categories to see this release’s values.'
      : 'The category is absent from the retained reinstatement supplements.';
  throw validationError(message, {
    reason: 'unknown_category',
  });
}

/** Resolve an exact code first, then a catalog citation whose code is present in this dataset. */
export function resolveExclusionType(snapshot: SnapshotReader, value: string, dataset: Dataset) {
  const codes = snapshot.exclusionTypes(dataset);
  const normalized = normalizeDiscovery(value);
  if (codes.some((code) => normalizeDiscovery(code) === normalized)) {
    return { code: normalized };
  }
  const matches = authorityCatalog([])
    .filter(({ statute }) => statute !== undefined && normalizeDiscovery(statute) === normalized)
    .map(({ code }) => normalizeDiscovery(code));
  const [code] = matches;
  if (matches.length === 1 && code !== undefined) {
    const publishedAs = codes.find((published) => normalizeDiscovery(published) === code);
    if (publishedAs !== undefined) return { code, publishedAs };
  }
  const message =
    dataset === 'active'
      ? 'The exclusion type is absent from this release. Use oig_list_reference with topic exclusion_types to see this release’s values.'
      : 'The exclusion type is absent from the retained reinstatement supplements.';
  throw validationError(message, {
    reason: 'unknown_exclusion_type',
  });
}
