/** @fileoverview Validate a complete LEIE CSV and project each distinct record for storage. */
import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { parse } from 'csv-parse';
import { exclusionGroupKey, exclusionId } from './exclusion-id.js';
import { calendarDate } from './leie-date.js';
import type { ActiveRow, ReinstatementRow } from './mirror-types.js';
import { RefreshError } from './refresh-error.js';

const header =
  'LASTNAME,FIRSTNAME,MIDNAME,BUSNAME,GENERAL,SPECIALTY,UPIN,NPI,DOB,ADDRESS,CITY,STATE,ZIP,EXCLTYPE,EXCLDATE,REINDATE,WAIVERDATE,WVRSTATE';

type ParsedCsv<T> = { rawCount: number; digest: string; rows: Omit<T, 'row_id'>[] };
type ImportOptions = { redactPii: boolean; signal: AbortSignal };

function nonzero(value: string): string | null {
  return value && !/^0+$/.test(value) ? value : null;
}

function date(value: string): string | null {
  if (!nonzero(value)) return null;
  const parsed = calendarDate(value.slice(0, 4), value.slice(4, 6), value.slice(6));
  if (!parsed) throw new RefreshError('invalid_csv');
  return parsed;
}

function state(value: string): string | null {
  if (!value || value === 'XX') return null;
  if (!/^[A-Z]{2}$/.test(value)) throw new RefreshError('invalid_csv');
  return value;
}

function project(
  fields: string[],
  source_order: number,
  redact: boolean,
  month: string | undefined,
): Omit<ActiveRow, 'row_id'> | Omit<ReinstatementRow, 'row_id'> {
  const [
    last = '',
    first = '',
    middle = '',
    business = '',
    general = '',
    specialty = '',
    upin = '',
    npi = '',
    birth = '',
    address = '',
    city = '',
    postalState = '',
    zip = '',
    exclusionType = '',
    exclusionDate = '',
    reinstatementDate = '',
    waiverDate = '',
    waiverState = '',
  ] = fields;
  const person = Boolean(last || first || middle);
  const entity = Boolean(business);
  const excluded = date(exclusionDate);
  const reinstated = date(reinstatementDate);
  const dob = date(birth);
  if (
    person === entity ||
    !general ||
    !exclusionType ||
    !excluded ||
    Boolean(month) !== Boolean(reinstated) ||
    !/^\d{0,5}$/.test(zip)
  ) {
    throw new RefreshError('invalid_csv');
  }
  const row: Omit<ActiveRow, 'row_id'> = {
    source_order,
    exclusion_id: exclusionId([last, first, middle, business, exclusionType, exclusionDate]),
    kind: person ? 'individual' : 'entity',
    general,
    exclusion_type: exclusionType,
    exclusion_date: excluded,
    last_name: last || null,
    first_name: first || null,
    middle_name: middle || null,
    business_name: business || null,
    specialty: specialty || null,
    npi: nonzero(npi),
    upin: nonzero(upin.toUpperCase()),
    birth_year: dob ? Number(dob.slice(0, 4)) : null,
    dob: redact ? null : dob,
    address: redact ? null : address || null,
    city: redact && person ? null : city || null,
    state: state(postalState),
    zip: redact ? null : (nonzero(zip)?.padStart(5, '0') ?? null),
    waiver_date: date(waiverDate),
    waiver_state: state(waiverState),
  };
  return month && reinstated
    ? { ...row, reinstatement_date: reinstated, supplement_month: month }
    : row;
}

/** Parse an active edition or a reinstatement supplement. CSV and equality keys remain in memory. */
export function parseLeieCsv(
  bytes: Uint8Array,
  options: ImportOptions,
): Promise<ParsedCsv<ActiveRow>>;
export function parseLeieCsv(
  bytes: Uint8Array,
  options: ImportOptions & { month: string },
): Promise<ParsedCsv<ReinstatementRow>>;
export function parseLeieCsv(
  bytes: Uint8Array,
  options: ImportOptions & { month?: string },
): Promise<ParsedCsv<ActiveRow>> {
  return readCsv(bytes, options.signal, Boolean(options.month), (fields, ordinal) =>
    project(fields, ordinal, options.redactPii, options.month),
  );
}

/** Parse only evidence required to attribute active records, dropping all profile fields. */
export function parseAdditionCsv(
  bytes: Uint8Array,
  signal: AbortSignal,
): Promise<ParsedCsv<{ group_key: string }>> {
  return readCsv(bytes, signal, true, (fields) => {
    const [last = '', first = '', middle = '', business = ''] = fields;
    const [, , , , , , , , , , , , , code = '', excluded = '', reinstated = ''] = fields;
    if (
      Boolean(last || first || middle) === Boolean(business) ||
      !code ||
      !date(excluded) ||
      nonzero(reinstated)
    ) {
      throw new RefreshError('invalid_csv');
    }
    return { group_key: exclusionGroupKey([last, first, middle, business, code, excluded]) };
  });
}

async function readCsv<T>(
  bytes: Uint8Array,
  signal: AbortSignal,
  allowEmpty: boolean,
  select: (fields: string[], ordinal: number) => Omit<T, 'row_id'>,
): Promise<ParsedCsv<T>> {
  if (!isUtf8(bytes)) throw new RefreshError('invalid_csv');
  const seen = new Set<string>();
  const rows: ParsedCsv<T>['rows'] = [];
  let rawCount = 0;
  let headerRead = false;
  const input = Readable.from(
    (function* () {
      for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
        signal.throwIfAborted();
        yield bytes.subarray(offset, offset + 64 * 1024);
      }
    })(),
  ).on('error', (error) => parser.destroy(error));
  const parser = parse({ bom: true, skip_empty_lines: true });
  try {
    for await (const raw of input.pipe(parser) as AsyncIterable<string[]>) {
      signal.throwIfAborted();
      if (!headerRead) {
        if (raw.join(',') !== header || raw.length !== 18) throw new RefreshError('invalid_csv');
        headerRead = true;
        continue;
      }
      rawCount++;
      const fields = raw.map((field) => field.trim());
      const key = JSON.stringify(fields);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(select(fields, rawCount));
    }
  } catch {
    signal.throwIfAborted();
    throw new RefreshError('invalid_csv');
  } finally {
    input.destroy();
    parser.destroy();
  }
  if (!headerRead || (!allowEmpty && rawCount === 0)) throw new RefreshError('invalid_csv');
  return { rows, rawCount, digest: createHash('sha256').update(bytes).digest('hex') };
}
