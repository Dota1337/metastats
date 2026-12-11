// Echte Spiele je Patch (Migration 0132 get_tft_patch_games, Welle 1, User
// 11.12.2026) — NUR fuer die Anzeige: Patch-Liste (Route, Startdaten), RSS.
//
// get_tft_available_patches (0045) liefert total_matches als Spielerbretter
// (8 je Spiel, pro_pool doppelt): 19.1b 3.498.072 statt 427.841 Spiele.
// total_matches bleibt fuer establishedPatches/PATCH_MIN_GAMES (die Grenze
// 100.000 ist in Brettern gemessen) — `games` darf dort nie hinein
// (Waechter tft-patch-games.test.mjs).
//
// Eigener Zwischenspeicher je Fenster wie die Patchliste (6 h, Fehler 60 s).
// Scheitert die Abfrage, fehlt die Zahl — die Seite zeigt „—“, nie die Bretter.
import { callRpc, type PatchInfo } from './tft-supabase-reader';

const GAMES_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const GAMES_NEGATIVE_TTL_MS = 60 * 1000;
const GAMES_RPC_TIMEOUT_MS = 4000;

interface GamesRow { patch: string; set_number: number | string; games: number | string | null }

const cache = new Map<number, { ts: number; ok: boolean; games: Map<string, number> }>();
const inflight = new Map<number, Promise<Map<string, number>>>();

export const patchGamesKey = (patch: string, set: number | string) => `${set}|${patch}`;

/** Zeilen der Funktion → Spiele je Patch und Set; 0, leer oder Unsinn fehlt. */
export function patchGamesFromRows(rows: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (!Array.isArray(rows)) return out;
  for (const r of rows as GamesRow[]) {
    const games = Number(r?.games);
    if (!r || typeof r.patch !== 'string' || r.set_number == null || !Number.isFinite(games) || games <= 0) continue;
    out.set(patchGamesKey(r.patch, r.set_number), Math.round(games));
  }
  return out;
}

/** Patchliste mit `games` (null = unbekannt). total_matches bleibt unveraendert. */
export function withPatchGames<T extends Pick<PatchInfo, 'patch' | 'set_number'>>(
  patches: T[], games: Map<string, number>,
): Array<T & { games: number | null }> {
  return patches.map(p => ({ ...p, games: games.get(patchGamesKey(p.patch, p.set_number)) ?? null }));
}

export async function getPatchGames(days = 30): Promise<Map<string, number>> {
  const now = Date.now();
  const hit = cache.get(days);
  if (hit && now - hit.ts < (hit.ok ? GAMES_CACHE_TTL_MS : GAMES_NEGATIVE_TTL_MS)) return hit.games;
  const running = inflight.get(days);
  if (running) return running;
  const job = callRpc<GamesRow[]>('get_tft_patch_games', { p_days: days }, GAMES_RPC_TIMEOUT_MS)
    .then(rows => {
      const games = patchGamesFromRows(rows);
      cache.set(days, { ts: Date.now(), ok: true, games });
      return games;
    }, err => {
      console.error('[patch-games] Spiele je Patch nicht lesbar:', (err as Error)?.message ?? err);
      // Letzten guten Stand behalten, sonst leer (→ „—“).
      const games = hit?.ok ? hit.games : new Map<string, number>();
      cache.set(days, { ts: Date.now(), ok: false, games });
      return games;
    })
    .finally(() => inflight.delete(days));
  inflight.set(days, job);
  return job;
}
