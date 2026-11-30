/** @fileoverview Strict fake OIG downloads containing invented test data. */
import { vi } from 'vitest';

const origin = 'https://oig.hhs.gov/exclusions';
const manifestUrl = `${origin}/leie-database-supplement-downloads/`;
export const activeUrl = `${origin}/downloadables/UPDATED.csv`;
const novemberUrl = `${origin}/downloadables/2026/2611rein.csv`;
const octoberUrl = `${origin}/downloadables/2026/2610rein.csv`;
const fields = [
  'LASTNAME',
  'FIRSTNAME',
  'MIDNAME',
  'BUSNAME',
  'GENERAL',
  'SPECIALTY',
  'UPIN',
  'NPI',
  'DOB',
  'ADDRESS',
  'CITY',
  'STATE',
  'ZIP',
  'EXCLTYPE',
  'EXCLDATE',
  'REINDATE',
  'WAIVERDATE',
  'WVRSTATE',
] as const;
type Row = Partial<Record<(typeof fields)[number], string>>;

export const address = '938 TEST MARKER STREET';
export const npi = '1234567893';
export const person = {
  LASTNAME: 'SYNTHWICK',
  FIRSTNAME: 'ROBOT',
  MIDNAME: 'TEST',
  UPIN: 'T12345',
  NPI: npi,
  DOB: '19800312',
  ADDRESS: address,
  CITY: 'SYNTH CITY',
  ZIP: '07001',
  EXCLDATE: '20240101',
} satisfies Row;

const defaultRow: Row = {
  GENERAL: 'Synthetic Care',
  SPECIALTY: 'Synthetic Care',
  STATE: 'WA',
  EXCLTYPE: '1128a1',
  EXCLDATE: '20260101',
};

export const activeRows = [
  person,
  person,
  { ...person, ADDRESS: '939 TEST MARKER STREET' },
  { LASTNAME: 'SYNTHWICK', FIRSTNAME: 'R', EXCLDATE: '20250101' },
  {
    BUSNAME: 'Synthetic Triangle, LLC',
    EXCLDATE: '20261101',
    EXCLTYPE: 'Uncataloged-Synthetic',
    WAIVERDATE: '20261103',
    WVRSTATE: 'WA',
  },
  { BUSNAME: 'Synthetic Square Inc', EXCLDATE: '20261001' },
  ...Array.from({ length: 12 }, (_, index) => ({
    LASTNAME: 'SYNTHFUZZ',
    FIRSTNAME: 'ROBOT',
    ADDRESS: `Fuzz marker ${index}`,
  })),
] satisfies Row[];

export function csv(rows: readonly Row[]): string {
  return [
    fields.join(','),
    ...rows.map((row) =>
      fields
        .map((field) => `"${(row[field] ?? defaultRow[field] ?? '').replaceAll('"', '""')}"`)
        .join(','),
    ),
  ].join('\r\n');
}

export function fakeLeie() {
  let active = csv(activeRows);
  let tag = '"active-1"';
  const date = 'Sun, 06 Dec 2026 00:00:00 GMT';
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, options) => {
    if (input === manifestUrl) {
      return new Response(`<h3>12-06-2026</h3><p>Last Update</p>
        <a href="${activeUrl}">11-2026 Updated LEIE Database</a>
        <li>10-2026 Reinstatements <a href="${octoberUrl}">CSV</a></li>
        <li>11-2026 Reinstatements <a href="${novemberUrl}">CSV</a></li>`);
    }
    const headers = new Headers(options?.headers);
    if (input === activeUrl) {
      if (headers.get('If-None-Match') === tag) return new Response(null, { status: 304 });
      return new Response(active, { headers: { etag: tag, 'last-modified': date } });
    }
    if (input === novemberUrl || input === octoberUrl) {
      if (headers.get('If-None-Match') === '"rein"') return new Response(null, { status: 304 });
      const rows =
        input === novemberUrl
          ? [{ ...person, REINDATE: '20261103' }]
          : [{ BUSNAME: 'Synthetic Former Hexagon', UPIN: 't00001', REINDATE: '20261003' }];
      return new Response(csv(rows), { headers: { etag: '"rein"' } });
    }
    throw new Error(`Unexpected synthetic download: ${String(input)}`);
  });
  vi.stubGlobal('fetch', fetch);
  return {
    fetch,
    replace(rows: readonly Row[]) {
      active = csv(rows);
      tag = '"active-2"';
    },
  };
}
