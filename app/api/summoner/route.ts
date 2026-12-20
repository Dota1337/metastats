import { after, NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin as supabase } from '../../lib/supabase';
import { calculateMarketValue, MV_FORMULA_REV } from '../../lib/marketvalue';
import { processMatch, toLegacyMatchData, extractParticipants, extractBans, extractTeamObjectives, type ExtendedMatchData, type TeamObjectiveCounts } from '../../lib/match-processor';
import { calculateStatsOverview } from '../../lib/stats-categories';

import { getAccountRouting, getRegionalRouting, parseRegion } from '../../lib/regions';
import { riotFetch } from '../../lib/riot-fetch';
import { lolMatchReader } from '../../lib/lol-match-cache';
import { checkRateLimit } from '../../lib/rate-limit';
import { currentSplit, isBeforeSplit, splitForPatch } from '../../lib/seasons';
import { forgetLolName, rememberLolName } from '../../lib/lol-player-names-write';
import { readPlayerBanner, settleBanner, type BannerAnswer } from '../../lib/profile-banner-read';

// Unter so vielen Partien im Split wird kein neuer Marktwert geschrieben; der
// gespeicherte bleibt stehen. Die Formel liefert auch mit 0 Partien einen
// gewerteten Basiswert (marketvalue.ts), das Tor muss deshalb hier sitzen.
const MIN_SPLIT_GAMES = 10;

// Besucher-Kennung fuer „zuletzt gesucht" (recent-players). Das Cookie setzt
// der Browser selbst (HomeClient.tsx: crypto.randomUUID) — nur UUIDs zaehlen,
// und je Spieler bleiben die juengsten MAX_SEARCHED_BY (Sicherheitsdurchsicht
// 24.10.2026; gemessen: hoechstens 6 Eintraege je Spieler).
const VISITOR_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SEARCHED_BY = 100;

function visitorFrom(request: NextRequest): string | null {
  const v = request.cookies.get('visitor_id')?.value;
  return v && VISITOR_RE.test(v) ? v : null;
}

function withVisitor(list: string[] | null | undefined, visitor: string | null): string[] {
  const out = list || [];
  if (!visitor || out.includes(visitor)) return out;
  return [...out, visitor].slice(-MAX_SEARCHED_BY);
}

// Volle Neuberechnung braucht bei Riot-Ueberlast bis ~110 s (6 Pakete × 2
// Wiederholungen); live galt schon 300 s, hier ausdruecklich.
export const maxDuration = 300;

// Zeilen des Strom-Modus (NDJSON, je Zeile ein JSON-Objekt, Kennung X-Summoner-Stream):
// head → matches (je 10er-Paket, nur Anzeige-Spiele) → done | error.
type SummonerLine =
  | { t: 'head'; summoner: Record<string, unknown>; ranked: unknown[]; storedMarketValue: number | null; banner?: string | null }
  | { t: 'matches'; matches: unknown[]; extended: ExtendedMatchData[]; nextStart: number; missing: number }
  | { t: 'done'; body: Record<string, unknown> }
  | { t: 'error'; status: number };

// Strom nur auf Wunsch des Browsers (Spielerseite schickt stream=1). Alle
// anderen Aufrufer — Box-Marktwert-Lauf (refresh-highelo-marketvalues.mjs),
// Schluessel-Probe (refresh-riot-key.mjs), Spielervergleich — bekommen die
// unveraenderte JSON-Antwort. Notschalter LOL_PLAYER_STREAM=0: Parameter wird
// ignoriert; die Seite entscheidet nach der Kennung X-Summoner-Stream und liest sonst JSON.
// refresh=1 (Aktualisieren-Knopf der Spielerseite): immer JSON, Rang schon nach 1 min statt 6 h
// neu bei Riot. Der LoL-Schluessel ist knapp (100 Abrufe je 2 min), deshalb eine Bremse je IP.
// Notschalter PROFILE_REFRESH=0: wie ein gewoehnlicher Seitenaufruf.
export async function GET(request: NextRequest) {
  const params = new URL(request.url).searchParams;
  if (params.get('refresh') === '1') {
    const limited = checkRateLimit(request, { key: 'summoner-refresh', max: 5, windowMs: 60_000 });
    return limited ?? computeSummoner(request);
  }
  const wantsStream = params.get('stream') === '1' && process.env.LOL_PLAYER_STREAM !== '0';
  return wantsStream ? streamSummoner(request) : computeSummoner(request);
}

// Erst wenn die Rechnung den Kopf meldet, wird gestreamt. Alles davor
// (Fehler, falscher Server, gespeicherter Stand) bleibt die normale Antwort.
// Die Rechnung laeuft per after() zu Ende, auch wenn der Browser den Strom
// abbricht — sonst fielen Marktwert, letzte Match-ID und Raenge weg und der
// naechste Besuch rechnete wieder voll.
async function streamSummoner(request: NextRequest): Promise<Response> {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let closed = false;
  const pending: string[] = [];
  const write = (line: SummonerLine) => {
    if (closed) return;
    const text = JSON.stringify(line) + '\n';
    if (!controller) { pending.push(text); return; }
    try { controller.enqueue(encoder.encode(text)); } catch { closed = true; }
  };
  let signalStart: () => void = () => {};
  const started = new Promise<'stream'>((resolve) => { signalStart = () => resolve('stream'); });
  const work = computeSummoner(request, (line) => { write(line); signalStart(); });
  const first = await Promise.race([started, work]);
  if (first !== 'stream') return first;

  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      for (const text of pending.splice(0)) c.enqueue(encoder.encode(text));
    },
    cancel() { closed = true; },
  });
  const finish = work
    .then(async (res) => {
      if (res.status !== 200) {
        console.error(`[summoner] Strom: Rechnung endete mit HTTP ${res.status} nach dem Kopf`);
        write({ t: 'error', status: res.status });
        return;
      }
      // Spiele kamen schon paketweise; done traegt den Rest der JSON-Antwort.
      const data = await res.json();
      delete data.matches;
      delete data.extended;
      write({ t: 'done', body: data });
    })
    .catch((err) => {
      console.error('[summoner] Strom: Fehler nach dem Kopf', err);
      write({ t: 'error', status: 500 });
    })
    .finally(() => {
      if (closed) return;
      closed = true;
      try { controller?.close(); } catch { /* Browser schon weg */ }
    });
  // Eine Sekunde Nachlauf: die Ablage der Spiele (lol-match-cache.ts) schreibt im Hintergrund,
  // und after() wartet nur auf das, was es kennt. Der Browser ist da schon fertig.
  try { after(finish.then(() => new Promise(r => setTimeout(r, 1000)))); } catch { /* ausserhalb eines Requests (Test) */ }
  // text/plain statt application/x-ndjson: nur bekannte Text-Typen werden
  // komprimiert (gemessen lokal: x-ndjson 392 KB unkomprimiert, JSON vorher
  // ~63 KB br). Die Seite erkennt den Strom an X-Summoner-Stream.
  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Summoner-Stream': 'ndjson',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function computeSummoner(request: NextRequest, emit?: (line: SummonerLine) => void): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const name = searchParams.get('name') || '';
  const region = parseRegion(searchParams.get('region'), { fallback: 'euw1' });
  const apiKey = process.env.RIOT_API_KEY!;
  if (!region) {
    return NextResponse.json(
      { error: 'Ungültige Region' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  const regional = getRegionalRouting(region);
  // account-v1 kennt kein sea — OCE/SEA-Konten liegen auf europe.
  const accountCluster = getAccountRouting(region);

  const decoded = decodeURIComponent(name);
  const parts = decoded.split('#');
  const gameName = parts[0].trim();
  const tagLine = parts[1]?.trim() || 'EUW';
  const fullName = `${gameName}#${tagLine}`;

  // Banner des Spielerkopfs: nur fuer die Spielerseite, die als einzige stream=1
  // schickt. Am Parameter festgemacht, nicht an `emit` — sonst schaltete
  // LOL_PLAYER_STREAM=0 die Banner mit ab. Eine Abfrage je Anfrage, gestartet
  // sobald die puuid feststeht; Kopf und Schlusszeile tragen dasselbe Ergebnis.
  const forPlayerPage = searchParams.get('stream') === '1';
  const refresh = searchParams.get('refresh') === '1' && process.env.PROFILE_REFRESH !== '0';
  let bannerJob: Promise<BannerAnswer> | null = null;
  const startBanner = (puuid: string) => { if (forPlayerPage) bannerJob ??= readPlayerBanner('lol', puuid); };

  // Konto liegt auf einem anderen Server als angefragt? Riot weiss es
  // (account-v1 region/by-game); nur wenn Riot nicht antwortet, gilt der
  // gespeicherte Server. Ein Abruf, ohne Wiederholung, eigene Bremse je IP —
  // nicht die ganze Route bremsen, die ruft der Marktwert-Lauf in Serie.
  const otherRegion = async (puuid: string, stored: string | null, playerId?: number): Promise<string | null> => {
    let riot: string | null = null;
    let answered = false;
    if (!checkRateLimit(request, { key: 'summoner-region', max: 20, windowMs: 60_000 })) {
      try {
        const res = await riotFetch(
          `https://${accountCluster}.api.riotgames.com/riot/account/v1/region/by-game/lol/by-puuid/${encodeURIComponent(puuid)}`,
          apiKey, { signal: AbortSignal.timeout(4000) }, 0,
        );
        if (res.ok) {
          riot = parseRegion((await res.json())?.region);
          answered = !!riot;
        }
      } catch {}
    }
    if (answered) {
      // Riot bestaetigt den angefragten Server: gespeicherten Server nachziehen,
      // sonst fragt jeder weitere Aufruf erneut.
      if (riot === region && playerId && stored !== region) {
        await supabase.from('players').update({ region }).eq('id', playerId);
      }
      return riot !== region ? riot : null;
    }
    const fallback = parseRegion(stored);
    return fallback && fallback !== region ? fallback : null;
  };
  const wrongRegion = (other: string) => NextResponse.json(
    { error: 'Spieler auf anderem Server', code: 'wrong_region', region: other },
    { status: 404, headers: { 'Cache-Control': 'no-store' } },
  );

  // Gespeicherten Stand ausliefern (frueher Pfad 4a). riotRefresh: Rang bei Riot
  // nachfragen; im Rueckfall bei Ueberlast aus, der Schluessel ist ja ausgelastet.
  // nameConfirmed: Riot hat fullName eben zu cached.puuid aufgeloest.
  const serveCached = async (cached: any, opts: { riotRefresh: boolean; rateLimited: boolean; nameConfirmed: boolean }) => {
    startBanner(cached.puuid);
    let { data: rankedData } = await supabase
      .from('ranked_stats')
      .select('*')
      .eq('player_id', cached.id);

    // Touch-refresh: if the players row is stale (>6h since last write), pull
    // ranked stats again so LP movements show up without a full recalculation.
    // 6h matches typical solo-queue session length — anything finer would
    // burn API quota for marginal freshness gains. Aktualisieren-Knopf: 1 min.
    const STALE_MS = refresh ? 60_000 : 6 * 60 * 60 * 1000;
    let rankFailed = !opts.riotRefresh;
    const lastUpdate = cached.updated_at ? new Date(cached.updated_at).getTime() : 0;
    const isStale = !lastUpdate || (Date.now() - lastUpdate) > STALE_MS;

    // Trigger fresh fetch if stats are missing OR the row is stale.
    if (opts.riotRefresh && (!rankedData || rankedData.length === 0 || isStale)) {
      try {
        const rankedRes = await riotFetch(`https://${region}.api.riotgames.com/lol/league/v4/entries/by-puuid/${cached.puuid}`, apiKey);
        rankFailed = !rankedRes.ok;
        if (rankedRes.ok) {
          const freshRanked = await rankedRes.json();
          if (Array.isArray(freshRanked)) {
            // Store ranked stats and update player tier
            const soloQ = freshRanked.find((r: any) => r.queueType === 'RANKED_SOLO_5x5');
            const flexQ = freshRanked.find((r: any) => r.queueType === 'RANKED_FLEX_SR');
            const primary = soloQ || flexQ;
            if (primary) {
              await supabase.from('players').update({
                tier: primary.tier,
                rank: primary.rank,
                winrate: Math.round((primary.wins / (primary.wins + primary.losses)) * 100),
                updated_at: new Date().toISOString(),
              }).eq('id', cached.id);
              cached.tier = primary.tier;
              cached.rank = primary.rank;
            } else {
              // Kein Rang (mehr) — Rang leeren und updated_at setzen, damit
              // nicht jeder folgende Aufruf erneut bei Riot fragt.
              await supabase.from('players').update({
                tier: null,
                rank: null,
                winrate: null,
                updated_at: new Date().toISOString(),
              }).eq('id', cached.id);
              cached.tier = null;
              cached.rank = null;
            }
            await saveRanked(cached.id, freshRanked);
            rankedData = freshRanked.map((q: any) => ({
              queue_type: q.queueType, tier: q.tier, rank: q.rank,
              league_points: q.leaguePoints, wins: q.wins, losses: q.losses,
            }));
          }
        }
      } catch { rankFailed = true; }
    }

    const mapped = (rankedData || []).map((r: any) => ({
      queueType: r.queue_type || r.queueType,
      tier: r.tier,
      rank: r.rank,
      leaguePoints: r.league_points ?? r.leaguePoints,
      wins: r.wins,
      losses: r.losses,
    }));

    // Riot hat den Namen gerade zu dieser puuid aufgeloest: gespeicherten Namen
    // nachziehen, sonst findet der Namens-Rueckfall ein umbenanntes Konto unter
    // dem alten Namen — und ein junges updated_at hiesse nichts.
    if (opts.nameConfirmed && String(cached.summoner_name || '').toLowerCase() !== fullName.toLowerCase()) {
      await supabase.from('players').update({ summoner_name: fullName }).eq('id', cached.id);
      cached.summoner_name = fullName;
    }

    // Track visitor
    const visitorId = visitorFrom(request);
    if (visitorId && !(cached.searched_by || []).includes(visitorId)) {
      await supabase.from('players').update({ searched_by: withVisitor(cached.searched_by, visitorId) }).eq('id', cached.id);
    }

    return NextResponse.json({
      summoner: {
        name: cached.summoner_name,
        summonerLevel: cached.summoner_level,
        profileIconId: cached.profile_icon_id,
        puuid: cached.puuid,
        tier: cached.tier,
        rank: cached.rank,
      },
      ranked: mapped,
      matches: [], // loaded via /api/matches
      fromCache: true,
      ...(refresh ? { latestMatchId: cached.summoner_id, refreshed: !rankFailed && !opts.rateLimited } : {}),
      storedMarketValue: cached.market_value,
      ...(await settleBanner(bannerJob)),
      ...(opts.rateLimited ? { rateLimited: true } : {}),
    }, opts.rateLimited || forPlayerPage ? { headers: { 'Cache-Control': 'no-store' } } : undefined);
  };

  try {
    // === Step 1: Resolve account ===
    const accountUrl = `https://${accountCluster}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`;
    let accountRes = await riotFetch(accountUrl, apiKey, {}, 0);
    if (accountRes.status === 429 || accountRes.status >= 500) {
      const stored = await findStoredByName(fullName, region);
      if (stored) return serveCached(stored, { riotRefresh: false, rateLimited: true, nameConfirmed: false });
      // Kein gespeicherter Stand: dann doch nachholen wie bisher.
      if (accountRes.status === 429) accountRes = await riotFetch(accountUrl, apiKey);
    }
    if (!accountRes.ok) {
      // Distinguish error classes so the UI can show meaningful messages
      // and so we don't silently mask a revoked Riot API key as "Spieler nicht gefunden".
      if (accountRes.status === 401 || accountRes.status === 403) {
        return NextResponse.json(
          { error: 'Riot API Key ungültig oder abgelaufen', code: 'riot_auth' },
          { status: 503 }
        );
      }
      if (accountRes.status === 429) {
        return NextResponse.json(
          { error: 'Daten in Kürze wieder verfügbar', code: 'riot_rate_limit' },
          { status: 429 }
        );
      }
      if (accountRes.status === 404) {
        // Riot kennt Name#Tag nicht (mehr): aus dem LoL-Namensverzeichnis,
        // sonst schlaegt die Suche ein umbenanntes Konto weiter vor.
        forgetLolName(gameName, tagLine);
        return NextResponse.json(
          { error: 'Spieler nicht gefunden', code: 'not_found' },
          { status: 404 }
        );
      }
      return NextResponse.json(
        { error: `Riot API Fehler (${accountRes.status})`, code: 'riot_upstream' },
        { status: 502 }
      );
    }
    const account = await accountRes.json();
    startBanner(account.puuid);

    // === Step 2: Load cached player from Supabase ===
    const { data: cached } = await supabase
      .from('players')
      .select('*')
      .eq('puuid', account.puuid)
      .single();

    // Gespeichert auf einem anderen Server: vor allem anderen klaeren. Sonst
    // fragt serveCached den Rang auf dem falschen Server ab, bekommt eine leere
    // Liste und loescht die gespeicherten Raenge.
    if (cached?.region && cached.region !== region) {
      const other = await otherRegion(account.puuid, cached.region, cached.id);
      if (other) return wrongRegion(other);
      // Riot bestaetigt den angefragten Server (Serverwechsel des Kontos).
      cached.region = region;
    }
    // Name (Riots Schreibweise) und Server stehen fest: ins LoL-Namensverzeichnis
    // fuer die Suche. Nach der Antwort, haelt die Route nie auf.
    if (cached) rememberLolName(account, region);

    // === Step 3: Fetch match IDs ===
    // Recent 30 LoL matches (all queues) for display
    const matchListRes = await riotFetch(`https://${regional}.api.riotgames.com/lol/match/v5/matches/by-puuid/${account.puuid}/ids?start=0&count=30`, apiKey, {}, cached ? 0 : undefined);
    // Ohne Spielliste ist "neue Spiele?" unbekannt: gespeicherten Stand zeigen
    // statt mit 0 Spielen neu zu rechnen (und die letzte Match-ID zu verlieren).
    if (!matchListRes.ok && cached) {
      return serveCached(cached, { riotRefresh: false, rateLimited: true, nameConfirmed: true });
    }
    const matchIds: string[] = matchListRes.ok ? await matchListRes.json() : [];
    const latestMatchId = matchIds[0] || null;

    // Check if we have new matches since last calculation
    // summoner_id field stores the last known match ID
    const hasNewMatches = !cached || cached.summoner_id !== latestMatchId;

    // === Step 4a: No new matches → return stored data ===
    if (!hasNewMatches && cached) {
      return serveCached(cached, { riotRefresh: true, rateLimited: false, nameConfirmed: true });
    }

    // === Step 4b: New matches detected → full recalculation ===
    const summonerRes = await riotFetch(`https://${region}.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/${account.puuid}`, apiKey, {}, cached ? 0 : undefined);
    if (!summonerRes.ok) {
      if (summonerRes.status === 404) {
        const other = await otherRegion(account.puuid, cached?.region ?? null);
        if (other) return wrongRegion(other);
        return NextResponse.json({ error: 'Summoner nicht gefunden', code: 'not_found' }, { status: 404 });
      }
      if (cached) return serveCached(cached, { riotRefresh: false, rateLimited: true, nameConfirmed: true });
      return summonerRes.status === 429
        ? NextResponse.json({ error: 'Daten in Kürze wieder verfügbar', code: 'riot_rate_limit' }, { status: 429 })
        : NextResponse.json({ error: `Riot API Fehler (${summonerRes.status})`, code: 'riot_upstream' }, { status: 502 });
    }
    const summoner = await summonerRes.json();
    // Neues Konto: erst hier steht fest, dass es auf diesem Server liegt.
    if (!cached) rememberLolName(account, region);

    const rankedRes = await riotFetch(`https://${region}.api.riotgames.com/lol/league/v4/entries/by-puuid/${account.puuid}`, apiKey);
    // Bei Riot-Fehler sind die Raenge unbekannt, nicht leer: dann nichts
    // ueberschreiben und die gespeicherten ausliefern.
    const rankedOk = rankedRes.ok;
    const ranked = rankedOk ? await rankedRes.json() : [];

    // Strom-Modus: Kopf jetzt schon an die Seite. Ohne Riot-Rang die
    // gespeicherten Raenge, nie [] (sonst zeigte die Seite bis zum Ende „Unranked“).
    if (emit) {
      let headRanked: unknown[] = Array.isArray(ranked) ? ranked : [];
      if (!rankedOk && cached?.id) {
        const { data: storedRanked } = await supabase.from('ranked_stats').select('*').eq('player_id', cached.id);
        headRanked = (storedRanked || []).map((r: { queue_type: string; tier: string; rank: string; league_points: number; wins: number; losses: number }) => ({
          queueType: r.queue_type, tier: r.tier, rank: r.rank,
          leaguePoints: r.league_points, wins: r.wins, losses: r.losses,
        }));
      }
      emit({ t: 'head', summoner: { ...summoner, name: fullName }, ranked: headRanked, storedMarketValue: cached?.market_value ?? null, ...(await settleBanner(bannerJob)) });
    }

    const soloQueue = Array.isArray(ranked)
      ? ranked.find((r: any) => r.queueType === 'RANKED_SOLO_5x5')
      : null;
    const flexQueue = Array.isArray(ranked)
      ? ranked.find((r: any) => r.queueType === 'RANKED_FLEX_SR')
      : null;

    // Determine which queue to use for market value: higher rank wins
    const TIER_VAL: Record<string, number> = {
      IRON: 0, BRONZE: 1, SILVER: 2, GOLD: 3, PLATINUM: 4,
      EMERALD: 5, DIAMOND: 6, MASTER: 7, GRANDMASTER: 8, CHALLENGER: 9,
    };
    const RANK_VAL: Record<string, number> = { IV: 0, III: 1, II: 2, I: 3 };
    const rankScore = (q: any) => q ? (TIER_VAL[q.tier] || 0) * 1000 + (RANK_VAL[q.rank] || 0) * 100 + (q.leaguePoints || 0) : -1;
    const soloScore = rankScore(soloQueue);
    const flexScore = rankScore(flexQueue);
    const primaryQueue = soloScore >= flexScore ? soloQueue : flexQueue;
    const primaryQueueId = soloScore >= flexScore ? 420 : 440; // 420=Solo/Duo, 440=Flex

    // Fetch ranked match IDs for market value (max 60 to stay within rate limits)
    const rankedMatchIds: string[] = [];
    const rankedListRes = await riotFetch(`https://${regional}.api.riotgames.com/lol/match/v5/matches/by-puuid/${account.puuid}/ids?queue=${primaryQueueId}&start=0&count=60`, apiKey);
    if (rankedListRes.ok) {
      const ids: string[] = await rankedListRes.json();
      rankedMatchIds.push(...ids);
    }

    // Merge: display matchIds first (for match history), then ranked matchIds (for market value)
    // Limit total fetches to stay within rate limits (dev key: 100 req/2min)
    const displaySet = new Set(matchIds);
    const rankedOnly = rankedMatchIds.filter(id => !displaySet.has(id));
    // Fetch display matches (30) + up to 30 extra ranked matches = max 60 match detail calls
    const allMatchIdArray = [...matchIds, ...rankedOnly.slice(0, 30)];

    // Extract participant data for detailed match view — je Paket gefuellt
    // (unten), damit der Strom-Modus fertige Spiele schon unterwegs schickt.
    const participantsMap: Record<string, any> = {};
    const bansMap: Record<string, any> = {};
    const objectivesMap: Record<string, TeamObjectiveCounts[]> = {};

    // Helper: convert extended matches to legacy format
    const toLegacy = (m: ExtendedMatchData) => ({
      ...toLegacyMatchData(m),
      participants: participantsMap[m.matchId] || [],
      bans: bansMap[m.matchId] || [],
      teamObjectives: objectivesMap[m.matchId] || [],
      damagePerMinute: m.challenges.damagePerMinute,
      goldPerMinute: m.challenges.goldPerMinute,
      teamDamagePercentage: m.challenges.teamDamagePercentage,
      visionScorePerMinute: m.challenges.visionScorePerMinute,
      turretPlatesTaken: m.challenges.turretPlatesTaken,
      earlyLaningPhaseGoldExpAdvantage: m.challenges.earlyLaningPhaseGoldExpAdvantage,
      maxCsAdvantageOnLaneOpponent: m.challenges.maxCsAdvantageOnLaneOpponent,
      skillshotsDodged: m.challenges.skillshotsDodged,
      outnumberedKills: m.challenges.outnumberedKills,
      survivedSingleDigitHpCount: m.challenges.survivedSingleDigitHpCount,
      maxKillDeficit: m.challenges.maxKillDeficit,
      longestTimeSpentLiving: m.longestTimeSpentLiving,
      totalTimeSpentDead: m.totalTimeSpentDead,
      damageSelfMitigated: m.damageSelfMitigated,
      goldSpent: m.goldSpent,
      damageDealtToObjectives: m.damageDealtToObjectives,
      damageDealtToBuildings: m.damageDealtToBuildings,
      legendaryCount: m.challenges.legendaryCount,
      saveAllyFromDeath: m.challenges.saveAllyFromDeath,
      effectiveHealAndShielding: m.challenges.effectiveHealAndShielding,
      epicMonsterSteals: m.challenges.epicMonsterSteals,
    });

    // Fetch match details (batched)
    const allMatchDetails: any[] = [];
    const matchReader = lolMatchReader(account.puuid);
    for (let batch = 0; batch < allMatchIdArray.length; batch += 10) {
      const batchIds = allMatchIdArray.slice(batch, batch + 10);
      const batchResults = await Promise.all(
        // 404 = gibt es bei Riot nicht (mehr): endgueltig weglassen (undefined),
        // sonst voruebergehend fehlend (null).
        batchIds.map((id) => matchReader.get(id, () => (
          // Spielerseite: nennt Riot eine Wartezeit ueber allen Wiederholungen,
          // sofort aufgeben — die Seite zeigt dann „Erneut versuchen“.
          forPlayerPage
            ? riotFetch(`https://${regional}.api.riotgames.com/lol/match/v5/matches/${encodeURIComponent(id)}`, apiKey, {}, undefined, { giveUpAboveRetryAfter: true })
            : riotFetch(`https://${regional}.api.riotgames.com/lol/match/v5/matches/${encodeURIComponent(id)}`, apiKey)
        )))
      );
      allMatchDetails.push(...batchResults);
      for (const raw of batchResults) {
        if (!raw?.metadata?.matchId) continue;
        participantsMap[raw.metadata.matchId] = extractParticipants(raw);
        bansMap[raw.metadata.matchId] = extractBans(raw);
        objectivesMap[raw.metadata.matchId] = extractTeamObjectives(raw);
      }
      // Strom-Modus: Anzeige-Spiele dieses Pakets (sie stehen vorn, in der
      // Reihenfolge von matchIds). Versatz und Luecken kumulativ, gleiche
      // Regel wie matchesNextStart unten.
      if (emit && batch < matchIds.length) {
        const shown = (batchResults.slice(0, matchIds.length - batch).filter(Boolean)
          .map(raw => processMatch(raw, account.puuid))
          .filter(Boolean)) as ExtendedMatchData[];
        const soFar = allMatchDetails.slice(0, matchIds.length);
        const firstMissing = soFar.findIndex((d) => d === null);
        emit({
          t: 'matches',
          matches: shown.map(toLegacy),
          extended: shown,
          nextStart: firstMissing >= 0 ? firstMissing : soFar.length,
          missing: soFar.filter((d) => d === null).length,
        });
      }
    }

    matchReader.log('summoner');

    const matchDetails = allMatchDetails.filter(Boolean);
    // Fehlt ein Abruf (meist 429, weil der Key ausgelastet ist), ist die Rechnung
    // unvollstaendig. Dann weder einen neuen Marktwert schreiben noch die neueste
    // Match-ID merken — sonst gilt der Spieler als aktuell und wird erst nach
    // seinem naechsten Spiel neu gerechnet.
    // Ein Spiel, das Riot mit 404 beantwortet, blockiert die Rechnung nicht.
    const matchFetchComplete = !allMatchDetails.includes(null);
    // Anzeige-Spiele stehen vorne in allMatchIdArray (gleiche Reihenfolge wie matchIds).
    const displayDetails = allMatchDetails.slice(0, matchIds.length);
    const displayFirstMissing = displayDetails.findIndex((d) => d === null);
    const displayMissing = displayDetails.filter((d) => d === null).length;

    // Process ALL matches with the shared processor (extracts all ~200 stats)
    const allExtendedMatches: ExtendedMatchData[] = matchDetails
      .map(raw => processMatch(raw, account.puuid))
      .filter(Boolean) as ExtendedMatchData[];

    // Split: display matches (recent 30, all queues) vs ranked matches (prioritized queue, for market value)
    const rankedMatchIdSet = new Set(rankedMatchIds);
    const rankedExtendedMatches = allExtendedMatches.filter(m => rankedMatchIdSet.has(m.matchId));
    const displayExtendedMatches = allExtendedMatches
      .filter(m => matchIds.includes(m.matchId))
      .slice(0, 30);

    // Use display matches for the UI, ranked matches for market value
    const extendedMatches = displayExtendedMatches;

    // Display matches (recent 30, all queues) — for match history UI
    const matches = extendedMatches.map(toLegacy);

    // Marktwert je Split (wie TFT je Set): nur Partien aus dem Split der
    // neuesten gewerteten Partie. Der Split kommt aus dem Patch des Spiels,
    // nicht aus der Uhr, denn Patches starten je Region zu verschiedenen Zeiten.
    const patchOf = new Map<string, { major: number; minor: number; at: number }>();
    for (const raw of matchDetails) {
      const id = raw?.metadata?.matchId;
      const [major, minor] = String(raw?.info?.gameVersion || '').split('.').map(Number);
      if (id && Number.isFinite(major) && Number.isFinite(minor)) {
        patchOf.set(id, { major, minor, at: Number(raw.info.gameCreation) || 0 });
      }
    }
    let newest: { major: number; minor: number; at: number } | null = null;
    for (const m of rankedExtendedMatches) {
      const p = patchOf.get(m.matchId);
      if (p && (!newest || p.at > newest.at)) newest = p;
    }
    // Wie bei TFT zaehlt der laufende Split, nicht der letzte des Spielers:
    // wer seit einem frueheren Split pausiert, hat im laufenden 0 Partien und
    // bekommt keinen neuen Wert. Nur wenn die Datei hinter dem Spiel zurueck
    // ist (Patch unbekannt), bleibt es beim Abbruch unten.
    const ownSplit = newest ? splitForPatch(newest.major, newest.minor) : null;
    const liveSplit = currentSplit();
    const split = ownSplit && liveSplit && isBeforeSplit(ownSplit, liveSplit) ? liveSplit : ownSplit;
    if (newest && !split) {
      console.error(`[summoner] Patch ${newest.major}.${newest.minor} in keinem Split von public/seasons.json, Marktwert nicht geschrieben`);
    }
    const splitRankedMatches = split
      ? rankedExtendedMatches.filter(m => {
          const p = patchOf.get(m.matchId);
          return !!p && p.major === split.major
            && (split.minMinor === null || p.minor >= split.minMinor)
            && (split.endMinor === null || p.minor < split.endMinor);
        }).map(toLegacy)
      : [];

    // Calculate 20 stat categories (based on display matches for overview)
    const statsOverview = calculateStatsOverview(
      extendedMatches,
      primaryQueue ? {
        tier: primaryQueue.tier,
        rank: primaryQueue.rank,
        leaguePoints: primaryQueue.leaguePoints,
        wins: primaryQueue.wins,
        losses: primaryQueue.losses,
      } : null
    );

    // Market value: ranked matches of the current split, prioritized queue
    const marketValue = calculateMarketValue(
      primaryQueue ? {
        tier: primaryQueue.tier,
        rank: primaryQueue.rank,
        leaguePoints: primaryQueue.leaguePoints,
        wins: primaryQueue.wins,
        losses: primaryQueue.losses,
      } : null,
      splitRankedMatches
    );

    // Zu wenige Partien im Split (z. B. kurz nach Split-Start): alten Wert
    // behalten statt eines Werts aus einer Handvoll Spiele. Gezaehlt wird, was
    // die Rechnung tatsaechlich nutzt (ohne Remakes und Autofill).
    const writeValue = matchFetchComplete && marketValue.rated && !!split && marketValue.stats.gamesAnalyzed >= MIN_SPLIT_GAMES;

    const winrate = primaryQueue
      ? Math.round((primaryQueue.wins / (primaryQueue.wins + primaryQueue.losses)) * 100)
      : null;

    // === Step 5: Persist to Supabase ===
    const visitorId = visitorFrom(request);

    const { data: existingPlayer } = await supabase
      .from('players')
      .select('id, searched_by, market_value')
      .eq('puuid', account.puuid)
      .single();

    const searchedBy = withVisitor(existingPlayer?.searched_by, visitorId);

    const { data: player, error: upsertError } = await supabase
      .from('players')
      .upsert({
        summoner_name: fullName,
        // stores latest match ID — nur bei vollstaendigem Abruf, sonst den alten Stand
        summoner_id: matchFetchComplete ? (latestMatchId || account.puuid) : (cached?.summoner_id ?? account.puuid),
        puuid: account.puuid,
        region: region,
        summoner_level: summoner.summonerLevel,
        profile_icon_id: summoner.profileIconId,
        // Ohne neuen Wert fehlt das Feld: der Upsert laesst den gespeicherten stehen.
        ...(writeValue ? { market_value: marketValue.value } : {}),
        ...(rankedOk ? {
          tier: primaryQueue?.tier || null,
          rank: primaryQueue?.rank || null,
          winrate: winrate,
        } : {}),
        searched_by: searchedBy,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'puuid' })
      .select()
      .single();

    if (upsertError) {
      console.error('Supabase upsert error:', upsertError);
    }

    if (player && writeValue && split) {
      const { error: historyError } = await supabase
        .from('market_value_history')
        .insert({
          player_id: player.id,
          market_value: marketValue.value,
          recorded_at: new Date().toISOString(),
          split_id: split.id,
          games_analyzed: marketValue.stats.gamesAnalyzed,
          base_value: marketValue.baseValue,
          multiplier: Math.round(marketValue.multiplier * 1000) / 1000,
          // Rechnungsstand (0120): Verlaufs-Vergleiche nur innerhalb gleichen Stands.
          formula_rev: MV_FORMULA_REV,
        });
      if (historyError) console.error('market_value_history insert error:', historyError);
    }

    // Store all ranked queues (solo + flex)
    if (player && rankedOk && Array.isArray(ranked)) await saveRanked(player.id, ranked);

    let rankedOut: any[] = Array.isArray(ranked) ? ranked : [];
    if (!rankedOk && player) {
      const { data: storedRanked } = await supabase.from('ranked_stats').select('*').eq('player_id', player.id);
      rankedOut = (storedRanked || []).map((r: any) => ({
        queueType: r.queue_type, tier: r.tier, rank: r.rank,
        leaguePoints: r.league_points, wins: r.wins, losses: r.losses,
      }));
    }

    return NextResponse.json({
      summoner: { ...summoner, name: fullName },
      ranked: rankedOut,
      matches,
      // Rohwerte der Anzeige-Spiele: die Seite rechnet die Analyse nach
      // „mehr laden" mit derselben Funktion neu (calculateStatsOverview).
      extended: extendedMatches,
      // Versatz fuer „mehr laden" (siehe nextStart in /api/matches): beim ersten
      // fehlenden Anzeige-Spiel, damit die Luecke nachgeladen werden kann.
      matchesNextStart: displayFirstMissing >= 0 ? displayFirstMissing : matchIds.length,
      matchesMissing: displayMissing,
      statsOverview,
      storedMarketValue: writeValue ? marketValue.value : (existingPlayer?.market_value ?? null),
      ...(await settleBanner(bannerJob)),
      rankedGamesAnalyzed: splitRankedMatches.length,
      primaryQueue: primaryQueueId === 420 ? 'RANKED_SOLO_5x5' : 'RANKED_FLEX_SR',
      ...(refresh ? { latestMatchId, refreshed: rankedOk && matchListRes.ok } : {}),
      // Fuer den Marktwert-Lauf: Riot hat Spiele nicht geliefert, nichts geschrieben.
      ...(matchFetchComplete ? {} : { matchFetchIncomplete: true }),
    }, matchFetchComplete && displayMissing === 0 && !forPlayerPage ? undefined : { headers: { 'Cache-Control': 'no-store' } });

  } catch (error) {
    return NextResponse.json({ error: 'Server Fehler' }, { status: 500 });
  }
}

interface RiotQueue { queueType: string; tier: string; rank: string; leaguePoints: number; wins: number; losses: number }

// Raenge speichern: eine Zeile je Warteschlange (eindeutig seit Migration 0138 —
// vorher scheiterte das Ersetzen still, und der neue Rang war beim naechsten Laden
// wieder der alte). Weggefallene Warteschlangen (Season-Reset) werden geloescht.
async function saveRanked(playerId: string, queues: RiotQueue[]) {
  const live = queues.map(q => q.queueType);
  const gone = supabase.from('ranked_stats').delete().eq('player_id', playerId);
  const del = await (live.length > 0 ? gone.not('queue_type', 'in', `(${live.join(',')})`) : gone);
  if (del.error) console.error('ranked_stats delete error:', del.error);
  if (live.length === 0) return;
  const now = new Date().toISOString();
  const { error } = await supabase.from('ranked_stats').upsert(queues.map(q => ({
    player_id: playerId,
    queue_type: q.queueType,
    tier: q.tier,
    rank: q.rank,
    league_points: q.leaguePoints,
    wins: q.wins,
    losses: q.losses,
    updated_at: now,
  })), { onConflict: 'player_id,queue_type' });
  if (error) console.error('ranked_stats upsert error:', error);
}

// Namens-Rueckfall, wenn Riot den Riot-Namen gerade nicht aufloest. Nur bei genau
// einem Treffer und nur, wenn die Zeile juenger als NAME_FALLBACK_MAX_AGE_MS ist:
// der Name wird bei jedem Aufruf mit Riot-Bestaetigung nachgezogen, eine alte
// Zeile kann aber einen Namen tragen, den inzwischen ein anderes Konto hat.
const NAME_FALLBACK_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

function escapeLike(v: string): string {
  return v.replace(/[\\%_]/g, (c) => '\\' + c);
}

async function findStoredByName(fullName: string, region: string): Promise<any | null> {
  const { data, error } = await supabase
    .from('players')
    .select('*')
    .ilike('summoner_name', escapeLike(fullName))
    .eq('region', region)
    .order('updated_at', { ascending: false })
    .limit(2);
  if (error || !data || data.length !== 1) return null;
  const updated = data[0].updated_at ? new Date(data[0].updated_at).getTime() : 0;
  return Date.now() - updated <= NAME_FALLBACK_MAX_AGE_MS ? data[0] : null;
}
