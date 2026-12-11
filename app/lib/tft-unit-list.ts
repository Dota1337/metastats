// Regeln der Units-Liste (/tft/units), geteilt von der Seite (UnitsClient) und
// der Companion-Huelle (units?list=2): die App zeigt dieselben Zeilen,
// Buchstaben und Item-Farben wie die Seite.
import type { TftAssetsBundle } from './tft-cdragon';
import { tierLetterOf } from './tft-tier-letter';
import { setStartUnitIds, unitMainOf, withSetStartRows } from './tft-set-start-rows';

// Ein Item der Reihe; games = Kopien der Unit mit dem Item. Werte fehlen in
// gespeicherten Staenden von vor 0097.
export interface UnitItem {
  item: string;
  games: number;
  avgPlacement?: number | null;
  top4Rate?: number | null;
}

export interface UnitRow {
  characterId: string;
  games: number;
  avgPlacement: number | null;
  top4Rate: number | null;
  top1Rate: number | null;
  pickRate: number | null;
  winShare?: number | null;
  top4Share?: number | null;
  topItems?: UnitItem[];
  artifacts?: UnitItem[];
  emblems?: UnitItem[];
}

// Ø-Platz unter einem Item erst ab 30 Kopien, Farbe erst ab 100 Kopien und
// 0,15 Abstand zum Schnitt der gezeigten Items — darunter ist der Unterschied
// Rauschen (data-skeptic 17.10.: Unsicherheit ~0,23 bei 100 Kopien). Verglichen
// wird mit den gezeigten Items, nicht mit der Unit: deren Schnitt enthaelt
// Kopien ohne Items, dann waere fast jedes Item gruen.
export const UNIT_ITEM_VALUE_MIN = 30;
const ITEM_COLOR_MIN = 100;
const ITEM_COLOR_DELTA = 0.15;
// Artefakte/Embleme rechts: ab 30 Kopien und 2 % der Kopien der Unit, ohne Farbe
// (Artefakte kommen aus Augments/Beute und stuenden immer gut da).
const EXTRA_MIN_SHARE = 0.02;

/** Ø-Platz unter dem Item zeigen (ab 30 Kopien). */
export const unitItemShowsValue = (it: UnitItem): boolean => it.avgPlacement != null && it.games >= UNIT_ITEM_VALUE_MIN;

/** Artefakt/Emblem neben den Items zeigen. */
export const unitExtraOk = (it: UnitItem, unitGames: number): boolean =>
  it.games >= UNIT_ITEM_VALUE_MIN && it.games >= unitGames * EXTRA_MIN_SHARE;

/** Vergleichswert der Farbe: Ø-Platz aller gezeigten Items mit Wert, nach Kopien gewichtet. */
export function unitItemBase(items: readonly UnitItem[]): number | null {
  let sum = 0;
  let n = 0;
  for (const it of items) {
    if (it.avgPlacement == null || it.games < UNIT_ITEM_VALUE_MIN) continue;
    sum += it.avgPlacement * it.games;
    n += it.games;
  }
  return n > 0 ? sum / n : null;
}

export type UnitItemTone = 'better' | 'worse' | null;

/** Besser/schlechter als der Schnitt der gezeigten Items, sonst ohne Farbe. */
export function unitItemTone(base: number | null, it: UnitItem): UnitItemTone {
  if (base == null || it.avgPlacement == null || it.games < ITEM_COLOR_MIN) return null;
  const d = it.avgPlacement - base;
  if (Math.abs(d) < ITEM_COLOR_DELTA) return null;
  return d < 0 ? 'better' : 'worse';
}

// Set-Start (tft-set-start-rows.ts): Units des Ladens ohne Zeile, Werte „—".
export const unitSetStartRows = (assets: TftAssetsBundle, rows: UnitRow[]): UnitRow[] => withSetStartRows(
  rows, setStartUnitIds(assets), r => r.characterId,
  id => ({ characterId: id, games: 0, avgPlacement: null, top4Rate: null, top1Rate: null, pickRate: null }),
  unitMainOf(assets),
);

/**
 * Riot fuehrt Gestaltwandler als eigene Units (Set 18: Lux zehnmal, je Trait
 * eine) — im Laden ist es ein Champion mit demselben Bild. Die Liste zeigt je
 * Bild nur die meistgespielte Zeile; die Formen behalten ihre Kennungen
 * anderswo (Trait-Seiten brauchen sie). Units mit Platzhalter-Bild statt
 * Charakter-Pfad (Teemo, Alune, Riftbeasts) zaehlen nach eigener Kennung.
 * Ab Set 19 (Bilder unter /tft-extra/) greift das Bild nicht; dort fasst
 * aliasOf die Kennungen einer Unit zusammen (DA_Ahri19 → DA_19_Ahri).
 */
export function unitShownIds(units: readonly UnitRow[], assets: TftAssetsBundle | null): Set<string> {
  const best = new Map<string, UnitRow>();
  const mainOf = assets ? unitMainOf(assets) : () => undefined;
  for (const u of units) {
    const icon = assets?.champions[u.characterId]?.icon;
    const key = icon && /characters\/[^/]+\//i.test(icon)
      ? `i:${icon}`
      : `n:${(mainOf(u.characterId) ?? u.characterId).toLowerCase()}`;
    const cur = best.get(key);
    if (!cur || u.games > cur.games) best.set(key, u);
  }
  return new Set([...best.values()].map(u => u.characterId));
}

/**
 * Units mit Buchstaben (genug Spiele) zuerst, in der Reihenfolge der Antwort,
 * dann die uebrigen — sonst stuende eine Nischen-Unit mit 200 Spielen und 3,2
 * ueber dem Meta-Carry mit 50.000 Spielen und 3,4 (wie /tft/items).
 */
export function unitsTieredFirst<T extends Pick<UnitRow, 'avgPlacement' | 'games'>>(units: readonly T[]): T[] {
  const tiered: T[] = [];
  const untiered: T[] = [];
  for (const u of units) {
    if (tierLetterOf({ avgPlacement: u.avgPlacement, games: u.games }, 'units')) tiered.push(u);
    else untiered.push(u);
  }
  return [...tiered, ...untiered];
}

/**
 * Ø-Platz, Top 4 und Sieg der Units-Liste erst ab so vielen Spielen, darunter
 * „—“; Spiele und Pickrate immer (Welle 1, User 11.12.2026: „Ab 30 Spielen“).
 * Gemessen vorher: Units mit einer Handvoll Spielen zeigten Werte wie 1,00 und
 * 100 % Sieg.
 */
export const UNIT_STATS_MIN_GAMES = 30;
export const unitShowsStats = (u: Pick<UnitRow, 'games'>): boolean => u.games >= UNIT_STATS_MIN_GAMES;

/**
 * Reihenfolge der Units-Liste der Seite: wie unitsTieredFirst, Units unter
 * UNIT_STATS_MIN_GAMES ans Ende und dort nach Spielen (ihr Ø ist nicht
 * gezeigt, also auch kein Sortiergrund). Die Companion-App bleibt bei
 * unitsTieredFirst.
 */
export function unitsForList<T extends Pick<UnitRow, 'avgPlacement' | 'games'>>(units: readonly T[]): T[] {
  const shown = unitsTieredFirst(units.filter(unitShowsStats));
  const thin = units.filter(u => !unitShowsStats(u)).sort((a, b) => b.games - a.games);
  return [...shown, ...thin];
}
