/**
 * @fileoverview Freshness notices at the mid-month publication boundary.
 * @module tests/services/leie/response
 */
import { describe, expect, it } from 'vitest';
import { snapshotResponse } from '../../../src/services/leie/response.js';

const edition = (listAsOf: string, lastOutcome: 'success' | 'failed' = 'success') => ({
  metadata: { list_as_of: listAsOf, actions_through: '2026-09-30', snapshot_id: 'synthetic' },
  refreshStatus: { last_outcome: lastOutcome },
});
const notice = (listAsOf: string, now: string, lastOutcome?: 'success' | 'failed') =>
  snapshotResponse(edition(listAsOf, lastOutcome), true, new Date(now)).freshness_notice;

describe('snapshotResponse freshness', () => {
  it('treats the previous month’s edition as current through the 15th', () => {
    expect(notice('2026-10-09', '2026-11-15T23:59:59Z')).toBeUndefined();
  });

  it('marks the previous month’s edition overdue from the 16th', () => {
    expect(notice('2026-10-09', '2026-11-16T00:00:00Z')).toMatch(
      /expected monthly publication window has passed/,
    );
    expect(notice('2026-11-10', '2026-11-16T00:00:00Z')).toBeUndefined();
  });

  it('reports a failed refresh ahead of the publication window', () => {
    expect(notice('2026-11-10', '2026-11-20T00:00:00Z', 'failed')).toMatch(
      /latest mirror refresh attempt failed/,
    );
  });
});
