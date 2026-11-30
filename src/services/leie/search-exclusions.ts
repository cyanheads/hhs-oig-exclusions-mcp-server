/**
 * @fileoverview Active LEIE discovery and snapshot-bound pagination.
 * @module services/leie/search-exclusions
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { normalizeDiscovery } from '../mirror/mirror-schema.js';
import type { DiscoveryFilters, SnapshotReader } from '../mirror/mirror-types.js';
import { faqUrl, verifyCandidate, waiverUrl } from './authority-reference.js';
import { calendarDate, projectActive, snapshotResponse } from './response.js';

/** Validated active discovery filters plus page selectors. */
export interface SearchInput extends DiscoveryFilters {
  limit?: number | undefined;
  offset?: number | undefined;
  snapshot_id?: string | undefined;
}

const columnNames = ['general', 'specialty'] as const;

/** Apply conjunctive filters and page over rows visible in the serving mode. */
export function searchExclusions(
  snapshot: SnapshotReader,
  input: SearchInput,
  piiRedacted: boolean,
  now = new Date(),
) {
  if (input.snapshot_id !== undefined && input.snapshot_id !== snapshot.metadata.snapshot_id) {
    throw validationError('The LEIE release changed. Restart at offset 0.', {
      reason: 'snapshot_changed',
    });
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

  const filters: DiscoveryFilters = {
    state: input.state?.trim().toUpperCase(),
    category: input.category === undefined ? undefined : normalizeDiscovery(input.category),
    exclusion_type:
      input.exclusion_type === undefined ? undefined : normalizeDiscovery(input.exclusion_type),
    kind: input.kind,
    excluded_from: input.excluded_from,
    excluded_through: input.excluded_through,
  };
  if (
    filters.category !== undefined &&
    !snapshot.categories().some(({ label }) => normalizeDiscovery(label) === filters.category)
  ) {
    throw validationError(
      'The category is absent from this release. Use oig_list_reference with topic categories to see this release’s values.',
      { reason: 'unknown_category' },
    );
  }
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
