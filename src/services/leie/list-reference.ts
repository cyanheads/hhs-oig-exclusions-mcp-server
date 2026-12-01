/**
 * @fileoverview Reference topics for authority interpretation, verification, and mirror coverage.
 * @module services/leie/list-reference
 */

import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { normalizeDiscovery } from '../mirror/mirror-schema.js';
import type { Dataset, RefreshStatus, SnapshotReader } from '../mirror/mirror-types.js';
import {
  activeUrl,
  advisoryUrl,
  authorityCatalog,
  downloadsUrl,
  exclusionType,
  faqUrl,
  quickTipsUrl,
  verificationUrl,
  waiverUrl,
} from './authority-reference.js';
import { snapshotResponse } from './response.js';

/** Reference topics selectable in oig_list_reference. */
export type ReferenceTopic =
  | 'exclusion_types'
  | 'categories'
  | 'reinstatement_and_waiver'
  | 'screening_guidance'
  | 'mirror_status';

const reinstatementAndWaiver = {
  reinstatement:
    'OIG removes reinstated parties from the active list. Supplement rows give the effective reinstatement date separately from the month of publication. The mirror holds the supplements linked from the downloads page. Verify identity and current eligibility with OIG.',
  waiver:
    'A waiver applies only within the scope of the published waiver. An exclusion remains in force outside the stated location, program, or service limits. The LEIE row can contain a waiver date, state, or both. Consult the waiver notice for its full scope.',
  source_urls: [downloadsUrl, faqUrl, waiverUrl, verificationUrl],
};

const screeningGuidance = {
  verification:
    'Verify any candidate in the OIG Online Searchable Database with an SSN for an individual or an EIN for an entity. Keep SSNs and EINs out of tool calls. A candidate or empty result cannot establish identity or clearance.',
  cadence:
    'Screen against the LEIE monthly. OIG generally publishes a list reflecting the previous month’s actions by the middle of the following month.',
  names:
    'Screen nicknames and former names separately. OIG may only have the name known at exclusion.',
  coverage:
    'The LEIE covers exclusions published by OIG. CMS exclusions outside this feed, state Medicaid exclusion lists, and SAM exclusions are outside this mirror’s coverage.',
  source_urls: [verificationUrl, quickTipsUrl, faqUrl, advisoryUrl],
};

function refreshDetails(status?: RefreshStatus) {
  return {
    ...(status?.last_attempt_at && { last_attempt_at: status.last_attempt_at }),
    ...(status?.last_success_at && { last_success_at: status.last_success_at }),
    ...(status?.last_outcome && { last_outcome: status.last_outcome }),
    ...(status?.last_failure_reason && { last_failure_reason: status.last_failure_reason }),
  };
}

function requireSnapshot(snapshot: SnapshotReader | undefined): SnapshotReader {
  if (snapshot) return snapshot;
  throw serviceUnavailable(
    'The first LEIE import is incomplete. Check oig_list_reference with topic mirror_status and retry after initialization.',
    { reason: 'mirror_not_ready' },
  );
}

/** Return the selected reference topic, attaching only committed coverage metadata. */
export function listReference(
  {
    topic,
    category_prefix,
    category_query,
    dataset = 'active',
  }: {
    topic: ReferenceTopic;
    category_prefix?: string | undefined;
    category_query?: string | undefined;
    dataset?: Dataset | undefined;
  },
  snapshot: SnapshotReader | undefined,
  piiRedacted: boolean,
  now = new Date(),
  coldRefreshStatus?: RefreshStatus,
) {
  const metadata = snapshot
    ? snapshotResponse(snapshot, piiRedacted, now)
    : { pii_redacted: piiRedacted };
  switch (topic) {
    case 'exclusion_types':
      return {
        ...metadata,
        topic,
        exclusion_types:
          dataset === 'reinstatements'
            ? requireSnapshot(snapshot)
                .exclusionTypes(dataset)
                .map((code) => exclusionType(code))
            : authorityCatalog(snapshot?.exclusionTypes() ?? []),
      };
    case 'categories': {
      const published = requireSnapshot(snapshot).categories(dataset);
      const prefix = normalizeDiscovery(category_prefix ?? '');
      const query = normalizeDiscovery(category_query ?? '');
      if (!prefix && !query) return { ...metadata, topic, categories: published };
      const categories = published.filter(({ label }) => {
        const key = normalizeDiscovery(label);
        return key.startsWith(prefix) && key.includes(query);
      });
      if (categories.length > 0) return { ...metadata, topic, categories };
      const filters = [
        ...(prefix ? [`category_prefix ${JSON.stringify(category_prefix?.trim())}`] : []),
        ...(query ? [`category_query ${JSON.stringify(category_query?.trim())}`] : []),
      ];
      return {
        ...metadata,
        topic,
        categories,
        notice: `No category labels matched the supplied filters (${filters.join(', ')}). Broaden or omit the filters to review available labels.`,
      };
    }
    case 'reinstatement_and_waiver':
      return {
        ...metadata,
        topic,
        reinstatement_and_waiver: {
          ...reinstatementAndWaiver,
          ...(snapshot && {
            supplement_months: snapshot.supplements.map(({ month, url }) => ({ month, url })),
          }),
        },
      };
    case 'screening_guidance':
      return { ...metadata, topic, screening_guidance: screeningGuidance };
    case 'mirror_status':
      return {
        ...metadata,
        topic,
        mirror_status: {
          ready: snapshot !== undefined,
          publication_cadence: 'Monthly, generally by the middle of the following month',
          source_urls: [downloadsUrl, activeUrl, faqUrl],
          ...refreshDetails(snapshot?.refreshStatus ?? coldRefreshStatus),
          ...(snapshot && {
            active_raw_count: snapshot.metadata.active_raw_count,
            active_row_count: snapshot.metadata.active_row_count,
            reinstatement_row_count: snapshot.metadata.reinstatement_row_count,
            addition_months: snapshot.additions.map(({ month, url, row_count }) => ({
              month,
              url,
              row_count,
            })),
            supplement_months: snapshot.supplements.map(({ month, url, row_count }) => ({
              month,
              url,
              row_count,
            })),
          }),
        },
      };
  }
}
