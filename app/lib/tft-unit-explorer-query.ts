// Abfragen der Unit-Detailseite an den Data Explorer (Plan 19.10.2026,
// Variante A1), ohne React: die Seite (useUnitExplorer.ts), das Vorwaermen im
// Dienst (scripts/lib/explorer-unit-warm.mjs, Test haelt beide gleich) und die
// Companion-Huelle (units?list=2&part=builds) bauen dieselben Adressen.
import {
  EMPTY_QUERY, LATEST_PATCH, legacyBucketToRanks,
  type ExplorerQuery, type UnitFilter,
} from './tft-explorer-query';

export interface UnitExplorerFilters {
  /** null = neuester Patch. */
  patch: string | null;
  star: number | null;
  /** Items an der Unit (genau); null = egal. */
  itemCount: number | null;
}

/** Standardansicht der Seite (Builds mit 3 Items); der Dienst waermt genau diese vor. */
export const UNIT_DEFAULT_FILTERS: UnitExplorerFilters = { patch: null, star: null, itemCount: 3 };

export function unitBaseQuery(region: string, bucket: string, patch: string | null): ExplorerQuery {
  const r = (region || '').toLowerCase();
  return {
    ...EMPTY_QUERY,
    region: r && r !== 'all' ? r : 'all',
    ranks: legacyBucketToRanks(bucket),
    patches: [patch || LATEST_PATCH],
  };
}

export function unitFilterOf(id: string, f: Pick<UnitExplorerFilters, 'star' | 'itemCount'>, items?: string[]): UnitFilter {
  return {
    id,
    ...(f.star ? { s: f.star, sx: f.star } : {}),
    ...(f.itemCount ? { n: f.itemCount, nx: f.itemCount } : {}),
    ...(items?.length ? { it: items } : {}),
  };
}

/** Die drei Abfragen der Seite in fester Reihenfolge. Der Explorer-Dienst waermt
 *  die Standardansicht mit denselben Abfragen vor (scripts/lib/explorer-unit-warm.mjs,
 *  der Test dort haelt beide gleich). */
export function unitExplorerQueries(
  unitId: string, region: string, bucket: string, patch: string | null,
  f: Pick<UnitExplorerFilters, 'star' | 'itemCount'>,
): { stars: ExplorerQuery; items: ExplorerQuery; builds: ExplorerQuery } {
  const base = unitBaseQuery(region, bucket, patch);
  const unit = unitFilterOf(unitId, f);
  return {
    stars: { ...base, units: [{ id: unitId }], tab: 'units', stars: [1, 2, 3] },
    items: { ...base, units: [unit], tab: 'items', focus: unitId },
    builds: { ...base, units: [unit], tab: 'builds', focus: unitId },
  };
}
