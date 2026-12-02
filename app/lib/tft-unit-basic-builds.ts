// Build- und Item-Tabellen der Unit-Seite aus der Tages-Statistik
// (/api/tft/units?id=…), wenn der Data Explorer dazu keine Bretter hat:
// Gold/Silber/Bronze kennt er nicht (Raenge erst ab Smaragd), und am Set-Start
// haelt er bis zum naechsten Nachtlauf noch das alte Set. Bis 02.12.2026 standen
// dort leere Tabellen.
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
