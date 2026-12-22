// Reihen der Items-Seite und der Comp-Kacheln mit dem Kern der Website
// (tft-item-tier-core.ts, tft-atlas-core.ts) — derselbe Aufruf wie
// scripts/compare-companion-parity.mjs, damit die App die Reihenfolge der Seite
// zeigt. Eigene Datei ohne Test unter node --test: die Kerne importieren
// './tft-tier-order' ohne Endung, das loest nur Vite/tsc auf.
import type { CompanionComp, CompanionCompsResponse, CompanionDayTiles, CompanionItemListRow } from '../../../../app/lib/companion-types.ts';
import { groupItemTierRows, type ItemCoreRow, type ItemRankedSort } from '../../../../app/lib/tft-item-tier-core.ts';
import { atlasRows, type AtlasCoreRow, type AtlasGroup } from '../../../../app/lib/tft-atlas-core.ts';
import { isTierLetter } from '../../../../app/lib/tft-tier-order.ts';
import { dayDeltaOf, shownDayDelta } from '../../../../app/lib/tft-comp-day-delta.ts';
import { atlasComps } from './comp-list.ts';

export type ItemSort = ItemRankedSort | 'velocity';

/**
 * Reihen S+ … C und „—": Platz je Sortierung vom Server (`ord`, aus ungerundeten
 * Werten); Trending (velocity) nach dem Δ des Servers, staerkste Verbesserung zuerst.
 */
export function itemTierRows(rows: readonly CompanionItemListRow[], sort: ItemSort, deltaOf?: (id: string) => number | null): ItemCoreRow<CompanionItemListRow>[] {
  return groupItemTierRows(rows, {
    stats: r => ({ ...r, rank: sort === 'velocity' ? undefined : r.ord?.[sort] }),
    tierOf: r => (isTierLetter(r.tier) ? r.tier : null),
    kindOf: r => r.kind,
    sort,
    deltaOf,
  });
}

/**
 * Kacheln der Uebersicht: die gezeigten Comps der Liste (ohne Suche, schon mit
 * der Variante der Sortierung), ohne Doppel (dupOf/dupRank wie dedupeByCarry)
 * und ohne Comps ohne Kosten, in Reihen nach Kosten 5 → 1 oder Tier.
 */
export function atlasTileRows(shown: CompanionComp[], resp: CompanionCompsResponse | null | undefined, group: AtlasGroup): AtlasCoreRow<CompanionComp>[] {
  const tiles = atlasComps(shown, resp).filter(c => c.cost != null);
  return atlasRows(tiles, group, c => c.cost as number, c => (isTierLetter(c.tier) ? c.tier : null));
}

/** Pfeil einer Kachel: `d` roh (Trending), `shown` wie angezeigt, `strong` = groesser als der Zufall. */
export interface TileDelta { d: number; shown: number; strong: boolean }

/**
 * Tages-Pfeile der Uebersicht wie die Website: letzter voller Tag gegen den Tag
 * `n` Tage davor (n = Zeitfenster des Filters). undefined = keine gezeigte Comp
 * hat einen Vergleich, oder die Liste endet an einem anderen Tag als die Tageswerte.
 */
export function dayTileDeltas(days: CompanionDayTiles | null, listEnd: string | undefined, n: number, comps: readonly CompanionComp[]): ((c: CompanionComp) => TileDelta | null) | undefined {
  if (!days || (listEnd && listEnd !== days.days[0])) return undefined;
  const byKey = new Map<string, TileDelta>();
  for (const c of comps) {
    const v = dayDeltaOf({ hasData: true, ...days }, c.key, n);
    const shown = shownDayDelta(v);
    if (v?.deltaAvgPlace != null && shown != null) byKey.set(c.key, { d: v.deltaAvgPlace, shown, strong: v.strong });
  }
  return byKey.size ? c => byKey.get(c.key) ?? null : undefined;
}
