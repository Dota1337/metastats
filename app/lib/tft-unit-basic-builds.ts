// Build- und Item-Tabellen der Unit-Seite aus der Tages-Statistik
// (/api/tft/units?id=…), wenn der Data Explorer dazu keine oder kaum Bretter
// hat: Gold/Silber/Bronze kennt er nicht (Raenge erst ab Smaragd), und am
// Set-Start fuellt sich sein Vorrat erst ueber Tage (04.12.2026: 306 Bretter im
// ganzen Vorrat, Olaf 36 gegen 175.047 Tagesspiele). Bis 02.12.2026 standen dort
// leere Tabellen, bis 04.12.2026 bei „kaum“ Brettern ebenfalls.
//
// Ohne Stufe und Place Change: die vergleichen im Explorer Bretter mit gleich
// vielen Items. Hier waere der Bezug jede Kopie der Unit, auch die ohne Items —
// fast jedes Item saehe gut aus. Reihenfolge nach Spielen.
import type { TierBucket } from './tft-tier-bucket';
import type { Scored, ScoreRow } from './tft-unit-build-score';

/** Was die Tabellen je Zeile brauchen; eine ExplorerRow passt darauf. */
export interface UnitBuildRow extends ScoreRow { top4: number; top1: number | null }

export interface UnitRefSummary { games: number; avg: number | null; top4: number | null; top1: number | null }

export interface UnitBasicBuilds {
  summary: UnitRefSummary;
  items: Scored<UnitBuildRow>[];
  builds: Scored<UnitBuildRow>[];
  stars: { star: number; games: number }[];
}

interface StatRow { games: number; avgPlacement: number; top4Rate: number }

export interface UnitBasicSource {
  games: number;
  avgPlacement: number | null;
  top4Rate: number | null;
  top1Rate: number | null;
  topItems?: ({ item: string } & StatRow)[] | null;
  topItemSets?: ({ items: string[] } & StatRow)[] | null;
  starGames?: Record<string, number> | null;
}

/** Unter diesem Anteil der Tagesspiele gilt der Explorer als duenn. Normalbetrieb
 *  (Set 18) lag je Unit bei 0,95 (alle Raenge, 46 Tage), im schlechtesten Fall
 *  (kleine Region, 7 Tage, frischer Patch) um 0,011; kaputter Vorrat 0,0002.
 *  0 = nur noch bei 0 Brettern umschalten (Verhalten bis 04.12.2026). */
export const EXPLORER_MIN_SHARE = 0.005;
/** Darunter vergleicht die Seite nicht: bei wenigen Tagesspielen ist der Anteil Zufall. */
export const EXPLORER_MIN_DAILY_GAMES = 500;

/** Explorer kennt nur einen Bruchteil der Spiele, die die Tages-Statistik zaehlt. */
export function explorerTooThin(explorerGames: number, dailyGames: number): boolean {
  if (!(dailyGames >= EXPLORER_MIN_DAILY_GAMES)) return false;
  return explorerGames < dailyGames * EXPLORER_MIN_SHARE;
}

/** Raenge, die der Explorer nicht kennt: seine Antwort waere die aller Raenge. */
export function isBelowExplorerRanks(bucket: TierBucket): boolean {
  return bucket === 'gold' || bucket === 'silver' || bucket === 'bronze';
}

export function unitBasicBuilds(u: UnitBasicSource): UnitBasicBuilds | null {
  if (!(u.games > 0)) return null;
  const row = (key: string, s: StatRow): Scored<UnitBuildRow> => ({
    row: { key, games: s.games, avg: s.avgPlacement, half: 0, top4: s.top4Rate, top1: null },
    pc: null, share: s.games / u.games, score: s.games, tier: null,
  });
  const byGames = (a: Scored<UnitBuildRow>, b: Scored<UnitBuildRow>) =>
    b.row.games - a.row.games || (a.row.key < b.row.key ? -1 : 1);
  return {
    summary: { games: u.games, avg: u.avgPlacement, top4: u.top4Rate, top1: u.top1Rate },
    items: (u.topItems ?? []).filter(i => i.games > 0).map(i => row(i.item, i)).sort(byGames),
    builds: (u.topItemSets ?? []).filter(s => s.games > 0 && s.items.length > 0).map(s => row(s.items.join('|'), s)).sort(byGames),
    stars: Object.entries(u.starGames ?? {})
      .map(([star, games]) => ({ star: Number(star), games }))
      .filter(s => Number.isInteger(s.star) && s.star > 0 && s.games > 0)
      .sort((a, b) => a.star - b.star),
  };
}
