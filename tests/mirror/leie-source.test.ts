/** @fileoverview Synthetic cases for the LEIE release manifest and CSV contracts. */
import { describe, expect, it } from 'vitest';
import { parseLeieCsv } from '../../src/services/mirror/leie-csv.js';
import { parseManifest } from '../../src/services/mirror/leie-source.js';
import { csv } from '../helpers/synthetic-leie.js';

const activePath = '/exclusions/downloadables/UPDATED.csv';
const februaryPath = '/exclusions/downloadables/2024/2402rein.csv';
const decemberPath = '/exclusions/downloadables/2023/2312rein.csv';
const banner = '<h3>03-06-2024</h3><p>Last Update</p>';
const activeLink = `<a href="${activePath}">02-2024 Updated LEIE Database</a>`;
const february = `<li>02-2024 Reinstatements <a href="${februaryPath}">Download</a></li>`;
const december = `<li>12-2023 Reinstatements <a href="https://oig.hhs.gov${decemberPath}">Download</a></li>`;
const manifest = banner + activeLink + february + december;

describe('LEIE edition manifest', () => {
  it('recognizes sparse releases and sorts the stated months across years', () => {
    expect(parseManifest(manifest)).toEqual({
      additions: [],
      releaseDate: '2024-03-06',
      actionsThrough: '2024-02-29',
      months: [
        { month: '2023-12', url: `https://oig.hhs.gov${decemberPath}` },
        { month: '2024-02', url: `https://oig.hhs.gov${februaryPath}` },
      ],
    });
  });

  it.each([
    ['missing latest action month', banner + activeLink + december],
    ['duplicate months', manifest + february],
    [
      'future supplement',
      manifest +
        december
          .replace('12-2023', '03-2024')
          .replace(decemberPath, '/exclusions/downloadables/2024/2403rein.csv'),
    ],
    ['duplicate edition banner', manifest + banner],
    ['impossible release date', manifest.replace('03-06-2024', '02-30-2024')],
    ['conflicting action month', manifest.replace('02-2024 Updated', '01-2024 Updated')],
    [
      'URL and month disagreement',
      manifest.replace(februaryPath, '/exclusions/downloadables/2024/2401rein.csv'),
    ],
    ['foreign host', manifest.replace(februaryPath, `https://example.test${februaryPath}`)],
    ['query parameters', manifest.replace(februaryPath, `${februaryPath}?edition=1`)],
  ])('rejects %s', (_reason, html) => {
    expect(() => parseManifest(html)).toThrow(
      expect.objectContaining({ reason: 'invalid_manifest' }),
    );
  });
});

const encode = (text: string) => new TextEncoder().encode(text);
const options = { redactPii: false, signal: new AbortController().signal };

describe('LEIE CSV', () => {
  it('keeps quoted fields, raw labels, sparse values and canonical ZIPs', async () => {
    const input = csv([
      {
        BUSNAME: 'Synthetic "Compass", LLC',
        ADDRESS: 'ONE TEST LINE\r\nANOTHER TEST LINE',
        CITY: 'TEST BAY',
        STATE: 'PR',
        ZIP: '123',
        EXCLTYPE: 'Unknown-Synthetic',
        NPI: '0000000000',
        UPIN: '000000',
        DOB: '00000000',
        WAIVERDATE: '00000000',
        WVRSTATE: 'XX',
      },
      { LASTNAME: 'SYNTHONLY', STATE: 'XX', ZIP: '00000', SPECIALTY: '' },
    ]);
    const result = await parseLeieCsv(encode(`\uFEFF${input}`), options);
    expect(result.rawCount).toBe(2);
    expect(result.rows).toMatchObject([
      {
        address: 'ONE TEST LINE\r\nANOTHER TEST LINE',
        birth_year: null,
        business_name: 'Synthetic "Compass", LLC',
        city: 'TEST BAY',
        dob: null,
        exclusion_type: 'Unknown-Synthetic',
        kind: 'entity',
        npi: null,
        state: 'PR',
        upin: null,
        waiver_date: null,
        waiver_state: null,
        zip: '00123',
      },
      {
        first_name: null,
        kind: 'individual',
        last_name: 'SYNTHONLY',
        specialty: null,
        state: null,
        zip: null,
      },
    ]);
  });

  it.each([
    ['empty active list', csv([])],
    [
      'reordered header',
      csv([{ LASTNAME: 'SYNTH' }]).replace('LASTNAME,FIRSTNAME', 'FIRSTNAME,LASTNAME'),
    ],
    ['missing kind', csv([{}])],
    ['ambiguous kind', csv([{ LASTNAME: 'SYNTH', BUSNAME: 'Synthetic Compass' }])],
    ['missing general classification', csv([{ LASTNAME: 'SYNTH', GENERAL: '' }])],
    ['missing exclusion code', csv([{ LASTNAME: 'SYNTH', EXCLTYPE: '' }])],
    ['impossible date', csv([{ LASTNAME: 'SYNTH', EXCLDATE: '20260229' }])],
    ['reinstatement date on active row', csv([{ LASTNAME: 'SYNTH', REINDATE: '20261103' }])],
    ['broken quotes', `${csv([])}\r\n"unfinished`],
  ])('rejects %s', async (_reason, input) => {
    await expect(parseLeieCsv(encode(input), options)).rejects.toMatchObject({
      reason: 'invalid_csv',
    });
  });

  it('accepts an empty supplement but requires an actual date on every supplement row', async () => {
    const supplement = { ...options, month: '2026-11' };
    await expect(parseLeieCsv(encode(csv([])), supplement)).resolves.toMatchObject({
      rows: [],
      rawCount: 0,
    });
    await expect(
      parseLeieCsv(encode(csv([{ LASTNAME: 'SYNTH', REINDATE: '00000000' }])), supplement),
    ).rejects.toMatchObject({ reason: 'invalid_csv' });
  });
});
it('recognizes the linked exclusion supplement separately from the reinstatement month', () => {
  const html = `<h3>12-06-2026</h3><p>Last Update</p>
    <a href="/exclusions/downloadables/UPDATED.csv">11-2026 Updated LEIE Database</a>
    <li>11-2026 Reinstatements <a href="/exclusions/downloadables/2026/2611rein.csv">CSV</a></li>
    <li>11-2026 Exclusions <a href="/exclusions/downloadables/2026/2611excl.csv">CSV</a></li>`;
  expect(parseManifest(html)).toMatchObject({
    additions: [
      { month: '2026-11', url: 'https://oig.hhs.gov/exclusions/downloadables/2026/2611excl.csv' },
    ],
  });
});
