// Aktualisieren im TFT-Spielerkopf: frische Antwort von /api/tft/summoner in das
// gezeigte Profil uebernehmen. Was Riot gerade nicht geliefert hat (`missing`),
// bleibt wie gezeigt — sonst stuende dort nach einem Riot-Aussetzer „Unranked“.

export interface TftProfileData {
  summoner: { name: string; puuid: string; profileIconId: number | null; summonerLevel: number | null; tier: string | null; rank: string | null };
  ranked: { tier?: string; rank?: string; leaguePoints?: number; wins?: number; losses?: number } | null;
  /** Set, zu dem der Live-Rang gehoert; null = Rangliste gerade zurueckgesetzt. */
  rankedSet?: number | null;
  /** Platz in der Rangliste der Region; fehlt = unbekannt, null = kein Rang. */
  ladder?: { place: number; total: number | null } | null;
  matchIds: string[];
  region: string;
  /** Gewaehltes Banner; fehlt = unbekannt, null = keins. */
  banner?: string | null;
  missing?: ('summoner' | 'ranked' | 'matches')[];
}

export function mergeRefreshed(now: TftProfileData, next: TftProfileData): TftProfileData {
  const lost = new Set(next.missing ?? []);
  const rank = lost.has('ranked') ? now : next;
  const icon = lost.has('summoner') ? now : next;
  const sameRank = now.ranked?.tier === next.ranked?.tier && now.ranked?.rank === next.ranked?.rank
    && now.ranked?.leaguePoints === next.ranked?.leaguePoints;
  return {
    ...next,
    summoner: {
      ...next.summoner,
      profileIconId: icon.summoner.profileIconId, summonerLevel: icon.summoner.summonerLevel,
      tier: rank.summoner.tier, rank: rank.summoner.rank,
    },
    ranked: rank.ranked,
    rankedSet: rank.rankedSet,
    // Der alte Platz gilt nur zum alten Rang weiter.
    ladder: lost.has('ranked') || (next.ladder === undefined && sameRank) ? now.ladder : next.ladder,
    matchIds: lost.has('matches') ? now.matchIds : next.matchIds,
    // Ein eben gespeichertes Banner nie mit einer aelteren Antwort ueberschreiben.
    banner: now.banner !== undefined ? now.banner : next.banner,
  };
}
