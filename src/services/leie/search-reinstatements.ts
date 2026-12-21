/** @fileoverview Discovery and snapshot-bound pagination over retained reinstatement supplements. */
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import type { ReinstatementFilters, SnapshotReader } from '../mirror/mirror-types.js';
import { downloadsUrl, verifyCandidate } from './authority-reference.js';
import { categoryMatchedIn, resolveCategory, resolveExclusionType } from './discovery-filters.js';
import { emptyGroupNotice, projectReinstatements, snapshotResponse } from './response.js';

interface SearchInput extends ReinstatementFilters {
  group_by?: ('supplement_month' | 'exclusion_type')[] | undefined;
  limit: number;
  offset: number;
  snapshot_id?: string | undefined;
}

/** Filter and page historical reinstatement evidence in one committed edition. */
export function searchReinstatements(
  snapshot: SnapshotReader,
  input: SearchInput,
  piiRedacted: boolean,
  now = new Date(),
) {
  const { offset, limit: requestedLimit, snapshot_id, group_by, ...filters } = input;
  if (snapshot_id !== undefined && snapshot_id !== snapshot.metadata.snapshot_id) {
    throw validationError(
      'The snapshot_id does not match the current LEIE release. Restart at offset 0.',
      {
        reason: 'snapshot_changed',
      },
    );
  }
  const { reinstated_from, reinstated_through, supplement_month } = filters;
  if (reinstated_from && reinstated_through && reinstated_from > reinstated_through) {
    throw validationError('The start of the reinstatement date window comes after its end.', {
      reason: 'invalid_date_range',
    });
  }
  if (
    supplement_month !== undefined &&
    !snapshot.supplements.some(({ month }) => month === supplement_month)
  ) {
    throw validationError(
      'The requested month is outside this snapshot’s reinstatement supplement coverage.',
      {
        reason: 'supplement_month_unavailable',
      },
    );
  }
  const category =
    filters.category === undefined
      ? undefined
      : resolveCategory(snapshot, filters.category, 'reinstatements');
  const exclusionType =
    filters.exclusion_type === undefined
      ? undefined
      : resolveExclusionType(snapshot, filters.exclusion_type, 'reinstatements');
  const limit = Math.min(requestedLimit, 100);
  const { rows, entityTotal, individualTotal, visibleTotal, grouped } =
    snapshot.searchReinstatements(
      { ...filters, category: category?.category, exclusion_type: exclusionType?.code },
      { offset, limit, includeIndividuals: !piiRedacted, groupBy: group_by },
    );
  const pageLength = grouped?.groups.length ?? rows.length;
  const hasMore = offset + pageLength < (grouped?.total ?? visibleTotal);
  const messages = [
    `Results cover the retained OIG reinstatement supplements. Check mirror_status supplement_months for coverage. Verify identity and current eligibility with OIG. ${verifyCandidate} See ${downloadsUrl}.`,
  ];
  if (category?.publishedAs !== undefined)
    messages.push(
      `Read the category as the published label "${category.publishedAs}", which OIG cuts at 20 characters.`,
    );
  if (exclusionType?.publishedAs !== undefined)
    messages.push(
      `Resolved the statutory citation to the published code "${exclusionType.publishedAs}".`,
    );
  if (pageLength === 0) {
    if (grouped) {
      messages.push(emptyGroupNotice(grouped.total, offset));
    } else if (visibleTotal > 0)
      messages.push(
        `Offset ${offset} is past the last of ${visibleTotal} visible rows. Restart at offset 0 or use a lower offset.`,
      );
    else if (individualTotal > 0)
      messages.push(
        'All matching reinstatements are individuals and are withheld from discovery pages.',
      );
    else messages.push('No retained reinstatement rows match every supplied filter.');
  }
  if (piiRedacted && !grouped)
    messages.push(
      'Individual reinstatements contribute to the total and are withheld from discovery pages.',
    );
  if (requestedLimit > limit) messages.push('The requested limit was capped at 100.');
  if (hasMore) messages.push('Pass the returned snapshot_id with the next offset.');

  return {
    ...snapshotResponse(snapshot, piiRedacted, now),
    entities_total: entityTotal,
    individuals_total: individualTotal,
    offset,
    limit,
    has_more: hasMore,
    next_offset: hasMore ? offset + pageLength : null,
    reinstatements: projectReinstatements(snapshot, rows, piiRedacted, (row) => ({
      category_matched_in: categoryMatchedIn(row, category?.category),
    })),
    ...(grouped && { groups_total: grouped.total, groups: grouped.groups }),
    notice: messages.join(' '),
  };
}
