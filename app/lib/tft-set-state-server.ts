// Zustand der Sets je Region aus Supabase lesen + Raenge eintragen, die ein
// Profilaufruf ohnehin bei Riot geholt hat (Migration 0126).
//
// Der Zustand wird 60 s je Instanz gehalten. Ohne Antwort gibt es keinen
// Zustand ([]), und die Aufrufer verhalten sich wie vor 0126.

import { openSet } from './tft-set-state.mjs';
import type { SetRankRow } from './tft-set-rank-merge';
import { rankScore } from './tft-rank-score.mjs';

const SUPA_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

export interface SetStateRow {
  set_number: number;
  region: string;
  state: 'open' | 'reset_pending' | 'ended' | 'closing' | 'closed';
  hold: boolean;
  ended_at: string | null;
  last_full_at: string | null;
  last_run_at: string | null;
}

const TTL_MS = 60_000;
/** Aelter = der 15-Minuten-Sammler steht; dann keine Raenge eintragen. */
const STATE_FRESH_MS = 60 * 60_000;
let cached: { at: number; rows: Promise<SetStateRow[]> } | null = null;

export function loadSetStates(): Promise<SetStateRow[]> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.rows;
  const rows = fetchStates().catch(() => {
    // Fehlschlag nicht eine Minute lang festhalten.
    if (cached?.rows === rows) cached = null;
    return [] as SetStateRow[];
  });
  cached = { at: Date.now(), rows };
  return rows;
}

async function fetchStates(): Promise<SetStateRow[]> {
  if (!SUPA_URL || !SUPA_KEY) return [];
  const res = await fetch(
    `${SUPA_URL}/rest/v1/tft_set_region_state?select=set_number,region,state,hold,ended_at,last_full_at,last_run_at&order=set_number`,
    { headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` }, cache: 'no-store', signal: AbortSignal.timeout(3000) },
  );
  if (!res.ok) throw new Error(`set_region_state HTTP ${res.status}`);
  return res.json();
}

/**
 * Set, zu dem der Live-Rang der Region gehoert. undefined = kein Zustand
 * gefuehrt (Aufrufer nimmt das laufende Set), null = gerade zurueckgesetzt.
 */
export async function liveRankSet(region: string): Promise<number | null | undefined> {
  const rows = (await loadSetStates()).filter(r => r.region === region);
  return rows.length ? openSet(rows) : undefined;
}

/** Riots Raenge eines Spielers je Set (Hoechst- und letzter Stand). Wirft nie. SET_RANK_READ=0 schaltet ab. */
export async function loadSetRanks(puuid: string, region: string): Promise<SetRankRow[]> {
  if (process.env.SET_RANK_READ === '0' || !SUPA_URL || !SUPA_KEY) return [];
  try {
    const res = await fetch(
      `${SUPA_URL}/rest/v1/tft_player_set_rank?puuid=eq.${encodeURIComponent(puuid)}&region=eq.${encodeURIComponent(region)}`
      + '&select=region,set_number,peak_tier,peak_rank,peak_lp,peak_src,last_tier,last_rank,last_lp,last_games,end_ok',
      { headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` }, cache: 'no-store', signal: AbortSignal.timeout(3000) },
    );
    return res.ok ? await res.json() : [];
  } catch {
    return [];
  }
}

/**
 * Live-Rang eines Profilaufrufs eintragen (Hoechststand + letzter Stand). Das
 * Set bestimmt die Datenbank. Nur bei frischem Zustand: nach einem Reset dauert
 * es fuenf Platzierungsspiele bis zum ersten Rang, der Sammler sieht ihn vorher.
 * Wirft nie. Schalter SET_RANK_WRITE=0.
 */
export async function observeLiveRank(
  puuid: string, region: string,
  ranked: { tier?: string; rank?: string; leaguePoints?: number; wins?: number; losses?: number } | null,
): Promise<void> {
  if (process.env.SET_RANK_WRITE === '0' || !ranked?.tier || !SUPA_URL || !SUPA_KEY) return;
  const games = Number(ranked.wins ?? NaN) + Number(ranked.losses ?? NaN);
  if (!Number.isFinite(games) || rankScore(ranked.tier, ranked.rank, ranked.leaguePoints) === null) return;
  try {
    const rows = (await loadSetStates()).filter(r => r.region === region);
    const lead = rows.find(r => r.state === 'open');
    if (openSet(rows) === null || !lead?.last_run_at) return;
    if (Date.now() - Date.parse(lead.last_run_at) > STATE_FRESH_MS) return;
    const res = await fetch(`${SUPA_URL}/rest/v1/rpc/tft_set_rank_observe`, {
      method: 'POST',
      headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_rows: [{
          puuid, region, tier: ranked.tier, rank: ranked.rank ?? null, lp: ranked.leaguePoints ?? 0, games,
          at: new Date().toISOString(), src: 'riot',
        }],
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.warn(`set_rank_observe HTTP ${res.status}`);
  } catch (err) {
    console.warn('set_rank_observe:', err instanceof Error ? err.message : err);
  }
}
