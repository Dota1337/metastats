// Reiner Kern der Comp-Filter von /tft/comps: Kosten-Gruppe, „Erweitert"-
// Schwellen und der Schnitt auf die 40 meistgespielten Comps. OHNE Importe,
// weil die Overwolf-App (apps/overwolf-app) dieselbe Datei einbindet — so
// filtert die App ihre Comp-Liste nach genau der Regel der Seite.
// tft-comp-adv-filters.ts und tft-comp-families.ts rufen diese Funktionen auf.

// Kosten-Gruppen: 1-2 = „Reroll", 3 = „Mid", 4-5 = „Fast 8/9".
export type CostGroup = 'all' | 'reroll' | 'mid' | 'fast8';

export interface AdvancedFilters {
  avgPlaceMax: number | null;     // Ø-Platzierung höchstens X (kleiner = besser)
  top4MinPct: number | null;      // Top-4-Rate mindestens X%
  top1MinPct: number | null;      // Top-1-Rate mindestens X%
  pickMaxPct: number | null;      // Pickrate höchstens X% (für versteckte Comps)
  gamesMin: number | null;        // Mindest-Samplegröße
  costGroup: CostGroup;           // Reroll / Mid / Fast8 / Alle
}

export const ADV_DEFAULT: AdvancedFilters = {
  avgPlaceMax: null,
  top4MinPct: null,
  top1MinPct: null,
  pickMaxPct: null,
  gamesMin: null,
  costGroup: 'all',
};

export const COST_GROUPS: readonly CostGroup[] = ['all', 'reroll', 'mid', 'fast8'];

// Vorlagen der Seite (AdvancedCompFilters.tsx) — die haeufigsten Such-Muster.
export const ADV_PRESETS: ReadonlyArray<{ key: 'gems' | 'safe' | 'tournament'; filters: AdvancedFilters }> = [
  { key: 'gems', filters: { ...ADV_DEFAULT, avgPlaceMax: 4.4, pickMaxPct: 5, gamesMin: 200 } },
  { key: 'safe', filters: { ...ADV_DEFAULT, top4MinPct: 55, gamesMin: 300 } },
  { key: 'tournament', filters: { ...ADV_DEFAULT, top1MinPct: 18, gamesMin: 200 } },
];

// Harter Schnitt der Liste (Begruendung bei topFamilyKeys, tft-comp-families.ts).
export const TOP_FAMILY_LIMIT = 40;

// Active when at least one constraint is set.
export function isAdvActive(f: AdvancedFilters): boolean {
  return f.avgPlaceMax != null || f.top4MinPct != null || f.top1MinPct != null
    || f.pickMaxPct != null || f.gamesMin != null || f.costGroup !== 'all';
}

/** Gleiche Schwellen (ohne Kosten-Gruppe) — markiert die gewaehlte Vorlage. */
export function sameThresholds(a: AdvancedFilters, b: AdvancedFilters): boolean {
  return a.avgPlaceMax === b.avgPlaceMax && a.top4MinPct === b.top4MinPct && a.top1MinPct === b.top1MinPct
    && a.pickMaxPct === b.pickMaxPct && a.gamesMin === b.gamesMin;
}

export function matchesCostGroup(group: CostGroup, cost: number | null): boolean {
  if (group === 'all') return true;
  if (cost == null) return false;
  if (group === 'reroll') return cost <= 2;
  if (group === 'mid') return cost === 3;
  if (group === 'fast8') return cost >= 4;
  return true;
}

// Verglichen wird am angezeigten Wert (CompRow: Ø mit 2 Stellen, Top 4 / Sieg
// als ganze Prozent, Pick mit 2 Stellen) — wie die Tier-Buchstaben. Sonst faellt
// eine Comp, die „4,25" zeigt, bei „Ø ≤ 4,25" heraus.
const shown = (v: number, digits: number) => Number(v.toFixed(digits));

/** Familienwerte einer Comp, an denen gefiltert wird (Anteile als 0..1). */
export interface AdvValues {
  avg: number | null;
  top4: number | null;
  top1: number | null;
  pick: number | null;
  games: number | null;
  cost: number | null;
}

// Fehlt ein Wert, besteht die Comp jedes Kriterium, das ihn braucht, nicht —
// Teildaten sollen nicht als Treffer durchgehen. Ausnahme Pick: fehlt er, zaehlt
// das Kriterium nicht (wie bisher).
export function passesAdvanced(c: AdvValues, f: AdvancedFilters): boolean {
  if (f.avgPlaceMax != null && (c.avg == null || shown(c.avg, 2) > f.avgPlaceMax)) return false;
  if (f.top4MinPct != null && (c.top4 == null || shown(c.top4 * 100, 0) < f.top4MinPct)) return false;
  if (f.top1MinPct != null && (c.top1 == null || shown(c.top1 * 100, 0) < f.top1MinPct)) return false;
  if (f.pickMaxPct != null && c.pick != null && shown(c.pick * 100, 2) > f.pickMaxPct) return false;
  if (f.gamesMin != null && (c.games ?? 0) < f.gamesMin) return false;
  if (f.costGroup !== 'all' && !matchesCostGroup(f.costGroup, c.cost)) return false;
  return true;
}

/** Die `limit` meistgespielten Eintraege, Gleichstand nach Schluessel; null = alle passen. */
export function topKeysByGames(items: ReadonlyArray<{ key: string; games: number | null | undefined }>, limit = TOP_FAMILY_LIMIT): Set<string> | null {
  if (items.length <= limit) return null;
  return new Set(
    [...items]
      .sort((a, b) => (b.games ?? 0) - (a.games ?? 0) || a.key.localeCompare(b.key))
      .slice(0, limit)
      .map(x => x.key),
  );
}
