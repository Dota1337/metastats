import { NextRequest, NextResponse } from 'next/server';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { refreshPlayerCache, loadCachedMatches, listCachedSets } from '../../../lib/tft-player-cache';
import { ensureRankHistoryBackfilled, type SeasonRank } from '../../../lib/tft-rank-history';
import { liveRankSet } from '../../../lib/tft-set-state-server';
import { getAccountRouting, parseRegion } from '../../../lib/regions';
import { isExcludedUnit } from '../../../lib/tft-excluded';
import { supabaseAdmin } from '../../../lib/supabase';
import { riotFetch } from '../../../lib/riot-fetch';
import { checkRateLimit } from '../../../lib/rate-limit';

// Player season-stats endpoint.
// Reads from tft_player_match_cache. On every request we refresh the cache
// against Riot (incremental — only new matches are fetched), then aggregate
// from the cache.
//
// First-ever visit for a player: ~50s wall time (Riot's 200/10s match-detail
// method limit caps the burst). Every visit after that: ~1-2s because we
// only fetch the handful of new matches since last visit.
//
// Side effect: the cache survives Riot's per-puuid 1000-id history cap. Once
// a match is cached we keep it, so the stats can include games older than
// what Riot's match-v1 list still returns.

export const maxDuration = 60;

const STANDARD_RANKED_QUEUE = 1100;

function getCurrentSet(): number | null {
  try {
    const path = join(process.cwd(), 'public', 'tft-set.json');
    if (!existsSync(path)) return null;
    const meta = JSON.parse(readFileSync(path, 'utf8'));
    return typeof meta?.setNumber === 'number' ? meta.setNumber : null;
  } catch {
    return null;
  }
}

// Riot-PUUIDs sind 78 Zeichen; der Rahmen ist bewusst weiter (wie live-game/ranks).
const PUUID_RE = /^[A-Za-z0-9_-]{20,100}$/;

export async function GET(request: NextRequest) {
  // Erstbesuch eines Spielers holt bis zu 1000 Matches mit dem TFT-
  // Produktionsschluessel — ohne Bremse koennte ein Aufrufer mit wechselnden
  // Kennungen das Riot-Kontingent der Box leerziehen.
  const limited = checkRateLimit(request, { key: 'tft-player-stats', max: 30, windowMs: 60_000 });
  if (limited) return limited;
  const { searchParams } = new URL(request.url);
  const puuid = searchParams.get('puuid');
  const region = parseRegion(searchParams.get('region'), { fallback: 'euw1' });
  const apiKey = process.env.RIOT_API_KEY_TFT;
  if (!apiKey) return NextResponse.json({ error: 'Riot API Key fehlt' }, { status: 503 });
  if (!puuid) return NextResponse.json({ error: 'puuid required' }, { status: 400 });
  if (!PUUID_RE.test(puuid)) {
    return NextResponse.json({ error: 'puuid invalid', code: 'bad_puuid' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  if (!region) {
    return NextResponse.json(
      { error: 'Ungültige Region', code: 'bad_region' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const currentSet = getCurrentSet();
  // ?set=16 lets the page switch to a previous set without re-fetching Riot —
  // the cache already holds every Set N match that ever survived a refresh.
  // Defaults to the current set so existing callers keep working.
  const setParam = searchParams.get('set');
  const targetSet = setParam != null && setParam !== '' && Number.isFinite(Number(setParam))
    ? Number(setParam)
    : currentSet;

  // 1) Refresh cache only when we're asking for the current set — for past
  // sets the cache is the source of truth (Riot's history no longer
  // contains those matches at scale).
  if (targetSet === currentSet) {
    try {
      // fresh=1: Aktualisieren-Knopf im Spielerkopf — neue Spiele schon nach 1 statt
      // 5 min nachladen. Notschalter PROFILE_REFRESH=0.
      const fresh = searchParams.get('fresh') === '1' && process.env.PROFILE_REFRESH !== '0';
      await refreshPlayerCache(puuid, region, { riotApiKey: apiKey, ...(fresh ? { maxStaleMinutes: 1 } : {}) });
    } catch (e: any) {
      console.error('[tft/player-stats] cache refresh failed:', e?.message);
      return NextResponse.json({ error: 'cache refresh failed' }, { status: 502 });
    }
  }

  // 2) Read the player's cached matches for the target set + Solo Ranked.
  const cached = await loadCachedMatches(puuid, {
    setNumber: targetSet,
    queueId: STANDARD_RANKED_QUEUE,
  });

  // 3) Available sets — every Set N that has any cached match. UI uses this
  // to show only the pills the player actually has data for.
  const availableSets = await listCachedSets(puuid);

  // 4) Historical season ranks — backfilled once from metatft, cached
  // forever in our own table. We need the player's Riot ID (gameName +
  // tagLine) for the metatft URL; cheaper to look it up here than to
  // require the frontend to pass it on every call.
  // Set des Live-Rangs dieser Region; undefined = kein Zustand gefuehrt.
  const rankedSet = await liveRankSet(region);
  let seasonRanks: SeasonRank[] = [];
  try {
    const regional = getAccountRouting(region);
    const accRes = await riotFetch(
      `https://${regional}.api.riotgames.com/riot/account/v1/accounts/by-puuid/${encodeURIComponent(puuid)}`,
      apiKey,
    );
    if (accRes.ok) {
      const acc = await accRes.json();
      seasonRanks = await ensureRankHistoryBackfilled(
        puuid, region, acc.gameName || '', acc.tagLine || '',
      );
    }
  } catch (e) {
    // Backfill failures are non-fatal — endpoint still returns current-set stats.
    console.warn('rank-history backfill error:', e);
  }

  // Season aggregate — depth metrics the Hetzner crawler precomputes into
  // tft_player_season_stats (consistency, streaks, comp diversity, meta/item
  // discipline). These can't be cheaply recomputed from the per-match cache
  // (meta_pick_share / item_slam_score / dominant_share need the knowledge
  // graph + comp classification), so we read the precomputed row and surface
  // it as `seasonAggregate` alongside the live numbers. Used by both the
  // cached-match path (enrichment) and the no-cache fallback (headline source).
  const { data: seasonRow } = await supabaseAdmin
    .from('tft_player_season_stats')
    .select('sample_size, avg_placement, top4_rate, top1_rate, bottom4_rate, placement_stddev, best_top4_streak, unique_comps, dominant_share, meta_pick_share, item_slam_score')
    .eq('puuid', puuid)
    .eq('region', region)
    .eq('set_number', targetSet)
    .maybeSingle();

  const seasonAggregate = seasonRow && seasonRow.sample_size > 0
    ? {
        sampleSize: seasonRow.sample_size,
        bottom4Rate: Number(seasonRow.bottom4_rate) || 0,
        placementStddev: Number(seasonRow.placement_stddev) || 0,
        bestTop4Streak: Number(seasonRow.best_top4_streak) || 0,
        uniqueComps: Number(seasonRow.unique_comps) || 0,
        dominantShare: Number(seasonRow.dominant_share) || 0,
        // null = der Sammler konnte den Wert nicht bilden (zu wenige Comps /
        // Items). Nicht zu 0 machen, sonst zeigt die Seite 0 % statt „—".
        metaPickShare: numOrNull(seasonRow.meta_pick_share),
        itemSlamScore: numOrNull(seasonRow.item_slam_score),
      }
    : null;

  if (cached.length === 0) {
    // Fallback path: the new Hetzner-side crawler writes to the Hetzner
    // Postgres match cache, not to Supabase. For players who've only been
    // touched by that pipeline (most of the current player base post-
    // backfill), there's no match-level data here — but the synced
    // tft_player_season_stats row holds every aggregate the compare /
    // player pages need. Return that instead of an empty hasStats:false
    // payload so the UI can still render the headline numbers.
    if (seasonRow && seasonRow.sample_size > 0) {
      return NextResponse.json({
        hasStats: true,
        statsSource: 'season_aggregate',         // signal to the UI: no per-match detail
        region,
        puuid,
        set: targetSet,
        currentSet,
        availableSets,
        seasonRanks,
        ...(rankedSet !== undefined ? { rankedSet } : {}),
        totalMatches: seasonRow.sample_size,
        avgPlacement: Number(seasonRow.avg_placement) || 0,
        top4Rate: Number(seasonRow.top4_rate) || 0,
        top1Rate: Number(seasonRow.top1_rate) || 0,
        seasonAggregate,
        // No per-match data → distribution + averages + top units unavailable
        placementDistribution: [0, 0, 0, 0, 0, 0, 0, 0],
        averages: { level: 0, goldLeft: 0, eliminations: null, damage: null, lastRound: 0 },
        scores: {},
        topUnits: [],
        topTraits: [],
      });
    }

    return NextResponse.json({
      hasStats: false,
      region,
      puuid,
      totalMatches: 0,
      set: targetSet,
      currentSet,
      availableSets,
      seasonRanks,
      ...(rankedSet !== undefined ? { rankedSet } : {}),
    });
  }

  // 3) Aggregate.
  let games = 0;
  let sumPlacement = 0;
  let top4 = 0;
  let top1 = 0;
  let sumLevel = 0;
  let sumGoldLeft = 0;
  let sumEliminations = 0;
  let sumDamage = 0;
  let sumLastRound = 0;
  const placementCounts = [0, 0, 0, 0, 0, 0, 0, 0];

  const unitGames = new Map<string, { games: number; sumPlace: number; top4: number }>();
  const traitGames = new Map<string, { games: number; sumPlace: number; top4: number }>();

  for (const m of cached) {
    const placement = m.placement;
    games++;
    sumPlacement += placement;
    if (placement <= 4) top4++;
    if (placement === 1) top1++;
    if (placement >= 1 && placement <= 8) placementCounts[placement - 1]++;
    sumLevel += m.level;
    sumGoldLeft += m.gold_left;
    sumEliminations += m.players_eliminated;
    sumDamage += m.total_damage;
    sumLastRound += m.last_round;

    for (const u of m.units || []) {
      // Unit shape differs by writer: the Hetzner crawler stores characterId,
      // the legacy Vercel path stores character_id. Read both — otherwise a
      // Hetzner-sourced player's top-units come back near-empty (only the rare
      // legacy-shape match counts), e.g. Nunu showing 1 instead of 133 games.
      const cid = u.characterId ?? u.character_id;
      if (!cid || isExcludedUnit(cid)) continue;
      const e = unitGames.get(cid) || { games: 0, sumPlace: 0, top4: 0 };
      e.games++;
      e.sumPlace += placement;
      if (placement <= 4) e.top4++;
      unitGames.set(cid, e);
    }
    for (const t of m.traits || []) {
      if (!t?.name) continue;
      const key = `${t.name}@${t.tier_current ?? 0}`;
      const e = traitGames.get(key) || { games: 0, sumPlace: 0, top4: 0 };
      e.games++;
      e.sumPlace += placement;
      if (placement <= 4) e.top4++;
      traitGames.set(key, e);
    }
  }

  function topN<T extends { games: number; sumPlace: number; top4: number }>(
    map: Map<string, T>, n: number, keyName: string,
  ) {
    return [...map.entries()]
      .filter(([, v]) => v.games >= 3)
      .sort((a, b) => b[1].games - a[1].games)
      .slice(0, n)
      .map(([key, v]) => ({
        [keyName]: key,
        games: v.games,
        avgPlacement: v.sumPlace / v.games,
        top4Rate: v.top4 / v.games,
      }));
  }

  const avgPlacement = sumPlacement / games;
  const avgLevel = sumLevel / games;
  const avgGoldLeft = sumGoldLeft / games;
  // Set 18: Riot liefert total_damage_to_players und players_eliminated bei
  // allen Spielern als 0. Summe 0 ueber alle Spiele heisst „fehlt", nicht
  // „kein Schaden" — dann null, die Seite zeigt „—" (wie comps/route.ts).
  const avgEliminations = sumEliminations > 0 ? sumEliminations / games : null;
  const avgDamage = sumDamage > 0 ? sumDamage / games : null;
  const avgLastRound = sumLastRound / games;

  const scores = {
    tempo:       clamp01((avgLevel - 6) / 3) * 100,
    // Eco-Mastery — replaces "Aggression" because that one correlated too
    // tightly with Tempo (both = "how hard do you push the game?").
    // Low avgGoldLeft = clean slam-out; high = died holding money (over-econ
    // or all-in lost early). Anchor 5g → 100, 25g → 0 covers the typical
    // top-tier (8-12g) to beginner (30-50g) spread.
    eco:         clamp01(1 - (avgGoldLeft - 5) / 20) * 100,
    damage:      avgDamage == null ? null : clamp01(avgDamage / 200) * 100,
    survival:    clamp01((9 - avgPlacement) / 8) * 100,
    consistency: (top4 / games) * 100,
  };

  const extras = searchParams.get('extras') === '1'
    ? await buildCompareExtras(cached, puuid, region, apiKey, targetSet === currentSet)
    : undefined;

  return NextResponse.json({
    hasStats: true,
    region,
    puuid,
    set: targetSet,
    currentSet,
    availableSets,
    seasonRanks,
    ...(rankedSet !== undefined ? { rankedSet } : {}),
    ...(extras ? { extras } : {}),
    totalMatches: games,
    avgPlacement,
    top4Rate: top4 / games,
    top1Rate: top1 / games,
    seasonAggregate,
    placementDistribution: placementCounts,
    averages: {
      level: avgLevel,
      goldLeft: avgGoldLeft,
      eliminations: avgEliminations,
      damage: avgDamage,
      lastRound: avgLastRound,
    },
    scores,
    topUnits: topN(unitGames, 15, 'character_id').map((u: any) => ({
      characterId: u.character_id, games: u.games, avgPlacement: u.avgPlacement, top4Rate: u.top4Rate,
    })),
    topTraits: topN(traitGames, 5, 'key'),
  });
}

// Nur fuer /tft/compare (?extras=1). Alles aus denselben Zeilen wie die
// Kopfzahlen, damit kein Block eine andere Spielzahl zeigt als der Rest —
// seasonAggregate zaehlt z.B. 198 statt 210 Spiele. Inaktive Traits liegen im
// Speicher des Hetzner-Sammlers mit (style 0) und werden hier ausgefiltert.
const MIN_GAMES_FOR_AVG = 10;

async function buildCompareExtras(
  cached: Awaited<ReturnType<typeof loadCachedMatches>>,
  puuid: string, region: string, apiKey: string, isCurrentSet: boolean,
) {
  const rows = [...cached].sort((a, b) => b.game_datetime - a.game_datetime);
  const n = rows.length;
  const recent = rows.map(m => ({ id: m.match_id, p: m.placement, t: m.game_datetime, lvl: m.level }));

  const mean = rows.reduce((s, m) => s + m.placement, 0) / n;
  const stddev = Math.sqrt(rows.reduce((s, m) => s + (m.placement - mean) ** 2, 0) / n);
  let streak = 0, bestStreak = 0;
  for (const m of [...rows].reverse()) {
    streak = m.placement <= 4 ? streak + 1 : 0;
    if (streak > bestStreak) bestStreak = streak;
  }
  const avgLastRound = rows.reduce((s, m) => s + (m.last_round || 0), 0) / n;

  const levelDist = { le7: 0, l8: 0, l9: 0, l10: 0 };
  for (const m of rows) {
    if (m.level >= 10) levelDist.l10++;
    else if (m.level === 9) levelDist.l9++;
    else if (m.level === 8) levelDist.l8++;
    else levelDist.le7++;
  }

  const traitMap = new Map<string, { games: number; sumPlace: number }>();
  const unitMap = new Map<string, { games: number; sumPlace: number; star3: number }>();
  for (const m of rows) {
    const seenT = new Set<string>();
    for (const t of m.traits || []) {
      if (!t?.name || (t.style ?? 0) <= 0 || seenT.has(t.name)) continue;
      seenT.add(t.name);
      const e = traitMap.get(t.name) || { games: 0, sumPlace: 0 };
      e.games++; e.sumPlace += m.placement;
      traitMap.set(t.name, e);
    }
    const seenU = new Set<string>();
    for (const u of m.units || []) {
      const cid = u.characterId ?? u.character_id;
      if (!cid || isExcludedUnit(cid) || seenU.has(cid)) continue;
      seenU.add(cid);
      const e = unitMap.get(cid) || { games: 0, sumPlace: 0, star3: 0 };
      e.games++; e.sumPlace += m.placement;
      if ((u.tier ?? 1) >= 3) e.star3++;
      unitMap.set(cid, e);
    }
  }
  const avgOrNull = (e: { games: number; sumPlace: number }) =>
    e.games >= MIN_GAMES_FOR_AVG ? e.sumPlace / e.games : null;
  const traits = [...traitMap.entries()]
    .sort((a, b) => b[1].games - a[1].games).slice(0, 6)
    .map(([name, e]) => ({ name, games: e.games, share: e.games / n, avgPlacement: avgOrNull(e) }));
  const units = [...unitMap.entries()]
    .sort((a, b) => b[1].games - a[1].games).slice(0, 8)
    .map(([characterId, e]) => ({
      characterId, games: e.games, share: e.games / n, avgPlacement: avgOrNull(e), star3Rate: e.star3 / e.games,
    }));

  // Live-Rang: ein Riot-Aufruf. Der Marktwert-Snapshot traegt den LP-Stand vom
  // Vortag (gemessen 669 gegen live 1043).
  let rank: { tier: string; rank: string; lp: number } | null = null;
  if (isCurrentSet) {
    try {
      const r = await riotFetch(`https://${region}.api.riotgames.com/tft/league/v1/by-puuid/${encodeURIComponent(puuid)}`, apiKey);
      if (r.ok) {
        const all = await r.json();
        const solo = Array.isArray(all) ? all.find((x: { queueType?: string }) => x.queueType === 'RANKED_TFT') : null;
        if (solo) rank = { tier: solo.tier, rank: solo.rank, lp: solo.leaguePoints ?? 0 };
      }
    } catch { /* Rang ist Zusatz, kein Grund fuer einen Fehler */ }
  }

  return { recent, stddev, bestTop4Streak: bestStreak, avgLastRound, levelDist, traits, units, rank };
}

function numOrNull(v: unknown): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.max(0, Math.min(1, x));
}
