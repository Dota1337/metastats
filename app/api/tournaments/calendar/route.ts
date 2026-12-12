import { NextRequest, NextResponse } from 'next/server';

import { lolesportsJson } from '../../../lib/lolesports';
import { cachedJson, SLOW_CACHE_CONTROL } from '../../../lib/api-cache';
import { isSnapshotPublisher } from '../../../lib/snapshot-lookup';
import { readRouteMirror, withSnapshotHeader } from '../../../lib/route-mirror-read';
import { calendarCoverStartMs, STALE_UNSTARTED_MS, type CalendarYearEvent } from '../../../lib/lol-league-schedule';

// Kalender der LoL-Ligen-Seite ueber 12 Monate (User 12.12.2026): nur Liga und
// Startzeit je Spiel. /ligen laedt das erst beim ersten Zurueckblaettern; der
// erste Seitenaufbau bleibt bei /api/tournaments?window=full (~3 Monate).
//
// Je Liga statt ueber Riots weltweiten Spielplan: der ist eine Kette aus 46
// Seiten (kalt 12,7–16,4 s, Riot haelt nur 60 s). Je Liga parallel sind es 85
// Abrufe mit hoechstens 4 Seiten je Kette, kalt 1,7–6 s — gleiche 3.751
// Spiele, Monat fuer Monat gleich (gemessen 12.12.2026).
//
// Die Box legt die Antwort alle 3 h ab (Spiegel tournamentsCalendar,
// app/lib/route-mirror.mjs). Eine Teil-Antwort traegt X-Degraded und ein
// ehrliches `coveredFrom`; die Box legt so etwas nie ab.

export const maxDuration = 30;

const API = 'https://esports-api.lolesports.com/persisted/gw/';
const DAY_MS = 86_400_000;
const VISITOR_BUDGET_MS = 8000;
const PUBLISHER_BUDGET_MS = 20_000;
const CONCURRENCY = 8;
// Gemessen hoechstens 4 Seiten je Liga; die Grenze faengt nur Endlosketten.
const MAX_PAGES_PER_LEAGUE = 10;

const CACHE_TTL = 30 * 60 * 1000;
const DEGRADED_TTL = 60 * 1000;
let cached: { data: unknown; time: number; degraded: boolean } | null = null;

interface RiotScheduleEvent {
  type?: string;
  startTime?: string;
  state?: string;
  league?: { slug?: string };
  match?: { id?: string | number };
}

function unavailable() {
  return NextResponse.json(
    { error: 'lolesports unavailable' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function GET(request: NextRequest) {
  const now = Date.now();
  // Der Publisher der Box holt immer frisch.
  const publisher = isSnapshotPublisher(request);
  if (!publisher && cached && now - cached.time < (cached.degraded ? DEGRADED_TTL : CACHE_TTL)) {
    return cachedJson(cached.data, { cache: SLOW_CACHE_CONTROL, degraded: cached.degraded });
  }
  const mirrored = await readRouteMirror('tournamentsCalendar', request);
  if (mirrored) {
    return withSnapshotHeader(cachedJson(mirrored, { cache: SLOW_CACHE_CONTROL }), 'tournamentsCalendar', true);
  }

  const budget = AbortSignal.timeout(publisher ? PUBLISHER_BUDGET_MS : VISITOR_BUDGET_MS);

  let leagues: { id?: string; slug?: string }[];
  try {
    const data = await lolesportsJson(`${API}getLeagues?hl=en-US`, budget);
    leagues = Array.isArray(data?.data?.leagues) ? data.data.leagues : [];
  } catch {
    return unavailable();
  }
  if (leagues.length === 0) return unavailable();

  const coverStart = calendarCoverStartMs(now);
  // Einen Tag Vorlauf: der erste Monatstag ist so in jeder Zeitzone ganz drin.
  const target = coverStart - DAY_MS;
  const byId = new Map<string, CalendarYearEvent>();
  let failed = false;
  // Spaetester Stand, bis zu dem eine abgebrochene Liga zurueckgekommen ist.
  let reachedFrom = target;

  const walkLeague = async (league: { id?: string; slug?: string }) => {
    let token: string | null | undefined;
    let earliest = Infinity;
    for (let page = 0; page < MAX_PAGES_PER_LEAGUE; page++) {
      const url = `${API}getSchedule?hl=en-US&leagueId=${league.id}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`;
      const s = await lolesportsJson(url, budget)
        .then((d) => d?.data?.schedule as { events?: RiotScheduleEvent[]; pages?: { older?: string | null } } | undefined)
        .catch(() => undefined);
      if (!s) {
        failed = true;
        reachedFrom = Math.max(reachedFrom, Number.isFinite(earliest) ? earliest : now);
        return;
      }
      for (const e of s.events ?? []) {
        if (e?.type !== 'match' || typeof e.startTime !== 'string') continue;
        const t = Date.parse(e.startTime);
        if (!Number.isFinite(t)) continue;
        if (t < earliest) earliest = t;
        // Liegengebliebene „ungestartet"-Spiele sind kein Spieltag (wie in der Liga-Ansicht).
        if (e.state === 'unstarted' && t < now - STALE_UNSTARTED_MS) continue;
        const id = e.match?.id;
        const slug = e.league?.slug || league.slug;
        if (id == null || !slug || t < target) continue;
        byId.set(String(id), [slug, e.startTime]);
      }
      token = s.pages?.older;
      if (!token || earliest < target) return;
    }
    // Seitengrenze erreicht, Ziel nicht: unvollstaendig.
    failed = true;
    reachedFrom = Math.max(reachedFrom, earliest);
  };

  const queue = [...leagues];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let l = queue.shift(); l; l = queue.shift()) await walkLeague(l);
  }));

  const events = [...byId.values()].sort((a, b) => a[1].localeCompare(b[1]));
  const result = {
    // Ab hier lueckenlos (der Kalender rechnet daraus den ersten ganzen Tag).
    coveredFrom: new Date(failed ? reachedFrom : target).toISOString(),
    events,
    lastUpdated: new Date(now).toISOString(),
  };
  const degraded = failed || events.length === 0;
  cached = { data: result, time: now, degraded };
  return withSnapshotHeader(cachedJson(result, { cache: SLOW_CACHE_CONTROL, degraded }), 'tournamentsCalendar', false);
}
