/**
 * @fileoverview Active LEIE discovery and snapshot-bound pagination.
 * @module services/leie/search-exclusions
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import type { DiscoveryFilters, SnapshotReader } from '../mirror/mirror-types.js';
import { faqUrl, verifyCandidate, waiverUrl } from './authority-reference.js';
import { categoryMatchedIn, resolveCategory, resolveExclusionType } from './discovery-filters.js';
import { calendarDate, emptyGroupNotice, projectActive, snapshotResponse } from './response.js';

/** Validated active discovery filters plus page selectors. */
export interface SearchInput extends DiscoveryFilters {
  group_by?: ('added_in' | 'exclusion_type')[] | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
  snapshot_id?: string | undefined;
}

/**
 * Explain a page without rows. A published release always has active rows, so an unfiltered
 * search reaches only the first two branches.
 */
function emptyPageNotice(
  rows: ReturnType<SnapshotReader['search']>,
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

  const additionMonth =
    input.added_in === undefined
      ? undefined
      : snapshot.additions.find(({ month }) => month === input.added_in);
  if (input.added_in !== undefined && additionMonth === undefined) {
    throw validationError(
      'The requested action month is outside this snapshot’s addition coverage.',
      {
        reason: 'addition_month_unavailable',
      },
    );
  }

  const resolvedCategory =
    input.category === undefined ? undefined : resolveCategory(snapshot, input.category, 'active');
  const resolvedExclusionType =
    input.exclusion_type === undefined
      ? undefined
      : resolveExclusionType(snapshot, input.exclusion_type, 'active');
  const filters: DiscoveryFilters = {
    added_in: input.added_in,
    state: input.state,
    category: resolvedCategory?.category,
    exclusion_type: resolvedExclusionType?.code,
    kind: input.kind,
    excluded_from: input.excluded_from,
    excluded_through: input.excluded_through,
  };
  const requestedLimit = input.limit ?? 25;
  const limit = Math.min(requestedLimit, 100);
  const offset = input.offset ?? 0;
  const rows = snapshot.search(filters, {
    offset,
    limit,
    includeIndividuals: !piiRedacted,
    groupBy: input.group_by,
  });
  const pageLength = rows.grouped?.groups.length ?? rows.active.length;
  const hasMore = offset + pageLength < (rows.grouped?.total ?? rows.visibleTotal);
  const today = calendarDate(now);
  const exclusions = rows.active.map((row) => ({
    ...projectActive(row, piiRedacted, today),
    category_matched_in: categoryMatchedIn(row, filters.category),
  }));

  const messages: string[] = [];
  if (resolvedExclusionType?.publishedAs !== undefined)
    messages.push(
      `Resolved the statutory citation to the published code "${resolvedExclusionType.publishedAs}".`,
    );
  if (resolvedCategory?.publishedAs !== undefined)
    messages.push(
      `Read category "${input.category}" as the published label "${resolvedCategory.publishedAs}", which OIG cuts at 20 characters.`,
    );
  if (pageLength === 0) {
    messages.push(
      rows.grouped
        ? emptyGroupNotice(rows.grouped.total, offset)
        : emptyPageNotice(rows, offset, piiRedacted, filters),
    );
  }
  messages.push(
    `Use oig_screen_name or oig_screen_identifier for screening. ${verifyCandidate} The LEIE omits CMS exclusions outside this OIG feed. See ${faqUrl}.`,
  );
  if (additionMonth !== undefined) {
    const label = additionMonth.row_count === 1 ? 'addition' : 'additions';
    messages.push(
      `OIG's ${additionMonth.month} file lists ${additionMonth.row_count} ${label} in all. Totals here count only active rows that still match an entry in that file. Rows since reinstated, removed, or corrected are not counted.`,
    );
  } else if (input.group_by?.includes('added_in')) {
    messages.push(
      "Groups by added_in count only active rows that still match a month's file. See addition_months in oig_list_reference topic mirror_status for each month's published count.",
    );
  }
  if (piiRedacted && !rows.grouped)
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
    next_offset: hasMore ? offset + pageLength : null,
    exclusions,
    ...(rows.grouped && { groups_total: rows.grouped.total, groups: rows.grouped.groups }),
    notice: messages.join(' '),
  };
}
