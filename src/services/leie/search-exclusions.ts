/**
 * @fileoverview Active LEIE discovery and snapshot-bound pagination.
 * @module services/leie/search-exclusions
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { normalizeDiscovery } from '../mirror/mirror-schema.js';
import type { DiscoveryFilters, DiscoveryRows, SnapshotReader } from '../mirror/mirror-types.js';
import { faqUrl, verifyCandidate, waiverUrl } from './authority-reference.js';
import { calendarDate, projectActive, snapshotResponse } from './response.js';

/** Validated active discovery filters plus page selectors. */
export interface SearchInput extends DiscoveryFilters {
  limit?: number | undefined;
  offset?: number | undefined;
  snapshot_id?: string | undefined;
}

const columnNames = ['general', 'specialty'] as const;

/** OIG publishes GENERAL and SPECIALTY labels cut at 20 characters. */
const categoryWidth = 20;

/**
 * Resolve a normalized category to a published label: the exact label, or, for a supplied label
 * longer than OIG's 20-character field, the one label equal to its first 20 characters (trailing
 * space trimmed, as OIG's cut leaves it). `publishedAs` is set only when the supplied label was
 * read as a cut one.
 */
function resolveCategory(
  snapshot: SnapshotReader,
  category: string,
): { category: string; publishedAs?: string } {
  const labels = snapshot.categories().map(({ label }) => label);
  if (labels.some((label) => normalizeDiscovery(label) === category)) return { category };
  if (category.length > categoryWidth) {
    const prefix = category.slice(0, categoryWidth).trimEnd();
    const matches = new Set(labels.filter((label) => normalizeDiscovery(label) === prefix));
    const [published] = matches;
    if (matches.size === 1 && published !== undefined) {
      return { category: prefix, publishedAs: published };
    }
  }
  throw validationError(
    'The category is absent from this release. Use oig_list_reference with topic categories to see this release’s values.',
    { reason: 'unknown_category' },
  );
}

/**
 * Explain a page without rows. A published release always has active rows, so an unfiltered
 * search reaches only the first two branches.
 */
function emptyPageNotice(
  rows: DiscoveryRows,
  offset: number,
  piiRedacted: boolean,
  filters: DiscoveryFilters,
): string {
  if (rows.visibleTotal > 0) {
    return `This page is empty because offset ${offset} is past the last of the ${rows.visibleTotal} visible rows. Restart at offset 0 or use a lower offset.`;
  }
  if (piiRedacted && rows.individualTotal > 0) {
    return `This page is empty because all ${rows.individualTotal} matching rows are individuals.`;
  }
  const applied = Object.entries(filters)
    .filter(([, value]) => value !== undefined)
    .map(([name]) => name);
  return `This page is empty because no active row matches every supplied filter (${applied.join(', ')}). Filters combine with AND, so remove or widen one of them.`;
}

/** Apply conjunctive filters and page over rows visible in the serving mode. */
export function searchExclusions(
  snapshot: SnapshotReader,
  input: SearchInput,
  piiRedacted: boolean,
  now = new Date(),
) {
  if (input.snapshot_id !== undefined && input.snapshot_id !== snapshot.metadata.snapshot_id) {
    throw validationError(
      'The snapshot_id does not match the current LEIE release. Restart at offset 0.',
      { reason: 'snapshot_changed' },
    );
  }
  if (
    input.excluded_from &&
    input.excluded_through &&
    input.excluded_from > input.excluded_through
  ) {
    throw validationError('The start of the exclusion date window comes after its end.', {
      reason: 'invalid_date_range',
    });
  }

  if (
    input.added_in !== undefined &&
    !snapshot.additions.some(({ month }) => month === input.added_in)
  ) {
    throw validationError(
      'The requested action month is outside this snapshot’s addition coverage.',
      {
        reason: 'addition_month_unavailable',
      },
    );
  }

  const resolvedCategory =
    input.category === undefined
      ? undefined
      : resolveCategory(snapshot, normalizeDiscovery(input.category));
  const filters: DiscoveryFilters = {
    added_in: input.added_in,
    state: input.state,
    category: resolvedCategory?.category,
    exclusion_type:
      input.exclusion_type === undefined ? undefined : normalizeDiscovery(input.exclusion_type),
    kind: input.kind,
    excluded_from: input.excluded_from,
    excluded_through: input.excluded_through,
  };
  if (
    filters.exclusion_type !== undefined &&
    !snapshot.exclusionTypes().some((code) => normalizeDiscovery(code) === filters.exclusion_type)
  ) {
    throw validationError(
      'The exclusion type is absent from this release. Use oig_list_reference with topic exclusion_types to see this release’s values.',
      { reason: 'unknown_exclusion_type' },
    );
  }

  const requestedLimit = input.limit ?? 25;
  const limit = Math.min(requestedLimit, 100);
  const offset = input.offset ?? 0;
  const rows = snapshot.search(filters, { offset, limit, includeIndividuals: !piiRedacted });
  const hasMore = offset + rows.active.length < rows.visibleTotal;
  const today = calendarDate(now);
  const exclusions = rows.active.map((row) => ({
    ...projectActive(row, piiRedacted, today),
    category_matched_in:
      filters.category === undefined
        ? []
        : columnNames.filter(
            (column) =>
              row[column] !== null && normalizeDiscovery(row[column]) === filters.category,
          ),
  }));

  const messages = [
    ...(resolvedCategory?.publishedAs === undefined
      ? []
      : [
          `Read category "${input.category}" as the published label "${resolvedCategory.publishedAs}", which OIG cuts at 20 characters.`,
        ]),
    ...(exclusions.length === 0 ? [emptyPageNotice(rows, offset, piiRedacted, filters)] : []),
    `Use oig_screen_name or oig_screen_identifier for screening. ${verifyCandidate} The LEIE omits CMS exclusions outside this OIG feed. See ${faqUrl}.`,
  ];
  if (piiRedacted)
    messages.push(
      'Individual exclusions contribute to the total and are withheld from discovery pages.',
    );
  if (requestedLimit > limit) messages.push('The requested limit was capped at 100.');
  if (hasMore) messages.push('Pass the returned snapshot_id with the next offset.');
  if (exclusions.some((row) => row.future_effective))
    messages.push('Some rows have a published effective date later than today.');
  if (exclusions.some((row) => row.waiver !== null))
    messages.push(`Verify published waiver restrictions at ${waiverUrl}.`);

  return {
    ...snapshotResponse(snapshot, piiRedacted, now),
    entities_total: rows.entityTotal,
    individuals_total: rows.individualTotal,
    offset,
    limit,
    has_more: hasMore,
    next_offset: hasMore ? offset + rows.active.length : null,
    exclusions,
    notice: messages.join(' '),
  };
}
