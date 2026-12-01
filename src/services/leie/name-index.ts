/**
 * @fileoverview Generation-pinned strict lookups and grouped individual-name scans.
 * @module services/leie/name-index
 */

import type { NameRow, SnapshotReader } from '../mirror/mirror-types.js';
import {
  alternateEntityPrefix,
  completeEntityPrefixes,
  entityNameTokens,
  fillsEntityField,
  normalizeName,
} from './normalize-name.js';

type IndividualGroup = Map<string, Map<string, NameRow[]>>;
interface NameIndex {
  entities: Map<string, NameRow[]>;
  /** Published names that fill the source field and can end mid-token. */
  fullWidthEntities: Map<string, NameRow[]>;
  /** Prefix variants that need a complete final token in the query. */
  fullWidthTokenPrefixes: Map<string, NameRow[]>;
  individuals: IndividualGroup;
}

interface GenerationIndex {
  active: NameIndex;
  id: string;
  reinstatements: NameIndex;
}

let cached: GenerationIndex | undefined;

/** Index both datasets from the same pinned snapshot and cache only a complete generation. */
export function nameIndex(snapshot: SnapshotReader): GenerationIndex {
  if (cached?.id === snapshot.metadata.snapshot_id) return cached;
  cached = {
    id: snapshot.metadata.snapshot_id,
    active: buildIndex(snapshot.nameRows('active')),
    reinstatements: buildIndex(snapshot.nameRows('reinstatements')),
  };
  return cached;
}

function addRow(index: Map<string, NameRow[]>, key: string, row: NameRow): void {
  const existing = index.get(key);
  if (existing) existing.push(row);
  else index.set(key, [row]);
}

function buildIndex(rows: Iterable<NameRow>): NameIndex {
  const individuals: IndividualGroup = new Map();
  const entities: Map<string, NameRow[]> = new Map();
  const fullWidthEntities: Map<string, NameRow[]> = new Map();
  const fullWidthTokenPrefixes: Map<string, NameRow[]> = new Map();

  for (const row of rows) {
    if (row.kind === 'entity') {
      const published = row.business_name ?? '';
      const name = normalizeName(published, 'entity');
      if (name) addRow(entities, name, row);
      if (name && fillsEntityField(published)) {
        const prefix = entityNameTokens(published);
        const alternate = alternateEntityPrefix(prefix);
        if (alternate) {
          addRow(fullWidthTokenPrefixes, prefix, row);
          addRow(fullWidthTokenPrefixes, alternate, row);
        } else {
          addRow(fullWidthEntities, prefix, row);
          for (const completion of completeEntityPrefixes(prefix)) {
            addRow(fullWidthTokenPrefixes, completion, row);
          }
          // Only the full-width source may have cut AND short inside the token.
          const conjunction = prefix.replace(/ AN?$/, ' &');
          if (conjunction !== prefix) addRow(fullWidthTokenPrefixes, conjunction, row);
        }
      }
      continue;
    }
    const last = normalizeName(row.last_name ?? '', 'last');
    const first = normalizeName(row.first_name ?? '', 'first');
    let firstNames = individuals.get(last);
    if (!firstNames) {
      firstNames = new Map();
      individuals.set(last, firstNames);
    }
    addRow(firstNames, first, row);
  }
  return { individuals, entities, fullWidthEntities, fullWidthTokenPrefixes };
}
