/**
 * refreshPlayerMatchCache gegen fehlende Set-Dateien (06.12.2026, vn2-Vorfall
 * 02.12.): kein Spiel wird ohne die Set-Datei seines Sets eingeordnet und
 * gespeichert. Datenbank und Riot sind nachgestellt, der Schutz eingespeist.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refreshPlayerMatchCache } from './tft-match-cache-pg.mjs';

const PUUID = 'P-TEST';
const raw = (id, set) => ({
  metadata: { match_id: id },
  info: {
    queue_id: 1100, tft_set_number: set, game_datetime: 1_764_640_000_000,
    participants: [{
      puuid: PUUID, placement: 3, level: 8, last_round: 30, total_damage_to_players: 90, gold_left: 2,
      units: [{ character_id: `TFT${set}_Ahri`, tier: 2, rarity: 4, itemNames: [] }], traits: [],
    }],
  },
});
const MATCHES = { VN2_19: raw('VN2_19', 19), VN2_18: raw('VN2_18', 18) };

function fakes() {
  const inserted = [];
  const db = {
    async query(sql, params) {
      if (/^select match_id from tft_player_match_cache/.test(sql)) return { rows: [] };
      if (/count\(\*\)::int as n/.test(sql)) return { rows: [{ n: inserted.length }] };
      if (/insert into tft_player_match_cache/.test(sql)) {
        for (let i = 1; i < params.length; i += 18) inserted.push(params[i]);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  const riot = {
    async fetchJson(url) {
      if (url.includes('/ids?')) return url.includes('start=0&') ? Object.keys(MATCHES) : [];
      return MATCHES[url.split('/').pop()] ?? null;
    },
  };
  return { db, riot, inserted };
}

test('skip: Spiel ohne Set-Datei wird nicht gespeichert und gezaehlt, das andere schon', async () => {
  const { db, riot, inserted } = fakes();
  const modes = [];
  const bundleGate = async (set, mode) => { modes.push([set, mode]); return set === 19 ? 'skip' : 'ok'; };
  const res = await refreshPlayerMatchCache(db, PUUID, 'vn2', 'sea', riot, {
    force: true, syncSupabase: false, onMissingBundle: 'skip', bundleGate,
  });
  assert.deepEqual(inserted, ['VN2_18']);
  assert.equal(res.bundleSkipped, 1);
  assert.equal(res.newMatches, 1);
  assert.deepEqual(modes.sort(), [[18, 'skip'], [19, 'skip']]);
});

test('wait (Standard): laeuft das Warten ab, faellt der Spieler aus — nichts wird gespeichert', async () => {
  const { db, riot, inserted } = fakes();
  const modes = [];
  const bundleGate = async (set, mode) => {
    modes.push(mode);
    if (set === 19) throw Object.assign(new Error('bundle_missing: tft-assets-19.json fehlt'), { code: 'BUNDLE_MISSING' });
    return 'ok';
  };
  await assert.rejects(
    refreshPlayerMatchCache(db, PUUID, 'vn2', 'sea', riot, { force: true, syncSupabase: false, bundleGate }),
    { code: 'BUNDLE_MISSING' },
  );
  assert.deepEqual(inserted, [], 'keine Zeile, also auch kein falscher Comp-Name');
  assert.ok(modes.every((m) => m === 'wait'));
});

test('Gegenprobe: Set-Datei da → beide Spiele gespeichert, nichts uebersprungen', async () => {
  const { db, riot, inserted } = fakes();
  const res = await refreshPlayerMatchCache(db, PUUID, 'vn2', 'sea', riot, {
    force: true, syncSupabase: false, bundleGate: async () => 'ok',
  });
  assert.deepEqual(inserted.sort(), ['VN2_18', 'VN2_19']);
  assert.equal(res.bundleSkipped, 0);
});
