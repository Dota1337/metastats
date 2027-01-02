// Ableitungen fuer den Build- und Item-Bereich der Unit-Detailseite, ohne React:
// bewertete Zeilen, Empfehlungen, Item-Arten, Sterne-Auswahl, Sterne-Verteilung
// und Item-Plaetze. Aus UnitBuilds.tsx / UnitSideCards.tsx herausgezogen, Regeln
// unveraendert — die Companion-Huelle (units?list=2) rechnet mit denselben
// Funktionen, damit App und Seite dieselben Zeilen zeigen.
import type { TftAssetsBundle } from './tft-cdragon';
import type { ExplorerResponse } from './tft-explorer-query';
import { itemBucketOf, type ItemBucket } from './tft-item-bucket';
import { buildsWithCount, isThiefsGlovesBuild, scoreBuilds, scoreItems, type Scored } from './tft-unit-build-score';
import type { UnitBasicBuilds, UnitBuildRow } from './tft-unit-basic-builds';

export type UnitBuildsTab = 'builds' | 'items';
export type UnitBuildSort = 'score' | 'avg' | 'pc' | 'top4' | 'top1' | 'games';
export const UNIT_BUILD_SORTS: readonly UnitBuildSort[] = ['score', 'avg', 'pc', 'top4', 'top1', 'games'];
/** Item-Arten der Filterzeile, in dieser Reihenfolge. */
export const UNIT_ITEM_KINDS: readonly ItemBucket[] = ['standard', 'artifact', 'emblem', 'radiant'];

// Embleme aus Augmenten (DA_18_EmblemFloraFatalisAugment, gleicher Name wie das
// echte) zaehlen nicht — das waere eine Augment-Statistik (feedback_no_augment_stats).
// Gleiche Regel wie isCompEmblem in tft-comp-outcome.ts.
export const isAugmentGranted = (id: string) => /Augment|Phantom/i.test(id);

export interface UnitBuildsSource {
  /** Gesetzt: diese Zahlen statt des Explorers (Tages-Statistik). */
  basic: UnitBasicBuilds | null;
  items: ExplorerResponse | null;
  builds: ExplorerResponse | null;
  /** Itemzahl-Filter der Builds (null = alle). */
  itemCount: number | null;
}

export interface UnitBuildsDerived {
  scoredItems: Scored<UnitBuildRow>[];
  scoredBuilds: Scored<UnitBuildRow>[];
  /** Reiter: seltene Units haben in der Tages-Statistik keine Builds, dann nur Items. */
  tabs: UnitBuildsTab[];
  recommended: Scored<UnitBuildRow>[];
  topItems: Scored<UnitBuildRow>[];
  artifacts: Scored<UnitBuildRow>[];
  emblems: Scored<UnitBuildRow>[];
  /** Vorhandene Item-Arten fuer die Filterzeile. */
  kinds: ItemBucket[];
}

/** Meistgespieltes Einzel-Item der Items-Antwort (Massstab der Build-Bewertung). */
export const maxItemGamesOf = (items: ExplorerResponse | null) => Math.max(0, ...(items?.rows ?? []).map(r => r.games));

export function unitBuildsDerive(src: UnitBuildsSource, assets: TftAssetsBundle | null): UnitBuildsDerived {
  const { basic, items, builds } = src;
  const kindOf = (id: string): ItemBucket => itemBucketOf(id, assets);

  let scoredItems: Scored<UnitBuildRow>[];
  if (basic) scoredItems = basic.items.filter(s => !isAugmentGranted(s.row.key));
  else if (!items?.rows || !items.summary.avg) scoredItems = [];
  else scoredItems = scoreItems(items.rows.filter(r => !isAugmentGranted(r.key)), { games: items.summary.games, avg: items.summary.avg });
  const maxItemGames = maxItemGamesOf(items);
  let scoredBuilds: Scored<UnitBuildRow>[];
  if (basic) scoredBuilds = basic.builds.filter(s => !s.row.key.split('|').some(isAugmentGranted));
  else if (!builds?.rows || !builds.summary.avg) scoredBuilds = [];
  else {
    const rows = buildsWithCount(builds.rows, src.itemCount).filter(r => !r.key.split('|').some(isAugmentGranted));
    scoredBuilds = scoreBuilds(rows, { games: builds.summary.games, avg: builds.summary.avg }, maxItemGames);
  }

  const tabs: UnitBuildsTab[] = basic && scoredBuilds.length === 0 ? ['items'] : ['builds', 'items'];

  // Empfehlungen: nur normale Items (wie MetaTFT), Stufe nur mit genug Spielen.
  const isStandardBuild = (key: string) => isThiefsGlovesBuild(key) || key.split('|').every(id => kindOf(id) === 'standard');
  const rated = (s: Scored<UnitBuildRow>) => !!basic || !!s.tier;
  const recommended = scoredBuilds.filter(s => rated(s) && isStandardBuild(s.row.key)).slice(0, 5);
  const topItems = scoredItems.filter(s => rated(s) && kindOf(s.row.key) === 'standard').slice(0, 5);
  // Artefakte/Embleme: die meistgespielten (User 19.10.2026).
  const mostPlayed = (b: ItemBucket) => scoredItems.filter(s => kindOf(s.row.key) === b).sort((a, z) => z.row.games - a.row.games).slice(0, 5);

  const present = new Set(scoredItems.map(s => kindOf(s.row.key)));
  const kinds = UNIT_ITEM_KINDS.filter(k => present.has(k));

  return {
    scoredItems, scoredBuilds, tabs, recommended, topItems,
    artifacts: mostPlayed('artifact'), emblems: mostPlayed('emblem'), kinds,
  };
}

/** Ohne Explorer gibt es weder Stufe noch Place Change noch Siegrate: nach Spielen. */
export function unitBuildSortFor(basic: boolean, chosen: UnitBuildSort): UnitBuildSort {
  return basic && (chosen === 'score' || chosen === 'pc' || chosen === 'top1') ? 'games' : chosen;
}

/** Reihenfolge der Tabelle je Sortierung (Array.sort ist stabil: Gleichstand bleibt in Stufen-Reihenfolge). */
export function unitBuildSorter(sort: UnitBuildSort): (a: Scored<UnitBuildRow>, b: Scored<UnitBuildRow>) => number {
  return (a, b) => {
    switch (sort) {
      case 'avg': return a.row.avg - b.row.avg;
      case 'pc': return (a.pc ?? 99) - (b.pc ?? 99);
      case 'top4': return b.row.top4 - a.row.top4;
      case 'top1': return (b.row.top1 ?? -1) - (a.row.top1 ?? -1);
      case 'games': return b.row.games - a.row.games;
      default: return b.score - a.score;
    }
  };
}

/** 4★ nur, wenn es die Stufe fuer diese Unit in den Daten gibt (Review 19.10.). */
export function unitStarOptions(stars: ExplorerResponse | null, unitId: string): (number | null)[] {
  return (stars?.rows ?? []).some(r => r.key === unitId && r.sub === 4 && r.games > 0)
    ? [null, 1, 2, 3, 4] : [null, 1, 2, 3];
}

// ─── Sterne-Verteilung (Seitenleiste) ───────────────────────────────────────

export interface UnitStarDistRow { sub: number; games: number; avg: number | null; top4: number | null }

/** Zeilen der Sterne-Karte: Tages-Statistik (`basic`, ohne Ø je Stufe) oder Explorer. */
export function unitStarDistRows(
  unitId: string,
  stars: ExplorerResponse | null,
  basic: { star: number; games: number }[] | null,
): UnitStarDistRow[] {
  return basic
    ? basic.map(b => ({ sub: b.star, games: b.games, avg: null, top4: null }))
    : (stars?.rows ?? []).filter(r => r.key === unitId && r.sub != null)
      .map(r => ({ sub: r.sub!, games: r.games, avg: r.avg, top4: r.top4 })).sort((a, b) => a.sub - b.sub);
}

/** Anteil wie auf der Karte: unter 0,1 % als „<0,1%", unter 10 % eine Nachkommastelle. */
export function starShareLabel(share: number): string {
  return share < 0.001 ? '<0,1%' : `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`;
}

// ─── Item-Plaetze (Seitenleiste) ────────────────────────────────────────────

export type UnitSlotEntry = { item: string; count: number };
export type UnitSlotData = { total: number; entries: UnitSlotEntry[] };

export interface UnitItemSlotsView {
  /** Gezeigter Stern als Schluessel ("1".."4"). */
  tier: string;
  /** Platz "0" = erstes Item, "1" = zweites, sonst drittes; je bis 3 Items. */
  slots: { si: string; total: number; entries: UnitSlotEntry[] }[];
}

/** Welche Items zuerst gebaut werden: gewaehlter Stern, sonst der mit den meisten Spielen. null = Karte fehlt. */
export function unitItemSlots(
  slotsByTier: Record<string, Record<string, UnitSlotData>> | null | undefined,
  starGames: Record<string, number> | null | undefined,
  star: number | null,
): UnitItemSlotsView | null {
  if (!slotsByTier) return null;
  const games = (k: string) => starGames?.[k] ?? 0;
  const tier = star && slotsByTier[String(star)]
    ? String(star)
    : (Object.keys(slotsByTier).sort((a, b) => games(b) - games(a) || a.localeCompare(b))[0] || null);
  const slots = tier ? slotsByTier[tier] : null;
  const idx = slots ? Object.keys(slots).sort() : [];
  if (!tier || !idx.length) return null;
  return {
    tier,
    slots: idx.map(si => ({ si, total: slots![si]?.total || 1, entries: (slots![si]?.entries || []).slice(0, 3) })),
  };
}
