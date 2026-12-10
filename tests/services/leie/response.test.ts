/**
 * @fileoverview Freshness notices at the mid-month publication boundary.
 * @module tests/services/leie/response
 */
import { describe, expect, it } from 'vitest';
import {
  projectActive,
  projectReinstatements,
  snapshotResponse,
} from '../../../src/services/leie/response.js';
import { parseLeieCsv } from '../../../src/services/mirror/leie-csv.js';
import { address, csv, npi, person } from '../../helpers/synthetic-leie.js';

const edition = (listAsOf: string, lastOutcome: 'success' | 'failed' = 'success') => ({
  metadata: { list_as_of: listAsOf, actions_through: '2026-09-30', snapshot_id: 'synthetic' },
  refreshStatus: { last_outcome: lastOutcome },
});
const notice = (listAsOf: string, now: string, lastOutcome?: 'success' | 'failed') =>
  snapshotResponse(edition(listAsOf, lastOutcome), true, new Date(now)).freshness_notice;

it('applies the same privacy boundary to both kinds of imported reinstatement rows', async () => {
  const bytes = new TextEncoder().encode(
    csv([
      { ...person, REINDATE: '20261103' },
      {
        BUSNAME: 'Synthetic Entity',
        ADDRESS: address,
        CITY: 'SYNTH CITY',
        ZIP: '07001',
        REINDATE: '20261103',
      },
    ]),
  );
  const signal = new AbortController().signal;
  const redacted = await parseLeieCsv(bytes, { month: '2026-11', signal, redactPii: true });
  expect(redacted.rows).toMatchObject([
    { kind: 'individual', dob: null, address: null, city: null, zip: null, birth_year: 1980, npi },
    { kind: 'entity', dob: null, address: null, city: 'SYNTH CITY', zip: null },
  ]);

  const full = await parseLeieCsv(bytes, { month: '2026-11', signal, redactPii: false });
  expect(full.rows).toMatchObject([
    { dob: '1980-03-12', address, city: 'SYNTH CITY', zip: '07001' },
    { address, city: 'SYNTH CITY', zip: '07001' },
  ]);
  const projected = full.rows.map((row, row_id) =>
    projectActive({ ...row, row_id }, true, '2026-11-10'),
  );
  const url = 'https://oig.hhs.gov/exclusions/downloadables/2026/2611rein.csv';
  const reinstated = projectReinstatements(
    {
      supplements: [
        {
          month: '2026-11',
          url,
          digest: full.digest,
          raw_count: full.rawCount,
          row_count: full.rows.length,
          etag: null,
          last_modified: null,
        },
      ],
    },
    full.rows.map((row, row_id) => ({ ...row, row_id })),
    true,
  );
  expect(reinstated).toMatchObject([{ source_url: url }, { source_url: url }]);
  for (const rows of [projected, reinstated]) {
    expect(rows).toMatchObject([
      { kind: 'individual', birth_year: 1980, npi },
      { city: 'SYNTH CITY' },
    ]);
    for (const row of rows) {
      for (const field of ['dob', 'address', 'zip']) expect(row).not.toHaveProperty(field);
    }
    expect(rows[0]).not.toHaveProperty('city');
  }
});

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
