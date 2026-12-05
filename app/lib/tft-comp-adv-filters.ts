// „Erweitert"-Filter der Comp-Liste (/tft/comps, auch der Uebersicht mit ?adv=):
// Kriterien, Adress-Format und die Filterung selbst. Reine Funktionen ohne JSX,
// damit Tests sie laden koennen; die Bedienung steht in
// components/tft/AdvancedCompFilters.tsx.
//
// Gefiltert werden fertige Comps an ihren Familienwerten — dieselben Zahlen,
// die die Liste zeigt (User 22.10.2026). Vorher wurden die einzelnen Tageszeilen
// gefiltert, bevor sie zu Comps zusammengefasst wurden: eine Comp mit 574
// Spielen fehlte bei „Spiele ≥ 200", weil keine einzelne Zeile 200 hatte, und
// „Hidden Gems" zeigte die guten Teilstuecke einer Comp (Ø 2,98 statt 4,54).
import type { CompFamily } from '../components/tft/CompFamilyRow';
import type { TftAssetsBundle } from './tft-cdragon';
import { familyCost } from './tft-comp-families';
import { ADV_DEFAULT, isAdvActive, passesAdvanced, type AdvancedFilters } from './tft-comp-adv-core';

// Typen, Standard und die Regel selbst stehen im importfreien Kern
// (tft-comp-adv-core.ts), den auch die Overwolf-App einbindet.
export { ADV_DEFAULT, isAdvActive, matchesCostGroup, type AdvancedFilters, type CostGroup } from './tft-comp-adv-core';

export function applyAdvancedFilters(
  families: CompFamily[],
  f: AdvancedFilters,
  assets: TftAssetsBundle | null,
): CompFamily[] {
  if (!isAdvActive(f)) return families;
  return families.filter(c => passesAdvanced({
    avg: c.weightedAvgPlacement ?? null,
    top4: c.weightedTop4Rate ?? null,
    top1: c.weightedTop1Rate ?? null,
    pick: c.familyPickRate ?? null,
    games: c.totalGames ?? 0,
    // Kosten nur, wenn danach gefiltert wird (familyCost braucht die Assets).
    cost: f.costGroup !== 'all' && assets ? familyCost(c, assets) : null,
  }, f));
}

// URL helpers: pack into a single "adv" param so URLs stay compact and
// shareable. Format: avgMax=4.4_top4Min=50_gamesMin=500_pickMax=8.
export function advToUrlParam(f: AdvancedFilters): string | null {
  const parts: string[] = [];
  if (f.avgPlaceMax != null) parts.push(`avgMax=${f.avgPlaceMax}`);
  if (f.top4MinPct != null) parts.push(`top4Min=${f.top4MinPct}`);
  if (f.top1MinPct != null) parts.push(`top1Min=${f.top1MinPct}`);
  if (f.pickMaxPct != null) parts.push(`pickMax=${f.pickMaxPct}`);
  if (f.gamesMin != null) parts.push(`gamesMin=${f.gamesMin}`);
  if (f.costGroup !== 'all') parts.push(`cost=${f.costGroup}`);
  return parts.length > 0 ? parts.join('_') : null;
}

export function advFromUrlParam(raw: string | null): AdvancedFilters {
  if (!raw) return ADV_DEFAULT;
  const out: AdvancedFilters = { ...ADV_DEFAULT };
  for (const p of raw.split('_')) {
    const [k, v] = p.split('=');
    if (k === 'cost') {
      if (v === 'reroll' || v === 'mid' || v === 'fast8') out.costGroup = v;
      continue;
    }
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    if (k === 'avgMax') out.avgPlaceMax = n;
    else if (k === 'top4Min') out.top4MinPct = n;
    else if (k === 'top1Min') out.top1MinPct = n;
    else if (k === 'pickMax') out.pickMaxPct = n;
    else if (k === 'gamesMin') out.gamesMin = n;
  }
  return out;
}
