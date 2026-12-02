// Schreibweg der 3-Stunden-Stuecke (0124) gegen eine nachgebaute Supabase-
// Schnittstelle: Nachtlauf, Stueck, Nachtlauf nach Stuecken, Abbruch, Set-Wechsel.
// Es geht keine Anfrage hinaus (fetch ist ersetzt, fremde Hosts werfen).
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.test';
const { aggregateMatch, finalize, emptyAggregate } = await import('./tft-build-aggregator.mjs');
const W = await import('./tft-supabase-writer.mjs');

// Erfundene, aber formgleiche Riot-Partie (kein echter Spieler).
function syntheticMatch(id) {
  const units = [['TFT18_Ahri', 2], ['TFT18_Garen', 1], ['TFT18_Lux', 2], ['TFT18_Jinx', 3]];
  return {
    metadata: { match_id: id },
    info: {
      queue_id: 1100, queueId: 1100, tft_set_number: 18, game_version: 'Version 18.7', game_datetime: 1764500000000,
      participants: Array.from({ length: 8 }, (_, i) => ({
        puuid: `p${i}`, placement: i + 1, level: 8, gold_left: 0, last_round: 30, win: i < 4,
        units: units.map(([c, t]) => ({ character_id: c, itemNames: i === 0 && c === 'TFT18_Jinx' ? ['TFT_Item_InfinityEdge'] : [], name: '', rarity: 1, tier: t })),
        traits: [{ name: 'TFT18_Blossom', num_units: 3, style: 1, tier_current: 1, tier_total: 3 }],
      })),
    },
  };
}

const agg = emptyAggregate();
for (const id of ['EUW1_1000001', 'EUW1_1000002', 'EUW1_1000003']) {
  aggregateMatch(syntheticMatch(id), agg, { tierBucket: 'challenger', currentSet: 18, proPuuids: new Set(), catalog: null });
}
const payload = { set: 18, patch: '18.7', region: 'euw1', day: '2026-11-30', ...finalize(agg, { minUnitGames: 1, minItemGames: 1, minAugmentGames: 1, minCompGames: 1 }), catalog: null };

let reqs = [];
let sliceRows = [];
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  if (u.hostname !== 'fake.supabase.test') throw new Error(`blocked ${u.hostname}`);
  const table = u.pathname.replace('/rest/v1/', '');
  const method = init.method || 'GET';
  reqs.push({ method, table, q: Object.fromEntries(u.searchParams), body: init.body ? JSON.parse(init.body) : null });
  if (method === 'GET') {
    return new Response(JSON.stringify(table === 'tft_daily_slice_meta' ? sliceRows : []), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response(null, { status: method === 'POST' ? 201 : 204 });
};
const base = { region: 'euw1', day: '2026-11-30', patch: '18.7', setNumber: 18, payload, log: () => {} };
const writes = (t) => reqs.filter((x) => x.table === t && x.method !== 'GET');
const SIX = ['tft_daily_unit_stats', 'tft_daily_item_stats', 'tft_daily_trait_stats', 'tft_daily_trait_unitcount_stats', 'tft_daily_unit_top_items', 'tft_daily_unit_builds'];

test('Nachtlauf ohne Stuecke: run_id an den sechs Tabellen, alte Zeilen erst nach dem Schreiben weg, slice_meta unberuehrt', async () => {
  reqs = []; sliceRows = [];
  const r = await W.writeTftStatsToSupabase({ ...base, runId: 'FINAL1' });
  assert.deepEqual(r, { written: true, runId: 'FINAL1' });
  assert.ok(reqs.some((x) => x.method === 'POST' && x.table === 'tft_daily_crawl_meta'));
  assert.deepEqual(writes('tft_daily_slice_meta'), []);
  for (const t of SIX) {
    const posts = reqs.filter((x) => x.method === 'POST' && x.table === t);
    if (posts.length === 0) continue; // Tabelle ohne Zeilen in der kleinen Partie
    assert.ok(posts.every((p) => p.body.every((row) => row.run_id === 'FINAL1')), t);
    const iPost = reqs.findIndex((x) => x.method === 'POST' && x.table === t);
    const iStale = reqs.findIndex((x) => x.method === 'DELETE' && x.table === t && x.q.or === '(run_id.is.null,run_id.neq.FINAL1)');
    assert.ok(iStale > iPost, `${t}: Aufraeumen nach dem Schreiben`);
  }
  assert.ok(reqs.some((x) => x.method === 'POST' && x.table === 'tft_daily_unit_stats'), 'Units geschrieben');
});

test('Nachzaehlen (compsOnly): nur Comp-Teile und der Marker, Units/Items/Traits/Schatten unberuehrt', async () => {
  reqs = []; sliceRows = [];
  const withRest = { ...payload, restBoards: { challenger: 2 }, noCompBoards: { challenger: 1 } };
  const r = await W.writeTftStatsToSupabase({ ...base, payload: withRest, runId: 'RC1', catalogId: 77, compsOnly: true });
  assert.equal(r.written, true);
  assert.equal(r.failed, undefined);
  for (const t of [...SIX, 'tft_daily_comp_classic', 'tft_daily_comp_classic_bucket']) {
    assert.deepEqual(writes(t).filter((x) => x.method !== 'DELETE' || x.q.day === 'eq.2026-11-30'), [], t);
  }
  const meta = writes('tft_daily_crawl_meta');
  assert.ok(meta.length > 0 && meta.every((x) => x.method === 'PATCH'), 'crawl_meta nur geaendert, nie neu geschrieben');
  assert.ok(meta.every((x) => !('finished_at' in x.body)));
  const rest = meta.filter((x) => 'rest_boards' in x.body);
  assert.deepEqual(rest.map((x) => [x.q.bucket, x.body.rest_boards]), [['eq.challenger', 2]]);
  assert.deepEqual(meta.at(-1).body, { catalog_id: 77 });
  assert.equal(reqs.filter((x) => x.method !== 'GET').at(-1) === meta.at(-1) || reqs.indexOf(meta.at(-1)) > reqs.findIndex((x) => x.method === 'POST' && x.table === 'tft_daily_comp_stats'), true, 'Marker nach den Comp-Zeilen');
  await assert.rejects(W.writeTftStatsToSupabase({ ...base, runId: 'RC2', compsOnly: true }), /compsOnly/);
  await assert.rejects(W.writeTftStatsToSupabase({ ...base, runId: 'RC3', catalogId: 77, compsOnly: true, partial: true }), /compsOnly/);
});

test('rest_boards fehlt noch in der Datenbank: Marker wird trotzdem gesetzt', async () => {
  reqs = []; sliceRows = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (init.method === 'PATCH' && String(init.body).includes('rest_boards')) return new Response('{"code":"PGRST204"}', { status: 400 });
    return orig(url, init);
  };
  try {
    const r = await W.writeTftStatsToSupabase({ ...base, runId: 'RC4', catalogId: 78 });
    assert.equal(r.written, true);
    assert.deepEqual(writes('tft_daily_crawl_meta').at(-1).body, { catalog_id: 78 });
  } finally {
    globalThis.fetch = orig;
  }
});

test('Stueck: nie crawl_meta, Klassik oder Duelle; slice_meta zuletzt; Zeilen des vorigen Stuecks weg', async () => {
  reqs = []; sliceRows = [{ run_id: 'S0', set_number: 18 }];
  const r = await W.writeTftStatsToSupabase({ ...base, runId: 'S1', provisional: true });
  assert.equal(r.written, true);
  assert.deepEqual(writes('tft_daily_crawl_meta'), []);
  for (const t of ['tft_daily_comp_classic', 'tft_daily_comp_classic_bucket', 'tft_daily_comp_matchups']) {
    assert.ok(writes(t).every((x) => x.method === 'DELETE' && x.q.run_id === 'eq.S0'), `${t}: nur Aufraeumen des alten Stuecks`);
  }
  const meta = reqs.find((x) => x.method === 'POST' && x.table === 'tft_daily_slice_meta');
  assert.ok(meta.body.length > 0 && meta.body.every((row) => row.run_id === 'S1' && !('catalog_id' in row) && !('finished_at' in row) && row.slice_at));
  assert.ok(reqs.findIndex((x) => x.method === 'POST' && x.table === 'tft_daily_unit_stats') < reqs.indexOf(meta));
  assert.ok(reqs.some((x) => x.method === 'DELETE' && x.table === 'tft_daily_slice_meta' && x.q.run_id === 'neq.S1'));
  for (const t of W.RUN_ID_TABLES) assert.ok(reqs.some((x) => x.method === 'DELETE' && x.table === t && x.q.run_id === 'eq.S0'), t);
  // Das Stueck ersetzt den ganzen bisherigen Tag: alles mit anderer run_id weg, nach dem Schreiben
  const iStale = reqs.findIndex((x) => x.method === 'DELETE' && x.table === 'tft_daily_unit_stats' && x.q.or === '(run_id.is.null,run_id.neq.S1)');
  assert.ok(iStale > reqs.findIndex((x) => x.method === 'POST' && x.table === 'tft_daily_unit_stats'));
});

test('Stueck ohne lesbare slice_meta schreibt nicht', async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => (String(url).includes('tft_daily_slice_meta') && !init?.method ? new Response('x', { status: 503 }) : orig(url, init));
  try {
    await assert.rejects(W.writeTftStatsToSupabase({ ...base, runId: 'S2', provisional: true }));
  } finally {
    globalThis.fetch = orig;
  }
});

test('Nachtlauf nach Stuecken raeumt Stueck-Zeilen und slice_meta des Tages', async () => {
  reqs = []; sliceRows = [{ run_id: 'S1', set_number: 18 }];
  await W.writeTftStatsToSupabase({ ...base, runId: 'FINAL2' });
  for (const t of W.RUN_ID_TABLES) assert.ok(reqs.some((x) => x.method === 'DELETE' && x.table === t && x.q.run_id === 'eq.S1'), t);
  assert.ok(reqs.some((x) => x.method === 'DELETE' && x.table === 'tft_daily_slice_meta' && x.q.region === 'eq.euw1' && x.q.day === 'eq.2026-11-30' && !x.q.run_id));
});

test('Teilzahlen nach SIGTERM auf einem Tag mit Stuecken: nichts schreiben', async () => {
  reqs = []; sliceRows = [{ run_id: 'S1', set_number: 18 }];
  const r = await W.writeTftStatsToSupabase({ ...base, runId: 'P1', partial: true });
  assert.equal(r.written, false);
  assert.ok(reqs.every((x) => x.method === 'GET'));
});

test('Set-Wechsel-Tag: Stueck unter altem Set, Nachtlauf unter neuem — alte Set-Zeilen und Duelle weg', async () => {
  reqs = []; sliceRows = [{ run_id: 'S9', set_number: 18 }];
  await W.writeTftStatsToSupabase({ ...base, setNumber: 19, runId: 'FINAL3' });
  assert.ok(reqs.some((x) => x.method === 'DELETE' && x.table === 'tft_daily_unit_stats' && x.q.run_id === 'eq.S9' && x.q.set_number === 'eq.18'));
  assert.ok(reqs.some((x) => x.method === 'DELETE' && x.table === 'tft_daily_comp_matchups' && x.q.set_number === 'eq.18' && !x.q.run_id));
});

test('clearSliceDay: mit Stuecken alles weg, ohne Stuecke nur ein Lesezugriff', async () => {
  reqs = []; sliceRows = [{ run_id: 'S2', set_number: 18 }];
  assert.equal(await W.clearSliceDay({ region: 'euw1', day: '2026-11-30', log: () => {} }), 1);
  assert.ok(reqs.some((x) => x.method === 'DELETE' && x.table === 'tft_daily_slice_meta'));
  reqs = []; sliceRows = [];
  assert.equal(await W.clearSliceDay({ region: 'euw1', day: '2026-11-30', log: () => {} }), 0);
  assert.ok(reqs.every((x) => x.method === 'GET'));
});
