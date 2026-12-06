/**
 * Schreibweg der Set-Raenge gegen die Set-Sperre (0128, Waechter set-abschluss/sperre,
 * 06.12.2026): Ladefehler schreibt nichts, Zeilen behalten ihre Region, gesperrte
 * Felder gehen nicht raus. Supabase, MetaTFT und dak.gg sind hier nachgestellt —
 * kein Netz, keine DB.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supa.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
process.env.SET_RANK_READ = '0';

const ENDED = '2026-12-01T21:25:56Z';
const FULL = '2026-12-01T19:22:47Z';
// Fest fuer die ganze Datei: loadSetStates haelt den Zustand 60 s.
const STATES = [
  { set_number: 18, region: 'kr', state: 'closed', hold: false, ended_at: ENDED, last_full_at: FULL, last_run_at: null },
  { set_number: 19, region: 'kr', state: 'open', hold: false, ended_at: null, last_full_at: null, last_run_at: null },
  { set_number: 18, region: 'la1', state: 'open', hold: false, ended_at: null, last_full_at: null, last_run_at: null },
];
const PUUID = 'TESTPUUID-0000000000000000000000000000000000000000000000000000000000000000000';

let history;      // Antwort auf GET tft_player_rank_history: Array oder HTTP-Status
let dakSeasons;   // summonerSeasons des dak.gg-Profils
let leagueLogs;   // summonerLeagueLogs je Saison
let calls;

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  const method = (init.method || 'GET').toUpperCase();
  calls.push({ url, method, body: init.body ? JSON.parse(init.body) : null });
  if (url.startsWith('https://supa.test/')) {
    if (url.includes('/tft_set_region_state')) return json(STATES);
    if (url.includes('/tft_player_rank_history')) {
      if (method !== 'GET') return new Response(null, { status: 204 });
      return typeof history === 'number' ? json({ message: 'boom' }, history) : json(history);
    }
    if (url.includes('/tft_player_rank_backfill_state')) return method === 'GET' ? json([]) : new Response(null, { status: 201 });
    if (url.includes('/tft_player_marketvalue_snapshots')) return json([]);
    return json([]);
  }
  if (url.startsWith('https://tft.dakgg.io/')) {
    if (url.includes('/league-logs')) {
      const season = /season=([^&]+)/.exec(url)?.[1];
      const logs = leagueLogs[season] || [];
      return json({ summonerLeagueLogs: logs, meta: { totalCount: logs.length } });
    }
    return json({ summonerSeasons: dakSeasons });
  }
  return json({}, 404); // MetaTFT und alles andere: kein Profil
};

const { ensureRankHistoryBackfilled, fillFromLogs } = await import('./tft-rank-history.ts');

const rankWrites = () => calls.filter(c => c.url.includes('/tft_player_rank_history') && c.method !== 'GET');
const stored = o => ({
  puuid: PUUID, region: 'kr', set_number: 18, set_label: 'TFTSet18', queue_id: 1100,
  peak_tier: null, peak_division: null, peak_lp: null, peak_rating_label: null, peak_src: null,
  end_tier: 'MASTER', end_division: null, end_lp: 50, end_src: null, total_games: 120,
  source: 'dakgg', peak_checked_at: null, peak_check: null, fetched_at: '2026-11-20T00:00:00+00:00', ...o,
});

beforeEach(() => {
  calls = [];
  dakSeasons = [{ season: 'set18', tier: 'MASTER', rank: 'I' }];
  leagueLogs = {};
});

test('gespeicherte Zeilen nicht lesbar: kein Rang-Schreibversuch, Status error', async () => {
  history = 500;
  const out = await ensureRankHistoryBackfilled(PUUID, 'kr', 'Name', 'TAG');
  assert.deepEqual(out, []);
  assert.deepEqual(rankWrites(), [], 'weder Upsert noch Loeschen noch PATCH');
  const state = calls.find(c => c.url.includes('/tft_player_rank_backfill_state') && c.method === 'POST');
  assert.equal(state.body[0].metatft_status, 'error');
  assert.match(state.body[0].metatft_error, /rank_history load failed HTTP 500/);
});

test('Gegenprobe: lesbar und leer → neue Zeile mit der Region des Aufrufs', async () => {
  history = [];
  await ensureRankHistoryBackfilled(PUUID, 'kr', 'Name', 'TAG');
  const [w] = rankWrites();
  assert.equal(w.method, 'POST');
  assert.deepEqual(w.body.map(r => [r.set_label, r.region, r.source]), [['TFTSet18', 'kr', 'dakgg']]);
});

test('Aufruf unter la1, Zeile in kr (gesperrt): kein Umzug, kein Loeschen', async () => {
  // Set 18 ohne Luecken, damit auch der Verlauf (fillFromLogs) nichts nachzutragen hat.
  const done = { peak_rating_label: 'dakgg-log:none', peak_checked_at: '2026-12-03T00:00:00+00:00', peak_check: 'kein-anker' };
  history = [stored(done), stored({ set_number: 17, set_label: 'TFTSet17', end_tier: 'GOLD', end_division: 'II', end_lp: null })];
  dakSeasons = [{ season: 'set17', tier: 'GOLD', rank: 'II' }, { season: 'set18', tier: 'MASTER', rank: 'I' }];
  await ensureRankHistoryBackfilled(PUUID, 'la1', 'Name', 'TAG');
  // Vorher: la1 spielt noch Set 18 → "dakgg-Zeile des laufenden Sets" → DELETE auf kr-18.
  assert.deepEqual(rankWrites(), []);
});

test('Verlauf: gesperrter Hoechststand wird nicht geschickt, erlaubte Spielzahl schon; Log ohne puuid', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  history = [stored({ peak_tier: 'GRANDMASTER', total_games: null, source: 'metatft', peak_checked_at: '2026-12-03T00:00:00+00:00', peak_check: 'ok' })];
  leagueLogs = { set18: [[Date.parse('2026-11-30T10:00:00Z'), 'Master', 'I', 300, 100]] };
  const res = await fillFromLogs(PUUID, 'la1', 'Name', 'TAG');
  assert.equal(res.failed, 0);
  const writes = rankWrites();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].method, 'PATCH');
  assert.deepEqual(writes[0].body, { peak_division: null, total_games: 100 }, 'peak_division unveraendert null');
  const logged = warn.mock.calls.map(c => c.arguments).filter(a => a[0] === '[rank-history] set_lock_predicted');
  assert.equal(logged.length, 1);
  const info = logged[0][1];
  assert.deepEqual({ set: info.set, region: info.region, fields: info.fields },
    { set: 'TFTSet18', region: 'kr', fields: ['peak_tier', 'peak_lp', 'peak_rating_label'] });
  assert.match(info.p, /^[0-9a-f]{8}$/);
  assert.ok(!JSON.stringify(logged).includes(PUUID.slice(0, 8)), 'keine puuid im Log');
});
