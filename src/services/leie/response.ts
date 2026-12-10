/**
 * @fileoverview Explicit response projections shared by all LEIE tools.
 * @module services/leie/response
 */

import type {
  ActiveRow,
  RefreshStatus,
  ReinstatementRow,
  SnapshotMetadata,
  SnapshotReader,
} from '../mirror/mirror-types.js';
import {
  downloadsUrl,
  exclusionType,
  faqUrl,
  verificationUrl,
  verifyCandidate,
  waiverUrl,
} from './authority-reference.js';

/** Date of this operation, in UTC, for effective-date comparisons. */
export function calendarDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Explain an empty group page using the total before pagination. */
export function emptyGroupNotice(total: number, offset: number): string {
  return total === 0
    ? 'No groups match every supplied filter.'
    : `Offset ${offset} is past the last of the ${total} matching groups. Restart at offset 0 or use a lower offset.`;
}

/**
 * Version and freshness read from the same transaction as the result rows. From the 16th, a
 * snapshot not published that month is overdue: OIG's Exclusions FAQs say the LEIE is generally
 * updated by the middle of each month (its Quick Tips page says the 10th; the later bound avoids
 * false alarms).
 */
export function snapshotResponse(
  snapshot: {
    metadata: Pick<SnapshotMetadata, 'list_as_of' | 'actions_through' | 'snapshot_id'>;
    refreshStatus: Pick<RefreshStatus, 'last_outcome'>;
  },
  piiRedacted: boolean,
  now: Date,
) {
  const { list_as_of, actions_through, snapshot_id } = snapshot.metadata;
  const currentMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const expected =
    now.getUTCDate() >= 16
      ? currentMonth
      : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const overdue = list_as_of.slice(0, 7) < calendarDate(expected).slice(0, 7);
  const failed = snapshot.refreshStatus.last_outcome === 'failed';
  const freshnessNotice = failed
    ? 'The latest mirror refresh attempt failed. Results use the last completed LEIE snapshot.'
    : overdue
      ? 'The expected monthly publication window has passed. Results use the last completed LEIE snapshot.'
      : undefined;

  return {
    list_as_of,
    actions_through,
    snapshot_id,
    pii_redacted: piiRedacted,
    ...(freshnessNotice && { freshness_notice: freshnessNotice }),
  };
}

function rowIdentity(row: ActiveRow) {
  return {
    exclusion_id: row.exclusion_id,
    name:
      row.kind === 'entity'
        ? (row.business_name ?? '')
        : [row.first_name, row.middle_name, row.last_name].filter(Boolean).join(' '),
    kind: row.kind,
    exclusion_type: exclusionType(row.exclusion_type, row.exclusion_date),
    exclusion_date: row.exclusion_date,
  };
}

function rowProfile(row: ActiveRow, piiRedacted: boolean) {
  return {
    general: row.general,
    ...(row.specialty && { specialty: row.specialty }),
    ...(row.npi && { npi: row.npi }),
    ...(row.upin && { upin: row.upin }),
    ...(row.birth_year !== null && { birth_year: row.birth_year }),
    ...(row.state && { state: row.state }),
    ...(row.city && (!piiRedacted || row.kind === 'entity') && { city: row.city }),
    ...(!piiRedacted && {
      ...(row.dob && { dob: row.dob }),
      ...(row.address && { address: row.address }),
      ...(row.zip && { zip: row.zip }),
    }),
  };
}

/** An active candidate with fields explicitly selected for the serving mode. */
export function projectActive(row: ActiveRow, piiRedacted: boolean, today: string) {
  const waiver =
    row.waiver_date || row.waiver_state
      ? {
          ...(row.waiver_date && { date: row.waiver_date }),
          ...(row.waiver_state && { state: row.waiver_state }),
        }
      : null;
  return {
    ...rowIdentity(row),
    ...(row.added_in && { added_in: row.added_in }),
    ...rowProfile(row, piiRedacted),
    waiver,
    future_effective: row.exclusion_date > today,
  };
}

/** Evidence from one reinstatement supplement. */
function projectReinstatement(row: ReinstatementRow, sourceUrl: string, piiRedacted: boolean) {
  return {
    ...rowIdentity(row),
    ...rowProfile(row, piiRedacted),
    reinstatement_date: row.reinstatement_date,
    supplement_month: row.supplement_month,
    source_url: sourceUrl,
  };
}

/** Project the separate reinstatement evidence and cite each retained supplement. */
export function projectReinstatements(
  snapshot: Pick<SnapshotReader, 'supplements'>,
  rows: readonly ReinstatementRow[],
  piiRedacted: boolean,
): ReturnType<typeof projectReinstatement>[];
export function projectReinstatements<Fields extends object>(
  snapshot: Pick<SnapshotReader, 'supplements'>,
  rows: readonly ReinstatementRow[],
  piiRedacted: boolean,
  fields: (row: ReinstatementRow) => Fields,
): (ReturnType<typeof projectReinstatement> & Fields)[];
export function projectReinstatements<Fields extends object>(
  snapshot: Pick<SnapshotReader, 'supplements'>,
  rows: readonly ReinstatementRow[],
  piiRedacted: boolean,
  fields?: (row: ReinstatementRow) => Fields,
) {
  if (rows.length === 0) return [];
  const supplementUrls = new Map(snapshot.supplements.map(({ month, url }) => [month, url]));
  return rows.map((row) => {
    const url = supplementUrls.get(row.supplement_month);
    if (!url) throw new Error('Reinstatement has no committed supplement.');
    return { ...projectReinstatement(row, url, piiRedacted), ...fields?.(row) };
  });
}

/** Guidance for screen results based on the evidence actually returned. */
export function screeningNotice(
  listAsOf: string,
  active: readonly ReturnType<typeof projectActive>[],
  reinstated: readonly ReturnType<typeof projectReinstatement>[],
  activeTotal = active.length,
): string {
  const messages = [
    activeTotal
      ? `Active-list candidates matched the LEIE snapshot dated ${listAsOf}. ${verifyCandidate}`
      : `No active-list candidates matched the LEIE snapshot dated ${listAsOf}. This result does not establish clearance. Screen nicknames and former names separately and consult the OIG Online Searchable Database at ${verificationUrl}. The LEIE omits CMS exclusions outside this OIG feed. See ${faqUrl}.`,
  ];
  if (active.some((row) => row.future_effective)) {
    messages.push(
      'Some candidates have an exclusion date later than today. The date is the effective date published by OIG.',
    );
  }
  if (active.some((row) => row.waiver !== null)) {
    messages.push(
      `The waiver fields reflect the published record. Verify program, service and location restrictions at ${waiverUrl}.`,
    );
  }
  if (reinstated.length) {
    messages.push(
      `Reinstatement dates and supplement months are shown separately. Check identity and current eligibility with OIG. See ${downloadsUrl}.`,
    );
  }
  return messages.join(' ');
}
