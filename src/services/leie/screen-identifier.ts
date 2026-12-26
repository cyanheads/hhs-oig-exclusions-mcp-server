/**
 * @fileoverview Exact, batched LEIE identifier screening.
 * @module services/leie/screen-identifier
 */

import type { IdentifierType, SnapshotReader } from '../mirror/mirror-types.js';
import { normalizeIdentifier, validIdentifier } from './identifier.js';
import {
  calendarDate,
  projectActive,
  projectReinstatements,
  reinstatementCoverage,
  screeningNotice,
  snapshotResponse,
} from './response.js';

/** Structurally valid identifier batch. Value validation is per item. */
export interface IdentifierScreenInput {
  identifiers: readonly { type: IdentifierType; value: string; index?: number | undefined }[];
}

const batchSize = 100;
const invalidGuidance: Record<IdentifierType, string> = {
  npi: 'Supply a 10-digit NPI with a valid CMS check digit.',
  upin: 'Supply a UPIN with five or six ASCII letters or digits. All-zero values are absent.',
  exclusion_id: 'Supply a previously returned 16-character hexadecimal exclusion ID.',
};

/** Screen the supported batch in input order using an already-pinned read transaction. */
export function screenIdentifier(
  snapshot: SnapshotReader,
  input: IdentifierScreenInput,
  piiRedacted: boolean,
  now = new Date(),
) {
  const today = calendarDate(now);
  const results = input.identifiers.slice(0, batchSize).map(({ type, value, index }, position) => {
    const identifier = normalizeIdentifier(type, value);
    const base = { index: index ?? position, identifier, type };
    if (!validIdentifier(type, identifier)) {
      return {
        ...base,
        status: 'invalid' as const,
        exclusions: [],
        reinstated: [],
        guidance: invalidGuidance[type],
      };
    }
    const rows = snapshot.byIdentifier(type, identifier);
    const exclusions = rows.active.map((row) => projectActive(row, piiRedacted, today));
    const reinstated = projectReinstatements(snapshot, rows.reinstatements, piiRedacted);
    const status = exclusions.length
      ? ('listed' as const)
      : reinstated.length
        ? ('reinstated' as const)
        : ('not_found' as const);
    const notice = screeningNotice(
      snapshot.metadata.list_as_of,
      exclusions,
      reinstated,
      type === 'npi' || type === 'upin' ? { identifierType: type } : undefined,
    );
    const guidance =
      status === 'not_found' && type === 'exclusion_id'
        ? `Rescreen the name with oig_screen_name. A profile correction or an expired reinstatement supplement can make a held ID disappear. ${notice}`
        : notice;
    return { ...base, status, exclusions, reinstated, guidance };
  });

  return {
    ...snapshotResponse(snapshot, piiRedacted, now),
    reinstatement_coverage: reinstatementCoverage(snapshot.supplements),
    results,
    deferred: input.identifiers
      .slice(batchSize)
      .map((item, position) => ({ ...item, index: item.index ?? position + batchSize })),
  };
}
