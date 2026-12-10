/** @fileoverview Resolve discovery filter values against the selected dataset's vocabulary. */
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { normalizeDiscovery } from '../mirror/mirror-schema.js';
import type { ActiveRow, Dataset, SnapshotReader } from '../mirror/mirror-types.js';
import { authorityCatalog } from './authority-reference.js';

const categoryWidth = 20;
const categoryColumns = ['general', 'specialty'] as const;

/** Identify the columns that match a resolved category label. */
export function categoryMatchedIn(
  row: Pick<ActiveRow, 'general' | 'specialty'>,
  category: string | undefined,
) {
  if (category === undefined) return [];
  return categoryColumns.filter(
    (column) => row[column] !== null && normalizeDiscovery(row[column]) === category,
  );
}

// Social Security Act sections and their U.S. Code counterparts, including SSA's en dash.
const usCodeSections = new Map([
  ['1320a-7', '1128'],
  ['1320a-7a', '1128a'],
  ['1320c-5', '1156'],
]);

function statuteCitation(value: string): string | undefined {
  const spaced = value.replace(/\s+/gu, ' ').replaceAll('–', '-');
  const title = /^42 u\.?s\.?c\.? *(?=§|sec|\d)/u.exec(spaced);
  const reference = spaced
    .slice(title?.[0].length ?? 0)
    .replace(/^(?:§|section\b|sec\.?) */u, '')
    .replace(/ *([()-]) */gu, '$1');
  const parsed = /^(\d+[a-z]?(?:-\d+[a-z]?)?)((?:\([a-z0-9]+\))*)$/u.exec(reference);
  const section = parsed?.[1];
  if (!section) return;
  const mapped = usCodeSections.get(section);
  if (title && !mapped) return;
  return (mapped ?? section) + parsed[2];
}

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
  const catalog = authorityCatalog([]);
  const citation = statuteCitation(normalized);
  if (
    citation === undefined &&
    !catalog.some(({ code }) => normalizeDiscovery(code) === normalized)
  ) {
    throw validationError(
      'Supply a published exclusion code such as 1128b4 or a statutory citation such as 1128(b)(4) or 42 U.S.C. 1320a-7(b)(4).',
      {
        reason: 'unknown_exclusion_type',
      },
    );
  }
  const matches = catalog
    .filter(({ statute }) => statute !== undefined && normalizeDiscovery(statute) === citation)
    .map(({ code }) => normalizeDiscovery(code));
  const [code] = matches;
  if (matches.length === 1 && code !== undefined) {
    const publishedAs = codes.find((published) => normalizeDiscovery(published) === code);
    if (publishedAs !== undefined) return { code, publishedAs };
  }
  const message =
    dataset === 'active'
      ? 'No unambiguous published code for this authority was found in the active release. Use oig_list_reference with topic exclusion_types to see this release’s values.'
      : 'No unambiguous published code for this authority was found in the retained reinstatement supplements.';
  throw validationError(message, {
    reason: 'unknown_exclusion_type',
  });
}
