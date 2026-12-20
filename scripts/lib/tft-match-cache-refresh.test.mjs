/**
 * Auffrischung eines Besuchers: nur das laufende Set, davon nur die neuen Spiele
 * (User 20.12.2026). Datenbank und Riot sind nachgestellt.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refreshPlayerMatchCache } from './tft-match-cache-pg.mjs';

const PUUID = 'P-TEST';
const START = 1_764_543_600;

const raw = (id) => ({
  metadata: { match_id: id },
  info: {
    queue_id: id.includes('DOUBLE') ? 1160 : 1100, tft_set_number: 19, game_datetime: 1_764_640_000_000,
    participants: [{
      puuid: PUUID, placement: 3, level: 8, last_round: 30, total_damage_to_players: 90, gold_left: 2,
      units: [{ character_id: 'TFT19_Ahri', tier: 2, rarity: 4, itemNames: [] }], traits: [],
    }],
  },
});

/** fail: Spiel → Antworten der Reihe nach (die letzte bleibt); Zahl = Fehlercode, null = Netzfehler. */
function fakes({ ids, stored = [], state = null, fail = {}, listFails = false }) {
  const urls = [];
  const inserted = [];
  const checked = [];
  const stamped = [];
  const db = {
    async query(sql, params) {
      if (/^select checked_until/.test(sql)) return { rows: state ? [state] : [] };
      if (/^select match_id from tft_player_match_cache/.test(sql)) return { rows: stored.map(match_id => ({ match_id })) };
      if (/count\(\*\)::int as n/.test(sql)) return { rows: [{ n: stored.length + inserted.length }] };
      if (/insert into tft_player_match_cache/.test(sql)) {
        for (let i = 1; i < params.length; i += 18) inserted.push(params[i]);
        return { rows: [] };
      }
      if (/checked_until/.test(sql)) checked.push(params[2]);
      else if (/insert into tft_player_fetch_state/.test(sql)) stamped.push(params[3]);
      return { rows: [] };
    },
  };
  const riot = {
    async fetchJson(url) {
      urls.push(url);
      if (url.includes('/ids?')) {
        if (listFails) return { _status: 503 };
        const q = new URL(url).searchParams;
        return ids.slice(Number(q.get('start')), Number(q.get('start')) + Number(q.get('count')));
      }
      const id = url.split('/').pop();
      const bad = fail[id];
      if (!bad?.length) return raw(id);
      const answer = bad.length > 1 ? bad.shift() : bad[0];
      return answer === 'ok' ? raw(id) : answer === null ? null : { _status: answer };
    },
  };
  return { db, riot, urls, inserted, checked, stamped };
}

const visit = (f) => refreshPlayerMatchCache(f.db, PUUID, 'euw1', 'europe', f.riot, {
  force: true, syncSupabase: false, bundleGate: async () => 'ok', sinceChecked: true, startTimeSec: START,
});

test('ohne Stand ab dem Set-Start; gespeicherte Spiele werden nicht neu geladen', async () => {
  const f = fakes({ ids: ['A', 'B', 'C'], stored: ['B', 'C'] });
  await visit(f);
  assert.deepEqual(f.inserted, ['A']);
  assert.ok(f.urls[0].endsWith(`startTime=${START}`));
  assert.equal(f.urls.length, 2, 'eine Liste, ein Spiel');
  assert.equal(f.checked.length, 1);
});

test('mit Stand nur noch Spiele seit der letzten Durchsicht (eine Woche Ueberlappung)', async () => {
  const at = START + 10 * 86_400;
  const f = fakes({ ids: ['B'], stored: ['B'], state: { checked_until: new Date(at * 1000), total_cached_matches: 40, latest_match_id: 'B' } });
  assert.equal((await visit(f)).complete, true);
  assert.ok(f.urls[0].endsWith(`startTime=${at - 7 * 86_400}`));
  assert.equal(f.urls.length, 1);
  assert.equal(f.checked.length, 1);
});

test('leere Liste: Stand bleibt stehen, letztes Spiel und Anzahl bleiben', async () => {
  const f = fakes({ ids: [], state: { checked_until: new Date(START * 1000), total_cached_matches: 40, latest_match_id: 'B' } });
  assert.equal((await visit(f)).complete, true);
  assert.deepEqual([f.checked, f.stamped], [[], [40]]);
});

test('Spiel scheitert einmal mit 503: ein zweiter Versuch, dann lueckenlos', async () => {
  const f = fakes({ ids: ['A', 'B'], stored: ['B'], fail: { A: [503, 'ok'] } });
  assert.equal((await visit(f)).complete, true);
  assert.deepEqual(f.inserted, ['A']);
  assert.equal(f.checked.length, 1);
});

test('404 ist endgueltig und haelt nichts auf', async () => {
  const f = fakes({ ids: ['A', 'B'], stored: ['B'], fail: { A: [404] } });
  assert.equal((await visit(f)).complete, true);
  assert.equal(f.urls.length, 2, 'kein zweiter Versuch');
  assert.equal(f.checked.length, 1);
});

test('ein nicht ladbares Spiel haelt den Stand fest, Spiele ohne Wertung nicht', async () => {
  for (const [answer, calls] of [[503, 2], [429, 1], [403, 1], [null, 1]]) {
    const bad = fakes({ ids: ['A', 'B', 'C'], stored: ['B'], fail: { A: [answer] } });
    const r = await visit(bad);
    assert.equal(r.complete, false, String(answer));
    assert.deepEqual(bad.inserted, ['C'], 'das andere Spiel kommt an');
    assert.equal(bad.urls.filter(u => u.endsWith('/A')).length, calls, String(answer));
    // Auch last_fetched_at bleibt: sonst uebersprang der Nachtlauf den Spieler 5 Minuten lang.
    assert.deepEqual([bad.checked, bad.stamped], [[], []]);
  }
  const many = Array.from({ length: 8 }, (_, i) => `X${i}`);
  const down = fakes({ ids: [...many, 'B'], stored: ['B'], fail: Object.fromEntries(many.map(id => [id, [503]])) });
  assert.equal((await visit(down)).complete, false);
  assert.equal(down.urls.length, 9, 'bei einer Stoerung kein Nachfassen');
  const double = fakes({ ids: ['DOUBLE1', 'B'], stored: ['B'] });
  await visit(double);
  assert.deepEqual(double.inserted, []);
  assert.equal(double.checked.length, 1);
});

test('Riot antwortet nicht: kein Stand, keine Zeilen', async () => {
  const f = fakes({ ids: [], listFails: true });
  assert.equal((await visit(f)).complete, false);
  assert.deepEqual([f.checked, f.stamped], [[], []]);
  assert.deepEqual(f.inserted, []);
});

test('mehr als eine Seite seit dem Stand: alle Seiten werden durchgesehen', async () => {
  const ids = Array.from({ length: 450 }, (_, i) => `M${i}`);
  const f = fakes({ ids, stored: ids.filter(id => id !== 'M444') });
  await visit(f);
  assert.deepEqual(f.inserted, ['M444']);
  assert.equal(f.urls.filter(u => u.includes('/ids?')).length, 3);
  assert.equal(f.checked.length, 1);
});

test('Nacht-Lauf (ohne sinceChecked) setzt den Stand nie', async () => {
  const f = fakes({ ids: ['A'] });
  await refreshPlayerMatchCache(f.db, PUUID, 'euw1', 'europe', f.riot, {
    force: true, syncSupabase: false, bundleGate: async () => 'ok', startTimeSec: START, maxIds: 200,
  });
  assert.deepEqual(f.checked, []);
  // Eine Luecke aendert dort nichts: kein zweiter Versuch, der Zustand wird geschrieben wie immer.
  const gap = fakes({ ids: ['A', 'B'], stored: ['B'], fail: { A: [503] } });
  await refreshPlayerMatchCache(gap.db, PUUID, 'euw1', 'europe', gap.riot, {
    force: true, syncSupabase: false, bundleGate: async () => 'ok', startTimeSec: START, maxIds: 200,
  });
  assert.equal(gap.urls.length, 2);
  assert.deepEqual([gap.checked, gap.stamped], [[], [1]]);
});
