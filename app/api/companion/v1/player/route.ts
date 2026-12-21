// Spielverlauf fuer die Overwolf-App: Spieler suchen, je Seite 10 Spiele
// (Normal + Ranked), je Spiel die eigene Zeile und die ganze Lobby (alle 8
// Spieler mit Platz, Stufe, Traits, Units und Items). Weiterblaettern ueber
// ?start=. Nutzt die Spieler- und Match-Routen der Seite im selben Prozess.
// lobby=0 (ab 0.8, Live-Spalte): ohne Mitspieler und ohne deren Namen —
// spart je Spiel bis zu 8 Riot-Abrufe.
//
// Ab 0.11.1:
// - part=since: nur Riots Spiel-IDs seit einem Zeitpunkt (ein Riot-Abruf), fuer
//   die Nachfrage nach dem Spiel. Riot traegt ein Spiel erst ein, wenn die ganze
//   Lobby fertig ist (nach dem eigenen Ausscheiden bis ~21 min, gemessen
//   21.12.2026); `startTime` filtert nach diesem Lobby-Ende (eigene Probe 21.12.).
// - after=<Spiel-ID>: eigene Adresse fuer das Nachladen, sobald part=since eine
//   neue ID gemeldet hat — sonst liefert der Zwischenspeicher bis zu 12 min den
//   alten Stand. Ohne after bleibt der Zwischenspeicher wie bisher (aeltere Apps,
//   Suche nach anderen Spielern).
// - missing: Was Riot nicht lieferte, geht an die App; ohne Spiel-Liste wird
//   nichts zwischengespeichert, die App behaelt dann ihren Stand.
import { NextRequest } from 'next/server';
import { GET as summonerGET } from '../../../tft/summoner/route';
import { GET as matchesGET } from '../../../tft/matches/route';
import {
  COMPANION_API_VERSION, companionJson, companionPreflight, toCompanionMatch, type CompanionMatch,
} from '../../../../lib/companion-api';
import { riotFetch } from '../../../../lib/riot-fetch';
import { checkRateLimit } from '../../../../lib/rate-limit';
import { getRegionalRouting, normalizeRegion, parseRegion } from '../../../../lib/regions';

export const maxDuration = 30;

const HISTORY_COUNT = 10;
// Normal (1090) und Ranked (1100); Double Up, Hyper Roll usw. haben andere
// Lobbys und Boards.
const HISTORY_QUEUES = new Set([1090, 1100]);
const NO_STORE = { cdn: 'no-store', browser: 'no-store' };
const MATCH_ID = /^[A-Z0-9]{2,6}_\d{5,15}$/;
const PUUID = /^[A-Za-z0-9_-]{20,100}$/;
// since darf hoechstens 2 Tage zurueck reichen (die App fragt nach 30 min nicht mehr).
const SINCE_MAX_AGE_S = 2 * 24 * 3600;
const SINCE_COUNT = 20;

export function OPTIONS() {
  return companionPreflight();
}

async function sinceIds(request: NextRequest, sp: URLSearchParams) {
  // Ein Riot-Abruf je Aufruf; die App fragt etwa einmal je Minute.
  if (checkRateLimit(request, { key: 'companion-since', max: 20, windowMs: 60_000 })) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'rate_limited' }, { status: 429, ...NO_STORE });
  }
  const puuid = (sp.get('puuid') || '').trim();
  const region = parseRegion(normalizeRegion(sp.get('region')));
  const since = Number(sp.get('since'));
  const now = Math.floor(Date.now() / 1000);
  if (!PUUID.test(puuid) || !region || !Number.isInteger(since) || since < now - SINCE_MAX_AGE_S || since > now + 3600) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'bad_request' }, { status: 400, ...NO_STORE });
  }
  const apiKey = process.env.RIOT_API_KEY_TFT;
  if (!apiKey) return companionJson({ v: COMPANION_API_VERSION, error: 'no_key' }, { status: 503, ...NO_STORE });
  const url = `https://${getRegionalRouting(region)}.api.riotgames.com/tft/match/v1/matches/by-puuid/`
    + `${encodeURIComponent(puuid)}/ids?startTime=${since}&count=${SINCE_COUNT}`;
  let res: Response;
  try {
    res = await riotFetch(url, apiKey, {}, 0);
  } catch {
    return companionJson({ v: COMPANION_API_VERSION, error: 'riot_upstream' }, { status: 502, ...NO_STORE });
  }
  if (res.status === 429) {
    const out = companionJson({ v: COMPANION_API_VERSION, error: 'riot_rate_limit' }, { status: 429, ...NO_STORE });
    const ra = res.headers.get('retry-after');
    if (ra && /^\d{1,4}$/.test(ra)) out.headers.set('Retry-After', ra);
    return out;
  }
  // 400: puuid passt nicht (z. B. von einem anderen Schluessel) — die App laedt dann das volle Profil neu.
  if (res.status === 400 || res.status === 404) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'bad_puuid' }, { status: 400, ...NO_STORE });
  }
  if (res.status === 401 || res.status === 403) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'riot_auth' }, { status: 503, ...NO_STORE });
  }
  if (!res.ok) return companionJson({ v: COMPANION_API_VERSION, error: 'riot_upstream' }, { status: 502, ...NO_STORE });
  const body = await res.json().catch(() => null) as unknown;
  if (!Array.isArray(body)) return companionJson({ v: COMPANION_API_VERSION, error: 'riot_upstream' }, { status: 502, ...NO_STORE });
  const ids = body.filter((x): x is string => typeof x === 'string' && MATCH_ID.test(x)).slice(0, SINCE_COUNT);
  // Kurz zwischenspeichern: die Adresse ist je Spieler und Spiel eigen, das
  // faengt nur eine Schleife ab, die zu oft fragt.
  return companionJson({ v: COMPANION_API_VERSION, ids }, { cdn: 'public, s-maxage=15', browser: 'no-store' });
}

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  if (sp.get('part') === 'since') return sinceIds(request, sp);
  const name = (sp.get('name') || '').trim();
  const region = (sp.get('region') || '').trim();
  if (!/^[^#]{1,32}#[^#]{1,8}$/.test(name)) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'bad_name' }, { status: 400, ...NO_STORE });
  }
  const withLobby = sp.get('lobby') !== '0';
  const startRaw = parseInt(sp.get('start') || '0', 10);
  const start = Number.isFinite(startRaw) ? Math.max(0, Math.min(110, startRaw)) : 0;
  const origin = request.nextUrl.origin;
  const sUrl = new URL('/api/tft/summoner', origin);
  sUrl.searchParams.set('name', name);
  if (region) sUrl.searchParams.set('region', region);
  const sRes = await summonerGET(new NextRequest(sUrl));
  const s = await sRes.json().catch(() => null) as {
    summoner?: { name?: string; puuid?: string; profileIconId?: number; summonerLevel?: number };
    ranked?: { tier?: string; rank?: string; leaguePoints?: number; wins?: number; losses?: number } | null;
    matchIds?: string[];
    region?: string;
    code?: string;
    missing?: string[];
  } | null;
  if (!sRes.ok || !s?.summoner?.puuid) {
    const status = sRes.status === 404 || sRes.status === 400 ? sRes.status : 502;
    return companionJson({ v: COMPANION_API_VERSION, error: s?.code || 'player_unavailable' }, { status, ...NO_STORE });
  }
  const puuid = s.summoner.puuid;
  const allIds = s.matchIds || [];
  const ids = allIds.slice(start, start + HISTORY_COUNT);
  const nextStart = start + HISTORY_COUNT < allIds.length ? start + HISTORY_COUNT : null;
  let matches: CompanionMatch[] = [];
  const loaded = new Set<string>();   // Spiele, deren Details Riot geliefert hat (alle Modi)
  if (ids.length > 0) {
    const mUrl = new URL('/api/tft/matches', origin);
    mUrl.searchParams.set('ids', ids.join(','));
    mUrl.searchParams.set('queue', 'all');
    if (!withLobby) mUrl.searchParams.set('riotIds', '0');
    if (s.region) mUrl.searchParams.set('region', s.region);
    const mRes = await matchesGET(new NextRequest(mUrl));
    if (mRes.ok) {
      const m = await mRes.json().catch(() => null) as { matches?: Parameters<typeof toCompanionMatch>[0][] } | null;
      for (const x of m?.matches || []) if (x?.matchId) loaded.add(x.matchId);
      matches = (m?.matches || [])
        .map(x => toCompanionMatch(x, puuid, { lobby: withLobby }))
        .filter((x): x is CompanionMatch => x != null && x.queue != null && HISTORY_QUEUES.has(x.queue))
        .sort((a, b) => b.at - a.at);
    }
  }
  const missing = (s.missing || []).filter(x => typeof x === 'string');
  // Keine Details trotz Spiel-IDs (Riot-Fehler): fuer die App dasselbe wie keine Liste.
  if (ids.length > 0 && loaded.size === 0 && !missing.includes('matches')) missing.push('matches');
  // Ohne Spiel-Liste von Riot ist `matches` leer, ohne dass der Spieler keine
  // Spiele hat: nicht zwischenspeichern, die App behaelt ihren Stand. Fehlt nur
  // ein Teil der Details, ebenfalls nicht festhalten (naechster Abruf holt sie).
  const partial = missing.includes('matches') || ids.some(id => !loaded.has(id));
  const after = (sp.get('after') || '').trim();
  // after = Adresse je neuem Spiel, aendert sich erst beim naechsten Spiel.
  // Steht das Spiel noch nicht in Riots Liste, nicht festhalten.
  const cache = partial || (after && !allIds.includes(after))
    ? NO_STORE
    : after && MATCH_ID.test(after)
      ? { cdn: 'public, s-maxage=900', browser: 'private, max-age=60' }
      : { cdn: 'public, s-maxage=120, stale-while-revalidate=600', browser: 'private, max-age=60' };
  return companionJson({
    v: COMPANION_API_VERSION,
    region: s.region ?? region,
    player: {
      name: s.summoner.name ?? name,
      puuid,
      icon: s.summoner.profileIconId ?? null,
      level: s.summoner.summonerLevel ?? null,
    },
    ranked: s.ranked
      ? {
          tier: s.ranked.tier ?? null,
          rank: s.ranked.rank ?? null,
          lp: s.ranked.leaguePoints ?? null,
          wins: s.ranked.wins ?? 0,
          losses: s.ranked.losses ?? 0,
        }
      : null,
    matches,
    nextStart,
    ...(missing.length ? { missing } : {}),
  }, cache);
}
