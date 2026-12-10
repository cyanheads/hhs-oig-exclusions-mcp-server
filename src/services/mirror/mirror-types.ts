/**
 * @fileoverview Committed LEIE mirror rows and store interfaces.
 * @module services/mirror/mirror-types
 */

export type Dataset = 'active' | 'reinstatements';
export type SubjectKind = 'individual' | 'entity';
export type IdentifierType = 'npi' | 'upin' | 'exclusion_id';

export interface ActiveRow {
  added_in?: string | null;
  address: string | null;
  birth_year: number | null;
  business_name: string | null;
  city: string | null;
  dob: string | null;
  exclusion_date: string;
  exclusion_id: string;
  exclusion_type: string;
  first_name: string | null;
  general: string;
  kind: SubjectKind;
  last_name: string | null;
  middle_name: string | null;
  npi: string | null;
  row_id: number;
  source_order: number;
  specialty: string | null;
  state: string | null;
  upin: string | null;
  waiver_date: string | null;
  waiver_state: string | null;
  zip: string | null;
}

export interface ReinstatementRow extends ActiveRow {
  reinstatement_date: string;
  supplement_month: string;
}

export type NameRow = Pick<
  ActiveRow,
  | 'row_id'
  | 'source_order'
  | 'kind'
  | 'last_name'
  | 'first_name'
  | 'middle_name'
  | 'business_name'
  | 'exclusion_date'
>;

export interface SupplementMonth {
  digest: string;
  etag: string | null;
  last_modified: string | null;
  month: string;
  raw_count: number;
  row_count: number;
  url: string;
}

export interface SnapshotMetadata {
  actions_through: string;
  active_digest: string;
  active_etag: string | null;
  active_last_modified: string;
  active_raw_count: number;
  active_row_count: number;
  list_as_of: string;
  redacted: boolean;
  reinstatement_row_count: number;
  snapshot_id: string;
}

export interface RefreshStatus {
  last_attempt_at: string | null;
  last_failure_reason: string | null;
  last_outcome: 'success' | 'failed' | null;
  last_success_at: string | null;
}

export type RefreshCheck = { attemptedAt: string } & (
  | { outcome: 'success'; succeededAt?: string }
  | { outcome: 'failed'; reason: string }
);

export interface MirrorStatus {
  additions: readonly SupplementMonth[];
  metadata?: SnapshotMetadata;
  ready: boolean;
  refreshStatus: RefreshStatus;
  supplements: readonly SupplementMonth[];
}

export interface CommonDiscoveryFilters {
  category?: string | undefined;
  exclusion_type?: string | undefined;
  kind?: SubjectKind | undefined;
  state?: string | undefined;
}

export interface DiscoveryFilters extends CommonDiscoveryFilters {
  added_in?: string | undefined;
  excluded_from?: string | undefined;
  excluded_through?: string | undefined;
}

export interface ReinstatementFilters extends CommonDiscoveryFilters {
  reinstated_from?: string | undefined;
  reinstated_through?: string | undefined;
  supplement_month?: string | undefined;
}

export interface DiscoveryPage {
  includeIndividuals: boolean;
  limit: number;
  offset: number;
}

export type DiscoveryGroupKey = 'added_in' | 'supplement_month' | 'exclusion_type';

export interface DiscoveryGroup {
  added_in?: string | null;
  entities: number;
  exclusion_type?: string;
  individuals: number;
  supplement_month?: string;
}

export interface DiscoveryRows<Row extends ActiveRow> {
  entityTotal: number;
  grouped?: { groups: DiscoveryGroup[]; total: number };
  individualTotal: number;
  rows: Row[];
  visibleTotal: number;
}

export interface CategoryCount {
  column: 'general' | 'specialty';
  label: string;
  row_count: number;
}

export type SourceRows<T> =
  | { kind: 'replace'; rows: readonly Omit<T, 'row_id'>[] }
  | { kind: 'reuse' };

export interface MirrorCandidate {
  active: SourceRows<ActiveRow>;
  additions: readonly SupplementSource<{ group_key: string }>[];
  metadata: SnapshotMetadata;
  supplements: readonly SupplementSource<ReinstatementRow>[];
}

/** One validated file and its source-specific stored evidence. */
export interface SupplementSource<T> {
  metadata: SupplementMonth;
  source: SourceRows<T>;
}

export interface SnapshotReader {
  activeByRowIds(rowIds: readonly number[]): ActiveRow[];
  additions: readonly SupplementMonth[];
  byIdentifier(
    type: IdentifierType,
    value: string,
  ): {
    active: ActiveRow[];
    reinstatements: ReinstatementRow[];
  };
  categories(dataset?: Dataset): CategoryCount[];
  exclusionTypes(dataset?: Dataset): string[];
  metadata: SnapshotMetadata;
  nameRows(dataset: Dataset): Iterable<NameRow>;
  refreshStatus: RefreshStatus;
  reinstatementsByRowIds(rowIds: readonly number[]): ReinstatementRow[];
  search(
    filters: DiscoveryFilters,
    page: DiscoveryPage & {
      groupBy?: readonly Exclude<DiscoveryGroupKey, 'supplement_month'>[] | undefined;
    },
  ): Omit<DiscoveryRows<ActiveRow>, 'rows'> & { active: ActiveRow[] };
  searchReinstatements(
    filters: ReinstatementFilters,
    page: DiscoveryPage & {
      groupBy?: readonly Exclude<DiscoveryGroupKey, 'added_in'>[] | undefined;
    },
  ): DiscoveryRows<ReinstatementRow>;
  supplements: readonly SupplementMonth[];
}

export interface MirrorStore {
  close(): void;
  getStatus(): MirrorStatus;
  publish(candidate: MirrorCandidate): void;
  recordCheck(check: RefreshCheck): void;
  verify(): MirrorStatus;
  withSnapshot<T>(read: (snapshot: SnapshotReader) => T): T | undefined;
}
