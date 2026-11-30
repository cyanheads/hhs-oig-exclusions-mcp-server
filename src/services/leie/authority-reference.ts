/**
 * @fileoverview Authority interpretations and official LEIE guidance.
 * @module services/leie/authority-reference
 */

export const downloadsUrl = 'https://oig.hhs.gov/exclusions/leie-database-supplement-downloads/';
export const activeUrl = 'https://oig.hhs.gov/exclusions/downloadables/UPDATED.csv';
export const verificationUrl = 'https://exclusions.oig.hhs.gov/';
export const waiverUrl = 'https://oig.hhs.gov/exclusions/waivers/';
export const faqUrl = 'https://oig.hhs.gov/faqs/exclusions-faq/';
export const quickTipsUrl = 'https://oig.hhs.gov/exclusions/leie-quick-tips-instructions/';
export const advisoryUrl =
  'https://oig.hhs.gov/exclusions/special-advisory-bulletin-and-other-guidance/the-effect-of-exclusion-from-participation-in-federal-health-care-programs/';

const authoritiesUrl =
  'https://oig.hhs.gov/exclusions/background-information-exclusion-authorities/';
const minimumFive = 'Minimum 5 years';
const baselineThree = 'Baseline 3 years';
const minimumOne = 'Minimum 1 year';
const noMinimum = 'No statutory minimum';
const stateScope = 'Medicare and state health care programs';
const federalScope =
  'Federal health care programs except the Federal Employees Health Benefits Program';
/**
 * Balanced Budget Act of 1997 §4331(c) extended §1128 exclusions to all Federal health care
 * programs, effective on enactment, August 5, 1997 (§4331(f)(2)). Before then a §1128 exclusion
 * covered Medicare and the State health care programs of 42 U.S.C. 1320a-7(h); CHIP joined that
 * definition through the same Act (§4901(b)(2)).
 */
const federalScopeFrom = '1997-08-05';
const priorScope =
  'Medicare, Medicaid, and the Maternal and Child Health Services and Social Services block grants';

const documentedAuthorities = [
  ['1128a1', '1128(a)(1)', 'Conviction of program-related crimes', minimumFive],
  ['1128a2', '1128(a)(2)', 'Conviction relating to patient abuse or neglect', minimumFive],
  ['1128a3', '1128(a)(3)', 'Felony conviction relating to health care fraud', minimumFive],
  ['1128a4', '1128(a)(4)', 'Felony conviction relating to a controlled substance', minimumFive],
  [
    '1128b1',
    '1128(b)(1)',
    'Misdemeanor conviction relating to health care fraud or fraud in non-health-care programs',
    baselineThree,
  ],
  [
    '1128b2',
    '1128(b)(2)',
    'Conviction relating to obstruction of an investigation or audit',
    baselineThree,
  ],
  [
    '1128b3',
    '1128(b)(3)',
    'Misdemeanor conviction relating to a controlled substance',
    baselineThree,
  ],
  [
    '1128b4',
    '1128(b)(4)',
    'License revocation, suspension, or surrender',
    'Period imposed by the state licensing authority',
  ],
  [
    '1128b5',
    '1128(b)(5)',
    'Exclusion or suspension under a federal or state health care program',
    "At least the program's exclusion or suspension period",
  ],
  [
    '1128b6',
    '1128(b)(6)',
    'Excessive charges, unnecessary or substandard services, or HMO failure to furnish necessary services',
    minimumOne,
  ],
  ['1128b7', '1128(b)(7)', 'Fraud, kickbacks, and other prohibited activities', noMinimum],
  [
    '1128b8',
    '1128(b)(8)',
    'Entities controlled by a sanctioned individual',
    "Same as the individual's exclusion",
  ],
  ['1128b11', '1128(b)(11)', 'Failure to supply payment information', noMinimum],
  ['1128b12', '1128(b)(12)', 'Failure to grant immediate access', noMinimum],
  [
    '1128b14',
    '1128(b)(14)',
    'Default on health education loan or scholarship obligations',
    'Until the default or obligation is resolved',
  ],
  [
    '1128b15',
    '1128(b)(15)',
    'Individuals controlling a sanctioned entity',
    "Same as the entity's exclusion",
  ],
  ['1128b16', '1128(b)(16)', 'False statement or misrepresentation of material fact', noMinimum],
  [
    '1156',
    '1156',
    'Failure to provide medically necessary care of professional standard',
    minimumOne,
  ],
] as const;

/** Published authority information, with provenance for every interpretation. */
export interface ExclusionType {
  code: string;
  description?: string;
  scope?: string;
  source_url: string;
  status: 'documented' | 'interpreted' | 'unknown';
  statute?: string;
  statutory_period?: string;
}

const interpretedAuthorities: ExclusionType[] = [
  {
    code: '1128Aa',
    statute: '1128A(a)',
    description: 'Civil monetary penalties proceeding with possible exclusion',
    status: 'interpreted',
    source_url: 'https://www.govinfo.gov/link/uscode/42/1320a-7a',
  },
  {
    code: '1160',
    statute: '1160',
    description: 'Historical quality-of-care authority later recodified',
    status: 'interpreted',
    source_url: 'https://www.govinfo.gov/content/pkg/STATUTE-96/pdf/STATUTE-96-Pg324.pdf',
  },
  {
    code: 'BRCH CIA',
    description: 'Breach of a Corporate Integrity Agreement or Integrity Agreement',
    statutory_period: 'Specified in the action notice',
    scope: 'See the action notice',
    status: 'interpreted',
    source_url: 'https://oig.hhs.gov/fraud/enforcement/about/',
  },
  {
    code: 'BRCH SA',
    description: 'Breach of a settlement agreement',
    status: 'interpreted',
    source_url: 'https://oig.hhs.gov/fraud/enforcement/',
  },
];

const catalog = [
  ...documentedAuthorities.map(
    ([code, statute, description, statutory_period]): ExclusionType => ({
      code,
      statute,
      description,
      statutory_period,
      status: 'documented',
      source_url: authoritiesUrl,
      scope:
        code === '1156'
          ? stateScope
          : `From ${federalScopeFrom}: ${federalScope}. Before ${federalScopeFrom}: ${priorScope}.`,
    }),
  ),
  ...interpretedAuthorities,
];
const typesByCode = new Map(catalog.map((entry) => [entry.code.toUpperCase(), entry]));

/** Decode a raw code without changing its spelling. Use a record's effective date for §1128 scope. */
export function exclusionType(code: string, effectiveDate?: string): ExclusionType {
  const entry = typesByCode.get(code.toUpperCase());
  if (!entry) return { code, status: 'unknown', source_url: downloadsUrl };
  if (effectiveDate && entry.status === 'documented' && entry.code !== '1156') {
    return { ...entry, code, scope: effectiveDate < federalScopeFrom ? priorScope : federalScope };
  }
  return { ...entry, code };
}

/** List the known codes, plus any unrecognized codes from the active release. */
export function authorityCatalog(loadedCodes: readonly string[]): ExclusionType[] {
  return [
    ...catalog,
    ...loadedCodes
      .filter((code) => !typesByCode.has(code.toUpperCase()))
      .map((code) => exclusionType(code)),
  ];
}

export const verifyCandidate = `Verify candidates with SSN for individuals or EIN for entities in the OIG Online Searchable Database at ${verificationUrl}. Keep SSN and EIN out of tool calls.`;
