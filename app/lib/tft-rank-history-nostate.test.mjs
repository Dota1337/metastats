/**
 * Schreibweg der Set-Raenge ohne Set-Zustand (06.12.2026): liefert
 * tft_set_region_state keine Zeilen (Ladefehler), kennt der Schreibweg keine
 * beendeten Sets — dann wird nichts geschrieben, statt ungeschuetzt gegen die
 * Set-Sperre (0128) zu laufen. Eigene Datei, weil loadSetStates den Zustand
 * 60 s je Modul haelt. Kein Netz, keine DB.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supa.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
process.env.SET_RANK_READ = '0';

const PUUID = 'TESTPUUID-1111111111111111111111111111111111111111111111111111111111111111111';
const calls = [];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  const method = (init.method || 'GET').toUpperCase();
  calls.push({ url, method, body: init.body ? JSON.parse(init.body) : null });
  if (url.startsWith('https://supa.test/')) {
    if (url.includes('/tft_set_region_state')) return json({ message: 'down' }, 503);
    if (url.includes('/tft_player_rank_history')) {
      if (method !== 'GET') return new Response(null, { status: 204 });
      return json([{
        puuid: PUUID, region: 'kr', set_number: 18, set_label: 'TFTSet18', queue_id: 1100,
        peak_tier: null, peak_division: null, peak_lp: null, peak_rating_label: null, peak_src: null,
        end_tier: 'MASTER', end_division: null, end_lp: null, end_src: null, total_games: null,
        source: 'dakgg', peak_checked_at: null, peak_check: null, fetched_at: '2026-11-20T00:00:00+00:00',
      }]);
    }
    if (url.includes('/tft_player_rank_backfill_state')) return method === 'GET' ? json([]) : new Response(null, { status: 201 });
    return json([]);
  }
  if (url.startsWith('https://tft.dakgg.io/')) {
    if (url.includes('/league-logs')) return json({ summonerLeagueLogs: [{ tier: 'MASTER', lp: 80 }], meta: { totalCount: 1 } });
    return json({ summonerSeasons: [{ season: 'set18', tier: 'MASTER', rank: 'I' }] });
  }
  return json({}, 404);
};

const { ensureRankHistoryBackfilled, fillFromLogs } = await import('./tft-rank-history.ts');
const rankWrites = () => calls.filter(c => c.url.includes('/tft_player_rank_history') && c.method !== 'GET');

test('Set-Zustand nicht lesbar: Neuabruf schreibt keine Rang-Zeile, Status error', async () => {
  calls.length = 0;
  await ensureRankHistoryBackfilled(PUUID, 'kr', 'Name', 'TAG');
  assert.deepEqual(rankWrites(), [], 'weder Upsert noch Loeschen');
  const state = calls.find(c => c.url.includes('/tft_player_rank_backfill_state') && c.method === 'POST');
  assert.equal(state?.body[0].metatft_status, 'error');
  assert.match(state.body[0].metatft_error, /set_region_state unavailable/);
});

test('Set-Zustand nicht lesbar: Verlaufs-Nachtrag schreibt nichts', async () => {
  calls.length = 0;
  await fillFromLogs(PUUID, 'kr', 'Name', 'TAG');
  assert.deepEqual(rankWrites(), [], 'kein PATCH ohne Zustand');
});
