/**
 * @fileoverview Generation-pinned strict lookups and grouped individual-name scans.
 * @module services/leie/name-index
 */

import type { NameRow, SnapshotReader } from '../mirror/mirror-types.js';
import {
  alternateEntityPrefix,
  completeEntityPrefixes,
  endsWithEntityDesignation,
  entityNameTokens,
  entityPrefixVariant,
  entityVariantKey,
  expandedEntityPrefixes,
  fillsEntityField,
  longerQualifierTails,
  normalizeName,
} from './normalize-name.js';

type IndividualGroup = Map<string, Map<string, NameRow[]>>;
interface NameIndex {
  entities: Map<string, NameRow[]>;
  entityPrefixes: Map<string, EntityPrefix[]>;
  entityVariants: Map<string, NameRow[]>;
  individuals: IndividualGroup;
}

type EntityPrefix = {
  row: NameRow;
  variant: string;
  wholeToken: boolean;
  variantWholeToken: boolean;
  longerQualifierTails: string[];
};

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
  const entityVariants: Map<string, NameRow[]> = new Map();
  const entityPrefixes: Map<string, EntityPrefix[]> = new Map();

  function addPrefix(prefix: string, row: NameRow, wholeToken: boolean, tails: string[] = []) {
    const variant = entityPrefixVariant(prefix);
    const joinedFinalInitial = / [A-Z]$/.test(prefix) && variant.at(-2) !== ' ';
    const entry = {
      row,
      variant,
      wholeToken,
      variantWholeToken: wholeToken || joinedFinalInitial || endsWithEntityDesignation(prefix),
      longerQualifierTails: tails,
    };
    const existing = entityPrefixes.get(prefix);
    if (existing) existing.push(entry);
    else entityPrefixes.set(prefix, [entry]);
  }

  for (const row of rows) {
    if (row.kind === 'entity') {
      const published = row.business_name ?? '';
      const name = normalizeName(published, 'entity');
      if (name) {
        addRow(entities, name, row);
        addRow(entityVariants, entityVariantKey(published), row);
      }
      if (name && fillsEntityField(published)) {
        const prefix = entityNameTokens(published);
        const alternate = alternateEntityPrefix(prefix);
        if (alternate) {
          addPrefix(prefix, row, true);
          addPrefix(alternate, row, true);
        } else {
          addPrefix(prefix, row, false);
          for (const completion of completeEntityPrefixes(prefix)) {
            addPrefix(completion, row, true);
          }
          // Only the full-width source may have cut AND short inside the token.
          const conjunction = prefix.replace(/ AN?$/, ' &');
          if (conjunction !== prefix) addPrefix(conjunction, row, true);
        }
        // Literal LIMITED may lead into PARTNERSHIP. An expansion from LTD may not.
        for (const completion of expandedEntityPrefixes(prefix)) {
          if (completion !== prefix)
            addPrefix(completion, row, true, longerQualifierTails(completion));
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
  return { individuals, entities, entityVariants, entityPrefixes };
}
