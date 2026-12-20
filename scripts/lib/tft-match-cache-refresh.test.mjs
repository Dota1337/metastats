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

function fakes({ ids, stored = [], state = null, fail = new Set(), listFails = false }) {
  const urls = [];
  const inserted = [];
  const checked = [];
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
      return fail.has(id) ? { _status: 503 } : raw(id);
    },
  };
  return { db, riot, urls, inserted, checked };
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

test('mit Stand nur noch Spiele seit der letzten Durchsicht (ein Tag Ueberlappung)', async () => {
  const at = START + 10 * 86_400;
  const f = fakes({ ids: [], state: { checked_until: new Date(at * 1000), total_cached_matches: 40, latest_match_id: 'B' } });
  await visit(f);
  assert.ok(f.urls[0].endsWith(`startTime=${at - 86_400}`));
  assert.equal(f.urls.length, 1);
});

test('ein nicht ladbares Spiel haelt den Stand fest, Spiele ohne Wertung nicht', async () => {
  const bad = fakes({ ids: ['A', 'B'], stored: ['B'], fail: new Set(['A']) });
  await visit(bad);
  assert.deepEqual(bad.checked, []);
  const double = fakes({ ids: ['DOUBLE1', 'B'], stored: ['B'] });
  await visit(double);
  assert.deepEqual(double.inserted, []);
  assert.equal(double.checked.length, 1);
});

test('Riot antwortet nicht: kein Stand, keine Zeilen', async () => {
  const f = fakes({ ids: [], listFails: true });
  await visit(f);
  assert.deepEqual(f.checked, []);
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
});
