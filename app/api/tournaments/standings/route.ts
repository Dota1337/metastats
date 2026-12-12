import { NextRequest, NextResponse } from 'next/server';

import { lolesportsJson } from '../../../lib/lolesports';
import { cachedJson, ASSET_CACHE_CONTROL } from '../../../lib/api-cache';
import { isSnapshotPublisher } from '../../../lib/snapshot-lookup';
import { readRouteMirror, withSnapshotHeader } from '../../../lib/route-mirror-read';
import {
  pickLeagueTournaments, standingsMatchIds, assignLeagueMatches,
  needsOlderPage, needsNewerPage, parseStandingsV3, standingsCompletedMatches,
  type LolTournamentRef, type StandingEntry,
} from '../../../lib/lol-league-schedule';

const API = 'https://esports-api.lolesports.com/persisted/gw/';

// Vollstaendige Antworten 15 min halten. Fehlte ein Teil (Riot-Aussetzer),
// nur 60 s und mit degraded, sonst bleibt die Liga nach einem kurzen Ausfall
// eine Viertelstunde im Speicher und Stunden an der Edge leer.
const standingsCache: Record<string, { data: unknown; time: number; degraded: boolean }> = {};
const CACHE_TTL = 15 * 60 * 1000;
const DEGRADED_TTL = 60 * 1000;

// Alle Riot-Abrufe einer Liga-Ansicht zusammen. Der Browser bricht nach 15 s
// ab (LigenClient.tsx); laenger rechnen hiesse fuer niemanden rechnen.
const DETAIL_BUDGET_MS = 8000;
// Spielplan-Seiten je Richtung (80 Spiele je Seite). Gemessen 12.12.2026:
// LPL/LEC brauchen je 1 aeltere, LEC 1 neuere Seite.
const MAX_PAGES_PER_DIRECTION = 3;

function fromCache(key: string, now: number) {
  const e = standingsCache[key];
  if (!e || now - e.time >= (e.degraded ? DEGRADED_TTL : CACHE_TTL)) return null;
  return cachedJson(e.data, { cache: ASSET_CACHE_CONTROL, degraded: e.degraded });
}

// Wirft bei Fehler: ein leerer Ligen-Katalog hiesse sonst „Liga nicht gefunden".
async function fetchLeagues(budget?: AbortSignal): Promise<any[]> {
  const data = await lolesportsJson(`${API}getLeagues?hl=en-US`, budget);
  return data?.data?.leagues || [];
}

function unavailable() {
  return NextResponse.json(
    { error: 'lolesports unavailable' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function GET(request: NextRequest) {
  const leagueSlug = request.nextUrl.searchParams.get('league') || '';

  if (!leagueSlug) {
    return await getLeaguesOverview(request);
  }

  return await getLeagueDetail(leagueSlug);
}

async function getLeaguesOverview(request: NextRequest) {
  const cacheKey = '__overview__';
  const now = Date.now();
  // Der Publisher der Box (Route-Spiegel) holt immer frisch; kalte Funktionen
  // lesen zuerst die Datei, die er alle 30 min ablegt.
  if (!isSnapshotPublisher(request)) {
    const hit = fromCache(cacheKey, now);
    if (hit) return hit;
    const mirrored = await readRouteMirror('standings', request);
    if (mirrored) return withSnapshotHeader(cachedJson(mirrored, { cache: ASSET_CACHE_CONTROL }), 'standings', true);
  }

  try {
    const leagues = await fetchLeagues();

    const activeLeagues = leagues
      .filter((l: any) => l.slug && l.name)
      .map((l: any) => ({
        slug: l.slug,
        name: l.name,
        region: l.region || '',
        image: l.image || '',
        priority: l.priority || 999,
      }))
      .sort((a: any, b: any) => a.priority - b.priority);

    const result = { leagues: activeLeagues };
    const degraded = activeLeagues.length === 0;
    standingsCache[cacheKey] = { data: result, time: now, degraded };
    return withSnapshotHeader(cachedJson(result, { cache: ASSET_CACHE_CONTROL, degraded }), 'standings', false);
  } catch {
    return unavailable();
  }
}

// ── Liga-Ansicht (?league=) ─────────────────────────────────────────────────

interface RiotTeam {
  name?: string;
  code?: string;
  image?: string;
  result?: { outcome?: string | null; gameWins?: number };
}

interface RiotScheduleEvent {
  type?: string;
  startTime?: string;
  state?: string;
  blockName?: string;
  league?: { slug?: string };
  match?: { id?: string; teams?: RiotTeam[] };
}

interface RiotSchedule {
  events?: RiotScheduleEvent[];
  pages?: { older?: string | null; newer?: string | null };
}

interface DetailEvent {
  id: string;
  startTime: string;
  state: string;
  blockName: string;
  teams?: { name?: string; code?: string; image?: string; outcome: string | null; gameWins: number }[];
}

function tournamentInfo(t: LolTournamentRef | null) {
  return t ? { name: t.slug || t.id, startDate: t.startDate, endDate: t.endDate } : null;
}

async function getLeagueDetail(leagueSlug: string) {
  const now = Date.now();
  const hit = fromCache(leagueSlug, now);
  if (hit) return hit;

  const budget = AbortSignal.timeout(DETAIL_BUDGET_MS);

  let leagues: Awaited<ReturnType<typeof fetchLeagues>>;
  try {
    leagues = await fetchLeagues(budget);
  } catch {
    return unavailable();
  }

  try {
    const league = leagues.find((l: { slug?: string }) => l.slug === leagueSlug);
    if (!league) {
      return NextResponse.json({ error: 'Liga nicht gefunden' }, { status: 404 });
    }

    // Ein Teil-Ausfall (Fehler oder Fristablauf) ist kein leeres Ergebnis:
    // merken, nur kurz halten.
    let failed = false;
    const fail = <T,>(fallback: T) => () => { failed = true; return fallback; };

    const scheduleUrl = (token?: string | null) =>
      `${API}getSchedule?hl=en-US&leagueId=${league.id}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`;
    const toEvents = (s: RiotSchedule | undefined): DetailEvent[] =>
      (s?.events || [])
        .filter((e) => e?.type === 'match' && typeof e.startTime === 'string'
          && (!e.league?.slug || e.league.slug === leagueSlug))
        .map((e) => ({
          id: String(e.match?.id ?? ''),
          startTime: e.startTime as string,
          state: e.state || '',
          blockName: e.blockName || '',
          teams: e.match?.teams?.map((t) => ({
            name: t.name,
            code: t.code,
            image: t.image,
            outcome: t.result?.outcome || null,
            gameWins: t.result?.gameWins ?? 0,
          })),
        }));

    // Stufe 1: Turnierliste und erste Spielplan-Seite der Liga parallel.
    const [tournData, firstPage] = await Promise.all([
      lolesportsJson(`${API}getTournamentsForLeague?hl=en-US&leagueId=${league.id}`, budget).catch(fail(null)),
      lolesportsJson(scheduleUrl(), budget).catch(fail(null)),
    ]);
    // Antwort ohne Liga-Eintrag ist kein echtes „keine Turniere".
    const leagueEntry = tournData?.data?.leagues?.[0];
    if (tournData && !leagueEntry) failed = true;
    const tournaments: LolTournamentRef[] = Array.isArray(leagueEntry?.tournaments) ? leagueEntry.tournaments : [];
    const { current, next } = pickLeagueTournaments(tournaments, now);

    const schedule0: RiotSchedule | undefined = firstPage?.data?.schedule;
    if (firstPage && !schedule0) failed = true;
    const events0 = toEvents(schedule0);

    // Blaettern je Richtung nacheinander, beendet nach Zeit statt starr.
    const walk = async (dir: 'older' | 'newer', firstToken: string | null | undefined) => {
      const got: DetailEvent[] = [];
      const needed = () => (dir === 'older'
        ? needsOlderPage([...got, ...events0], current)
        : needsNewerPage([...events0, ...got]));
      let token = firstToken;
      for (let i = 0; i < MAX_PAGES_PER_DIRECTION && token && needed(); i++) {
        const page = await lolesportsJson(scheduleUrl(token), budget).catch(fail(null));
        const s: RiotSchedule | undefined = page?.data?.schedule;
        if (!s) { failed = true; return got; }
        got.push(...toEvents(s));
        token = s.pages?.[dir];
      }
      // Seitengrenze erreicht, obwohl noch etwas fehlt → unvollstaendig.
      if (token && needed()) failed = true;
      return got;
    };

    // Riots Spiel-Liste je Turnier (getStandings v1): ordnet Spiele genau zu,
    // auch bei ueberlappenden Turnieren. Leer → Zeitfenster als Rueckfall.
    const matchList = (t: LolTournamentRef | null): Promise<unknown> => (t
      ? lolesportsJson(`${API}getStandings?hl=en-US&tournamentId=${t.id}`, budget).catch(fail(null))
      : Promise.resolve(null));

    // Stufe 2: Tabelle, Spiel-Listen und Blaettern parallel.
    const [standings, currentList, nextList, older, newer] = await Promise.all([
      current
        ? lolesportsJson(`${API}getStandingsV3?hl=en-US&tournamentId=${current.id}`, budget)
          .then(parseStandingsV3)
          .catch(fail([] as StandingEntry[]))
        : Promise.resolve([] as StandingEntry[]),
      matchList(current),
      matchList(next),
      walk('older', schedule0?.pages?.older),
      walk('newer', schedule0?.pages?.newer),
    ]);
    const currentIds = standingsMatchIds(currentList);
    const nextIds = standingsMatchIds(nextList);

    // Eingestellte Ligen (lcl 2022, wqs/duelo_de_reyes 2023): Riot liefert
    // keinen Spielplan mehr, nur noch die Spiel-Liste des Turniers ohne Uhrzeit.
    // Nur wenn die erste Spielplan-Seite fehlerfrei UND ganz leer kam — sonst
    // saehe ein Riot-Aussetzer wie eine tote Liga aus. Eigenes Feld statt
    // `startTime: null`: alte offene Tabs zeigten sonst 01.01.1970.
    const scheduleGone = !!schedule0 && (schedule0.events ?? []).length === 0
      && !schedule0.pages?.older && !schedule0.pages?.newer;
    const startYear = current ? Number(String(current.startDate || '').slice(0, 4)) : NaN;
    const archivedResults = scheduleGone && Number.isInteger(startYear)
      ? standingsCompletedMatches(currentList).map((m) => ({ year: startYear, ...m }))
      : [];

    const matches = assignLeagueMatches([...older, ...events0, ...newer], {
      current, next, currentIds, nextIds, nowMs: now,
    }).map((m) => ({
      startTime: m.startTime,
      state: m.state,
      blockName: m.blockName,
      teams: m.teams,
      group: m.group,
    }));

    const result = {
      league: {
        slug: league.slug,
        name: league.name,
        region: league.region || '',
        image: league.image || '',
      },
      tournament: tournamentInfo(current),
      nextTournament: tournamentInfo(next),
      standings,
      matches,
      archivedResults,
    };

    // Leere Tabelle oder leere Liste ist ausserhalb der Saison legitim (Liga
    // ohne je ein Turnier, Winterpause) — gestoert nur bei echtem Abruf-Fehler.
    const degraded = failed;
    standingsCache[leagueSlug] = { data: result, time: now, degraded };
    return cachedJson(result, { cache: ASSET_CACHE_CONTROL, degraded });
  } catch {
    return NextResponse.json({ error: 'Fehler beim Laden der Liga-Details' }, { status: 500 });
  }
}
