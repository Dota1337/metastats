// Spieler-Auswahl des Ranglisten-Sammlers (aus collect-tft-allranks.mjs
// herausgeloest, Teil 3): der Nachtlauf und die 3-Stunden-Stuecke muessen
// dieselben Raenge mit denselben Stichproben ziehen, sonst passen die Zahlen
// eines Stuecks nicht zum vollen Tag (data-skeptic 01.12.2026).
//
// Unveraendert gegenueber dem alten Code: Reihenfolge (Challenger → Iron),
// Seiten, Abbruchgrenzen. Neu ist nur `count` = wins + losses aus dem
// Liga-Eintrag — die Zahl der gewerteten Spiele, an der ein Stueck erkennt,
// ob ein Spieler seit dem letzten Stueck gespielt hat (Probe 01.12.2026:
// 40 von 40 Spielern stimmten mit den neuen Ranglisten-Spielen ueberein).

// Iron is intentionally skipped — too few games per day for meaningful
// per-region stats below Bronze.
export const DEFAULT_SAMPLE_SIZES = Object.freeze({
  BRONZE: 150,
  SILVER: 200,
  GOLD: 250,
  PLATINUM: 300,
  EMERALD: 400,
  DIAMOND: 1000,
});

/** wins + losses eines Liga-Eintrags, null wenn Riot sie nicht liefert. */
export function rankedCount(e) {
  const w = Number(e?.wins);
  const l = Number(e?.losses);
  return Number.isFinite(w) && Number.isFinite(l) ? w + l : null;
}

/**
 * @param {{ rl: (url: string) => Promise<any>, region: string,
 *   sampleSizes?: Record<string, number>, log?: (msg: string) => void }} o
 */
export function createDiscovery({ rl, region, sampleSizes = DEFAULT_SAMPLE_SIZES, log = console.log }) {
  async function fetchApex(tier) {
    const data = await rl(`https://${region}.api.riotgames.com/tft/league/v1/${tier}`);
    if (!data || data._status) return [];
    return (data.entries || []).map(e => ({ puuid: e.puuid, lp: e.leaguePoints, tier: tier.toUpperCase(), division: e.rank || 'I', count: rankedCount(e) }));
  }

  async function fetchEntries(tier, division, page) {
    const data = await rl(`https://${region}.api.riotgames.com/tft/league/v1/entries/${tier}/${division}?page=${page}`);
    if (!data || data._status) return [];
    return (data || []).map(e => ({ puuid: e.puuid, lp: e.leaguePoints, tier, division: e.rank || division, count: rankedCount(e) }));
  }

  // Sample the top N players of a tier by walking divisions I -> IV across page=1.
  // Riot returns 200 entries / page; the first page of division I is essentially
  // "the strongest of that tier". For rough representativeness this is enough —
  // we're not trying to enumerate every Iron player.
  async function sampleTier(tier, target) {
    const divs = ['I', 'II', 'III', 'IV'];
    const perDiv = Math.ceil(target / divs.length);
    const out = [];
    for (const div of divs) {
      let page = 1;
      while (out.filter(e => e.tier === tier).length < (out.length + perDiv) && page <= 3) {
        const batch = await fetchEntries(tier, div, page);
        if (batch.length === 0) break;
        for (const e of batch) {
          if (e.puuid && !out.some(x => x.puuid === e.puuid)) out.push(e);
          if (out.length >= target) return out.slice(0, target);
        }
        page++;
      }
      if (out.length >= target) break;
    }
    return out.slice(0, target);
  }

  async function discoverPlayers() {
    const all = [];
    log('[discovery] Apex tiers');
    for (const tier of ['challenger', 'grandmaster', 'master']) {
      const entries = await fetchApex(tier);
      log(`  ${tier}: ${entries.length}`);
      all.push(...entries);
    }
    for (const tier of ['DIAMOND', 'EMERALD', 'PLATINUM', 'GOLD', 'SILVER', 'BRONZE', 'IRON']) {
      const target = sampleSizes[tier];
      if (!target) continue;
      log(`[discovery] ${tier} target=${target}`);
      const sample = await sampleTier(tier, target);
      log(`  ${tier}: ${sample.length}`);
      all.push(...sample);
    }
    return all;
  }

  return { discoverPlayers };
}

/** Doppelte PUUIDs raus, die erste (hoechster Rang) gewinnt — wie bisher im Sammler. */
export function uniqueByPuuid(players) {
  const byPuuid = {};
  for (const p of players) {
    if (!byPuuid[p.puuid]) byPuuid[p.puuid] = p;
  }
  return { byPuuid, unique: Object.values(byPuuid) };
}

/**
 * Spiel-IDs in der Reihenfolge des Sammlers: Spieler in Auswahl-Reihenfolge,
 * je Spieler Riots Reihenfolge, das erste Auftreten zaehlt. Der Rang eines
 * Spiels ist der Rang des ersten Spielers, der es gefunden hat (= hoechster).
 * @param {Array<{ puuid: string, tier: string }>} players
 * @param {(p: any, i: number) => string[] | null | undefined} idsOf
 */
export function buildMatchOrder(players, idsOf) {
  const order = [];
  const tierOf = new Map();
  players.forEach((p, i) => {
    for (const id of idsOf(p, i) || []) {
      if (tierOf.has(id)) continue;
      tierOf.set(id, String(p.tier || '').toLowerCase());
      order.push(id);
    }
  });
  return { order, tierOf };
}
