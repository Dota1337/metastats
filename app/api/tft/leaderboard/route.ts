import { NextRequest, NextResponse } from 'next/server';
import { getAccountRouting, parseRegion, REGION_ALL } from '../../../lib/regions';
import { ACTIVE_REGIONS } from '../../../lib/active-regions';
import { riotFetch } from '../../../lib/riot-fetch';
import { cachedJson, EMPTY_CACHE_CONTROL, STATS_CACHE_CONTROL_FRESH } from '../../../lib/api-cache';
import { LOL_LADDER, isLolRankGroup, lolTiersTopDown } from '../../../lib/rank-groups';
import { readRouteMirror, withSnapshotHeader } from '../../../lib/route-mirror-read';
import { publicError } from '../../../lib/public-error';

// /api/tft/leaderboard?region=euw1&tier=CHALLENGER
// /api/tft/leaderboard?region=euw1&tier=GOLD&division=II&page=3
//
// Pulls a TFT ranked ladder slice from Riot. The crawler doesn't pre-build
// this — we go to Riot live each request because the data changes constantly.
//
// Zwei Riot-Pfade, weil die League-v1-API zwei Formen hat:
//   Apex (Master/GM/Challenger): /tft/league/v1/{tier} -> ein Objekt mit
//     `entries`, die komplette Liga in einer Antwort, unsortiert.
//   Darunter: /tft/league/v1/entries/{TIER}/{DIVISION}?page=N -> ein blankes
//     Array, 205 Eintraege pro Seite (gemessen 2026-08-27), keine Sortierung
//     und keine Gesamtzahl.
//
// PAGE_SIZE ist bewusst 50 und nicht 205: fuer jede angezeigte Zeile faellt ein
// account-v1-Call zur Namensaufloesung an. 205 Zeilen waeren 206 Riot-Calls pro
// Seitenaufruf auf einem App-Limit von 500 in 10s, das wir uns mit den Crawlern
// teilen. Mit 50 sind es maximal 52.
//
// Die erste Seite der Standardansichten (Welt Alle/Challenger/GM+, jede Region
// Alle) legt die Box alle 10 min als Datei ab (Route-Spiegel,
// app/lib/route-mirror.mjs) — live dauert die Welt-Liste 10 s.

// Der Abstieg ueber alle Raenge kann bis zu 7 Rang-Gruppen nacheinander holen.
// Der Vercel-Default von 10s reicht dafuer nicht.
export const maxDuration = 60;

const APEX_TIERS = new Set(['CHALLENGER', 'GRANDMASTER', 'MASTER']);
const TIERS = new Set([
  'CHALLENGER', 'GRANDMASTER', 'MASTER',
  'DIAMOND', 'EMERALD', 'PLATINUM', 'GOLD', 'SILVER', 'BRONZE', 'IRON',
]);
const DIVISIONS = new Set(['I', 'II', 'III', 'IV']);

const PAGE_SIZE = 50;
const RIOT_PAGE = 205;
// Namensaufloesung in einem Schub statt in drei. Gemessen 2026-08-27: 50
// parallele account-v1-Calls liegen unter dem App-Limit (500 in 10s), sparen
// aber zwei Rundreisen pro Seitenaufruf. riotFetch beachtet Retry-After.
const NAME_BATCH = 50;
const MAX_PAGE = 200;

// Standardansicht "alle Raenge" (2026-08-27).
//
// Riot kennt keine Abfrage "die besten N Spieler einer Region" — es gibt nur
// die drei Apex-Ligen und darunter Tier+Division einzeln. Die Ansicht steigt
// deshalb von oben ab und sammelt, bis die angeforderte Seite voll ist.
// Gemessen am 2026-08-27 (euw1, einen Tag nach dem Set-18-Start): Challenger,
// Grossmeister, Meister und Diamant I sind leer, der hoechste besetzte Rang
// ist Diamant IV. Genau dafuer ist der Abstieg da.
//
// Gedeckelt auf 10 Seiten a 50 = 500 Spieler. Ohne Deckel muesste jede tiefe
// Seite den kompletten Abstieg wiederholen; bei Seite 200 waeren das gemessene
// 64 Riot-Abfragen fuer einen einzigen Aufruf.
const ALL_TIERS = 'ALL';
const MAX_PAGE_ALL = 10;

// Innerhalb einer Gruppe wird parallel geholt, die Gruppen nacheinander —
// so kostet ein Abstieg pro Rang eine Rundreise statt vier.
function ladderGroups(tiers: readonly string[]): { tier: string; division: string | null }[][] {
  return tiers.map(t => APEX_TIERS.has(t)
    ? [{ tier: t, division: null }]
    : ['I', 'II', 'III', 'IV'].map(d => ({ tier: t, division: d })));
}
const LADDER_GROUPS = ladderGroups(LOL_LADDER);

// Seitenwaechter je Division. Eine volle Gold-IV-Division hat mehrere tausend
// Eintraege; wir brauchen hoechstens 500 und brechen deshalb frueh ab.
const DIVISION_PAGE_GUARD = 5;

// Zeitlimit je Riot-Abruf (inkl. Wiederholung nach 429). Ohne Limit haelt eine
// haengende Region die ganze Antwort bis zum Funktions-Ende fest.
const FETCH_TIMEOUT_MS = 10_000;

// Nur die Felder, die die Antwort braucht — gemerkte Stufen bleiben so klein.
interface LadderEntry {
  puuid: string;
  tier: string;
  rank: string | null;
  leaguePoints: number;
  wins: number;
  losses: number;
}

// Gemerkte Liga-Stufen (Welt-Ansicht), Schluessel Region:Rang:Division. Jede
// Seite ist ein eigener Cache-Schluessel; ohne diesen Speicher holte jede Seite
// erneut alle Stufen. So lange wie die Antwort selbst gecacht wird.
const LEAGUE_MEMO_MS = 300_000;
const leagueMemo = new Map<string, { at: number; entries: LadderEntry[] }>();

// Holt eine komplette Liga-Stufe und sortiert sie nach LP. Gibt null zurueck,
// wenn Riot einen Fehler liefert oder das Zeitlimit reisst — der Aufrufer
// macht daraus einen 502 (Region) oder laesst die Region weg (Welt).
async function fetchBucket(
  region: string, apiKey: string, tier: string, division: string | null,
  opts: { memo?: boolean } = {},
): Promise<LadderEntry[] | null> {
  const key = `${region}:${tier}:${division ?? ''}`;
  if (opts.memo) {
    const hit = leagueMemo.get(key);
    if (hit && Date.now() - hit.at < LEAGUE_MEMO_MS) return hit.entries;
  }
  const slim = (e: any, rank: string | null): LadderEntry => ({
    puuid: e.puuid, tier, rank, leaguePoints: e.leaguePoints, wins: e.wins, losses: e.losses,
  });
  const out: LadderEntry[] = [];
  // Ausfall mit Grund ins Log (Vercel), ohne Schluessel oder Adresse.
  const fail = (why: string) => {
    console.warn(`[tft/leaderboard] ${region} ${tier} ${division ?? ''}: ${why}`);
    return null;
  };
  try {
    const init = { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) };
    if (division === null) {
      const res = await riotFetch(`https://${region}.api.riotgames.com/tft/league/v1/${tier.toLowerCase()}`, apiKey, init);
      if (!res.ok) return fail(`HTTP ${res.status}`);
      const league = await res.json();
      out.push(...(league.entries || []).map((e: any) => slim(e, null)));
    } else {
      for (let p = 1; p <= DIVISION_PAGE_GUARD; p++) {
        const url = `https://${region}.api.riotgames.com/tft/league/v1/entries/${tier}/${division}?page=${p}`;
        const res = await riotFetch(url, apiKey, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (!res.ok) return fail(`HTTP ${res.status} (Seite ${p})`);
        const arr = await res.json();
        const list = Array.isArray(arr) ? arr : [];
        out.push(...list.map((e: any) => slim(e, e.rank || division)));
        if (list.length < RIOT_PAGE) break;
      }
    }
  } catch (e: any) {
    return fail(e?.name === 'TimeoutError' ? `Zeitlimit ${FETCH_TIMEOUT_MS} ms` : String(e?.name || 'Fehler'));
  }
  const entries = out.filter(e => e.puuid).sort((a, b) => b.leaguePoints - a.leaguePoints);
  if (opts.memo) leagueMemo.set(key, { at: Date.now(), entries });
  return entries;
}

// Abstieg von oben (Regions- und Welt-Ansicht gemeinsam): Gruppe fuer Gruppe,
// bis `need` Eintraege beisammen sind. Jede angefasste Stufe wird komplett
// geholt (bis zum Seitenwaechter), deshalb ist die Reihenfolge Rang ->
// Division -> LP durchgaengig echt. groupsLeft = Leiter nicht zu Ende gelaufen,
// die Gesamtzahl ist dann unbekannt. null = ein Abruf ist gescheitert oder
// die Frist (deadline, ms seit Epoche) ist vorbei.
async function descendLadder(
  region: string, apiKey: string, groups: { tier: string; division: string | null }[][], need: number,
  opts: { memo?: boolean; deadline?: number } = {},
): Promise<{ entries: LadderEntry[]; groupsLeft: boolean } | null> {
  const entries: LadderEntry[] = [];
  let groupsLeft = false;
  for (const group of groups) {
    if (entries.length >= need) { groupsLeft = true; break; }
    if (opts.deadline && Date.now() > opts.deadline) return null;
    const buckets = await Promise.all(group.map(b => fetchBucket(region, apiKey, b.tier, b.division, opts)));
    for (const b of buckets) {
      if (b === null) return null;
      entries.push(...b);
    }
  }
  return { entries, groupsLeft };
}

// Reihenfolge ueber Regionen hinweg: Rang, dann Division, dann LP. LP sind nur
// innerhalb derselben Stufe vergleichbar.
const TIER_ORDER = new Map<string, number>(LOL_LADDER.map((t, i) => [t, i]));
const DIVISION_ORDER: Record<string, number> = { I: 0, II: 1, III: 2, IV: 3 };
function compareLadder(a: LadderEntry, b: LadderEntry): number {
  return (TIER_ORDER.get(a.tier) ?? 99) - (TIER_ORDER.get(b.tier) ?? 99)
    || (APEX_TIERS.has(a.tier) ? 0 : DIVISION_ORDER[a.rank ?? ''] ?? 9) - (APEX_TIERS.has(b.tier) ? 0 : DIVISION_ORDER[b.rank ?? ''] ?? 9)
    || b.leaguePoints - a.leaguePoints;
}

// Weltweite Rangliste (region=all, 2026-09-27). Riot hat keine
// regionsuebergreifende Abfrage; die Apex-Ligen kommen aber je Region als eine
// komplette Liste, also genuegen 15 Regionen x hoechstens 3 Ligen = 45 Abrufe.
// Sortiert wird Rang vor LP: LP sind nur innerhalb einer Liga vergleichbar.
const ALL_REGION_TIERS: Record<string, string[]> = {
  MASTER_PLUS: ['CHALLENGER', 'GRANDMASTER', 'MASTER'],
  GRANDMASTER_PLUS: ['CHALLENGER', 'GRANDMASTER'],
  CHALLENGER: ['CHALLENGER'],
};

// "Alle" weltweit (03.12.2026): steigt je Region ab wie die Regions-Ansicht,
// 15 Regionen parallel, hoechstens 10 Seiten. Bis dahin las "Alle" nur
// Challenger bis Master und war nach jedem Set-Start tagelang leer (gemessen
// 03.12.: 0 Spieler weltweit, euw1 ab Smaragd I, kr ab Diamant III). Je Region
// reichen die besten `need` Eintraege: wer weltweit unter den ersten `need`
// steht, steht es auch in seiner Region. Eine Region, die scheitert oder die
// Frist reisst, fehlt; die Antwort ist dann degraded (kurz gecacht, kein Spiegel).
const WORLD_DESCENT_DEADLINE_MS = 40_000;

async function allRegionsResponse(tier: string, rawPage: string | null, apiKey: string) {
  const isAll = tier === ALL_TIERS;
  const tiers = ALL_REGION_TIERS[tier];
  if (!isAll && !tiers) return bad(`Tier ${tier} nicht fuer alle Regionen unterstuetzt.`, 'bad_tier');
  const page = Math.max(1, Math.min(isAll ? MAX_PAGE_ALL : MAX_PAGE, parseInt(rawPage || '1', 10) || 1));
  const startIdx = (page - 1) * PAGE_SIZE;
  const need = startIdx + PAGE_SIZE;

  const groups = isAll ? LADDER_GROUPS : ladderGroups(tiers);
  const deadline = Date.now() + WORLD_DESCENT_DEADLINE_MS;
  // Apex-Gruppen (Challenger/GM+/M+) ganz ablaufen: die Liste ist je Region komplett.
  const walks = await Promise.all(ACTIVE_REGIONS.map(r =>
    descendLadder(r, apiKey, groups, isAll ? need : Infinity, { memo: true, deadline }).catch(() => null)));
  // Faellt eine Region aus, zeigen wir den Rest, cachen die Antwort aber nur
  // kurz — sonst fehlte die Region fuenf Minuten lang.
  const failed = walks.some(w => w === null);
  const all = walks.flatMap((w, i) => (w?.entries ?? []).map(e => ({ ...e, region: ACTIVE_REGIONS[i] })));
  all.sort(compareLadder);
  const slice = all.slice(startIdx, startIdx + PAGE_SIZE);
  // Echte Gesamtzahl nur, wenn jede Region ihre Leiter zu Ende gelaufen ist.
  const totalPlayers = failed || walks.some(w => w?.groupsLeft) ? null : all.length;
  const hasNextPage = page < (isAll ? MAX_PAGE_ALL : MAX_PAGE) && all.length > startIdx + PAGE_SIZE;

  // Namen je Zeile ueber die Konto-Region des Spielers.
  const idMap: Record<string, { gameName: string; tagLine: string }> = {};
  await Promise.all(slice.map(async (e: any) => {
    try {
      const r = await riotFetch(`https://${getAccountRouting(e.region)}.api.riotgames.com/riot/account/v1/accounts/by-puuid/${e.puuid}`, apiKey);
      if (r.ok) idMap[`${e.region}:${e.puuid}`] = await r.json();
    } catch {}
  }));

  const players = slice.map((e, idx) => ({
    rank: startIdx + idx + 1,
    puuid: e.puuid,
    region: e.region,
    gameName: idMap[`${e.region}:${e.puuid}`]?.gameName || null,
    tagLine: idMap[`${e.region}:${e.puuid}`]?.tagLine || null,
    tier: e.tier,
    division: APEX_TIERS.has(e.tier) ? null : e.rank,
    leaguePoints: e.leaguePoints,
    wins: e.wins,
    losses: e.losses,
  }));

  return withSnapshotHeader(cachedJson(
    { region: REGION_ALL, tier, division: null, page, pageSize: PAGE_SIZE, hasNextPage, totalPlayers, players },
    // Halb (Region gescheitert/Frist) = degraded; gemessen leer (niemand in
    // der Liga, Set-Start) nur kurz cachen, ohne X-Degraded (04.12.2026).
    failed ? { degraded: true } : { cache: players.length ? STATS_CACHE_CONTROL_FRESH : EMPTY_CACHE_CONTROL },
  ), 'leaderboard', false);
}

function bad(error: string, code: string) {
  return NextResponse.json({ error, code }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
}

export async function GET(request: NextRequest) {
  const mirrored = await readRouteMirror('leaderboard', request);
  if (mirrored) return withSnapshotHeader(cachedJson(mirrored, { cache: STATS_CACHE_CONTROL_FRESH }), 'leaderboard', true);

  const { searchParams } = new URL(request.url);
  const region = parseRegion(searchParams.get('region'), { fallback: 'euw1', allowAll: true });
  const tier = (searchParams.get('tier') || 'CHALLENGER').toUpperCase();
  const division = (searchParams.get('division') || 'I').toUpperCase();
  const isAll = tier === ALL_TIERS;
  // X+-Gruppen (app/lib/rank-groups.ts). Reicht eine Gruppe unter Master
  // (Diamond+ und tiefer), steigt sie wie "alle Raenge" von oben ab.
  const isGroup = !isAll && isLolRankGroup(tier);
  const groupTiers = isGroup ? lolTiersTopDown(tier) : [];
  const isDescent = isAll || groupTiers.some(t => !APEX_TIERS.has(t));
  const page = Math.max(1, Math.min(isDescent ? MAX_PAGE_ALL : MAX_PAGE, parseInt(searchParams.get('page') || '1', 10) || 1));

  const apiKey = process.env.RIOT_API_KEY_TFT;
  if (!apiKey) {
    return NextResponse.json({ error: 'Riot API Key fehlt', code: 'no_key' }, { status: 503 });
  }
  if (!region) return bad('Ungueltige Region', 'bad_region');
  if (region === REGION_ALL) {
    try {
      return await allRegionsResponse(tier, searchParams.get('page'), apiKey);
    } catch (err: any) {
      return NextResponse.json({ error: publicError('tft/leaderboard', err, 'leaderboard_failed') }, { status: 500 });
    }
  }
  if (!isAll && !isGroup && !TIERS.has(tier)) return bad(`Tier ${tier} nicht unterstuetzt.`, 'bad_tier');
  const isApex = !isAll && (isGroup || APEX_TIERS.has(tier));
  if (!isAll && !isApex && !DIVISIONS.has(division)) return bad(`Division ${division} nicht unterstuetzt.`, 'bad_division');

  const startIdx = (page - 1) * PAGE_SIZE;

  try {
    let slice: any[] = [];
    let hasNextPage = false;
    let totalPlayers: number | null = null;

    if (isDescent) {
      // Von oben nach unten sammeln, bis die angeforderte Seite voll ist
      // (descendLadder) — die laufende Platznummer ist damit belastbar.
      const need = startIdx + PAGE_SIZE;
      const walk = await descendLadder(region, apiKey, isAll ? LADDER_GROUPS : ladderGroups(groupTiers), need);
      if (!walk) return NextResponse.json({ error: 'Riot API Fehler' }, { status: 502 });
      const { entries: collected, groupsLeft } = walk;
      slice = collected.slice(startIdx, startIdx + PAGE_SIZE);
      // Nur wenn die komplette Leiter abgelaufen wurde, ist die Zahl echt.
      totalPlayers = groupsLeft ? null : collected.length;
      hasNextPage = page < MAX_PAGE_ALL && collected.length > startIdx + PAGE_SIZE;
    } else if (isGroup) {
      // Master+ / Grandmaster+: alle Ligen parallel, alles oder nichts.
      // Reihenfolge Challenger → Grandmaster → Master, je Liga nach LP.
      const buckets = await Promise.all(groupTiers.map(tr => fetchBucket(region, apiKey, tr, null)));
      if (buckets.some(b => b === null)) {
        return NextResponse.json({ error: 'Riot API Fehler' }, { status: 502 });
      }
      const all = buckets.flatMap(b => b ?? []);
      totalPlayers = all.length;
      slice = all.slice(startIdx, startIdx + PAGE_SIZE);
      hasNextPage = startIdx + PAGE_SIZE < all.length;
    } else if (isApex) {
      const res = await riotFetch(`https://${region}.api.riotgames.com/tft/league/v1/${tier.toLowerCase()}`, apiKey);
      if (!res.ok) {
        return NextResponse.json({ error: `Riot API Fehler (${res.status})` }, { status: 502 });
      }
      const league = await res.json();
      const all = (league.entries || [])
        .filter((e: any) => e.puuid)
        .sort((a: any, b: any) => b.leaguePoints - a.leaguePoints);
      totalPlayers = all.length;
      slice = all.slice(startIdx, startIdx + PAGE_SIZE);
      hasNextPage = startIdx + PAGE_SIZE < all.length;
    } else {
      // Das gewuenschte 50er-Fenster kann ueber die Grenze einer 205er-
      // Riot-Seite laufen (50 teilt 205 nicht), deshalb ggf. zwei Seiten holen.
      const firstRiotPage = Math.floor(startIdx / RIOT_PAGE) + 1;
      const lastRiotPage = Math.floor((startIdx + PAGE_SIZE - 1) / RIOT_PAGE) + 1;
      const bucketStart = (firstRiotPage - 1) * RIOT_PAGE;
      let bucket: any[] = [];
      let exhausted = false;
      for (let p = firstRiotPage; p <= lastRiotPage; p++) {
        const url = `https://${region}.api.riotgames.com/tft/league/v1/entries/${tier}/${division}?page=${p}`;
        const res = await riotFetch(url, apiKey);
        if (!res.ok) {
          return NextResponse.json({ error: `Riot API Fehler (${res.status})` }, { status: 502 });
        }
        const arr = await res.json();
        const list = Array.isArray(arr) ? arr : [];
        bucket = bucket.concat(list);
        if (list.length < RIOT_PAGE) { exhausted = true; break; }
      }
      const offset = startIdx - bucketStart;
      // Nur innerhalb der Seite nach LP sortiert. Riot liefert die Eintraege
      // unsortiert und ohne Gesamtzahl; eine ligaweite Reihenfolge liesse sich
      // nur mit dem kompletten Abzug der Division herstellen. Deshalb steht
      // unterhalb von Master auch keine Rangnummer in der Antwort.
      slice = bucket
        .filter((e: any) => e.puuid)
        .slice(offset, offset + PAGE_SIZE)
        .sort((a: any, b: any) => b.leaguePoints - a.leaguePoints);
      hasNextPage = exhausted ? offset + PAGE_SIZE < bucket.length : true;
    }

    // Namen in Schueben aufloesen, hoechstens PAGE_SIZE Stueck.
    const idMap: Record<string, { gameName: string; tagLine: string }> = {};
    const regional = getAccountRouting(region);
    for (let i = 0; i < slice.length; i += NAME_BATCH) {
      const batch = slice.slice(i, i + NAME_BATCH);
      await Promise.all(batch.map(async (e: any) => {
        try {
          const r = await riotFetch(`https://${regional}.api.riotgames.com/riot/account/v1/accounts/by-puuid/${e.puuid}`, apiKey);
          if (r.ok) idMap[e.puuid] = await r.json();
        } catch {}
      }));
    }

    const players = slice.map((e: any, idx: number) => ({
      rank: (isApex || isDescent) ? startIdx + idx + 1 : null,
      puuid: e.puuid,
      gameName: idMap[e.puuid]?.gameName || null,
      tagLine: idMap[e.puuid]?.tagLine || null,
      tier: e.tier || tier,
      division: APEX_TIERS.has(e.tier || tier) ? null : (e.rank || (isAll ? null : division)),
      leaguePoints: e.leaguePoints,
      wins: e.wins,
      losses: e.losses,
    }));

    return withSnapshotHeader(cachedJson(
      { region, tier, division: (isAll || isApex) ? null : division, page, pageSize: PAGE_SIZE, hasNextPage, totalPlayers, players },
      // Leere Antwort nur 10s cachen: nach einem Set-Start sind die Apex-Ligen
      // tagelang leer und fuellen sich dann innerhalb von Stunden. Ein 5-min-TTL
      // wuerde die erste gefuellte Ladder verzoegern. Ohne X-Degraded: Fehler
      // enden oben mit 502, leer ist hier gemessen (Spiegel zaehlt „leer“).
      { cache: players.length ? STATS_CACHE_CONTROL_FRESH : EMPTY_CACHE_CONTROL },
    ), 'leaderboard', false);
  } catch (err: any) {
    return NextResponse.json({ error: publicError('tft/leaderboard', err, 'leaderboard_failed') }, { status: 500 });
  }
}
