// Reihen der Items-Seite (/tft/items), importfreier Kern: Arten, Sortierungen
// und das Ordnen in Reihen S+ … C plus „—". Die Website (tft-item-tier-rows.ts)
// und die Overwolf-App nutzen ihn; Buchstabe und Art je Item liefert der Aufrufer
// (Website aus dem Asset-Bundle, App fertig vom Server).
import { TIER_LETTERS, TIER_MIN_GAMES, type TierLetter } from './tft-tier-order';

export const ITEM_SORTS = ['avg', 'top4', 'win', 'pick', 'games', 'velocity'] as const;
export type ItemSortBy = (typeof ITEM_SORTS)[number];

export function parseItemSort(v: string | null | undefined): ItemSortBy {
  return ITEM_SORTS.includes(v as ItemSortBy) ? (v as ItemSortBy) : 'avg';
}

// Knoepfe der Items-Seite (User 01.11.2026). Wie tft-item-bucket, aber Traenke
// bekommen einen eigenen Knopf (auch die Radiant-Traenke), und was dort „other"
// heisst, zaehlt als normales Item, damit nichts nur unter „Alle" auftaucht.
export const ITEM_KINDS = ['standard', 'radiant', 'artifact', 'emblem', 'potion'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** Werte einer Zeile fuer Sortierung und Reihen. */
export interface ItemCoreStats {
  id: string;
  games: number;
  avg: number | null;
  top4: number | null;
  win: number | null;
  pick: number | null;
  /**
   * Platz in der Sortierung, vom Server aus den ungerundeten Werten gerechnet
   * (itemSortRanks). Die App bekommt gerundete Zahlen; mit dem Platz ordnet sie
   * Gleichstaende wie die Seite.
   */
  rank?: number;
}

/** Sortierungen mit festem Platz je Zeile (Trending haengt am Δ und rechnet die App). */
export const ITEM_RANKED_SORTS = ['avg', 'top4', 'win', 'pick', 'games'] as const;
export type ItemRankedSort = (typeof ITEM_RANKED_SORTS)[number];

export interface ItemCoreRow<T> {
  tier: TierLetter | null;
  items: T[];
}

// Ohne Wert ans Ende, Gleichstand nach Kennung: sonst springen Kacheln zwischen
// zwei Abrufen.
function compare(a: ItemCoreStats, b: ItemCoreStats, sort: ItemSortBy, deltaOf?: (id: string) => number | null): number {
  const value = (r: ItemCoreStats): number | null => {
    switch (sort) {
      case 'top4': return r.top4 == null ? null : -r.top4;
      case 'win': return r.win == null ? null : -r.win;
      case 'pick': return r.pick == null ? null : -r.pick;
      case 'games': return -r.games;
      // Staerkste Verbesserung zuerst (niedrigerer Ø-Platz ist besser).
      case 'velocity': return deltaOf ? deltaOf(r.id) : null;
      default: return r.avg;
    }
  };
  if (sort !== 'velocity' && a.rank != null && b.rank != null) return a.rank - b.rank;
  const av = value(a);
  const bv = value(b);
  if (av == null && bv == null) return a.id.localeCompare(b.id);
  if (av == null) return 1;
  if (bv == null) return -1;
  return av - bv || a.id.localeCompare(b.id);
}

/** Platz je Kennung in jeder Sortierung, aus ungerundeten Werten (Server). */
export function itemSortRanks(stats: readonly ItemCoreStats[]): Map<string, Record<ItemRankedSort, number>> {
  const out = new Map<string, Record<ItemRankedSort, number>>();
  for (const s of stats) out.set(s.id, { avg: 0, top4: 0, win: 0, pick: 0, games: 0 });
  for (const sort of ITEM_RANKED_SORTS) {
    [...stats].sort((a, b) => compare(a, b, sort)).forEach((s, i) => { out.get(s.id)![sort] = i; });
  }
  return out;
}

// Reihe ohne Buchstaben: Traenke, dann zu wenig Spiele, jeweils nach Spielen. Nach
// Ø stuende die Health Potion vorn — genau der Fall, wegen dem Traenke keinen
// Buchstaben haben.
function unratedBlock(r: ItemCoreStats): number {
  if (/Potion/i.test(r.id)) return 0;
  return r.games >= TIER_MIN_GAMES.items ? 1 : 2;
}

export function groupItemTierRows<T>(
  items: readonly T[],
  o: {
    stats: (it: T) => ItemCoreStats;
    tierOf: (it: T) => TierLetter | null;
    kindOf: (it: T) => ItemKind;
    sort: ItemSortBy;
    deltaOf?: (id: string) => number | null;
  },
): ItemCoreRow<T>[] {
  const byTier = new Map<TierLetter | null, T[]>();
  for (const it of items) {
    const tier = o.tierOf(it);
    const list = byTier.get(tier);
    if (list) list.push(it);
    else byTier.set(tier, [it]);
  }
  const rows: ItemCoreRow<T>[] = [];
  // Gleich viele Spiele (zum Set-Start alle 0): nach Art wie im Art-Filter, dann Kennung.
  const kindRank = (it: T) => ITEM_KINDS.indexOf(o.kindOf(it));
  for (const tier of [...TIER_LETTERS, null]) {
    const list = byTier.get(tier);
    if (!list?.length) continue;
    list.sort(tier
      ? (a, b) => compare(o.stats(a), o.stats(b), o.sort, o.deltaOf)
      : (a, b) => {
        const sa = o.stats(a);
        const sb = o.stats(b);
        return unratedBlock(sa) - unratedBlock(sb) || sb.games - sa.games
          || kindRank(a) - kindRank(b) || sa.id.localeCompare(sb.id);
      });
    rows.push({ tier, items: list });
  }
  return rows;
}
