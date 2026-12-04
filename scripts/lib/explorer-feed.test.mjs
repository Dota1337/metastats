// Tests fuer den Explorer-Zufluss (lib/explorer-feed.mjs). Ohne Netz und DB.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  FEED_COLUMNS, feedAllowed, feedReadSql, feedRowsForMatch, listFeedFiles, openFeedWriter, pruneFeedDays,
} from './explorer-feed.mjs';

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'feed-test-'));
const quiet = () => {};

// Kleinste Riot-Partie, die buildCachedRow annimmt (Set 19, Ranked).
function match(id, n = 8) {
  return {
    metadata: { match_id: id },
    info: {
      queue_id: 1100, tft_set_number: 19, game_datetime: 1764900000000,
      participants: Array.from({ length: n }, (_, i) => ({
        puuid: `p${i}`, placement: i + 1, level: 8, last_round: 30, gold_left: 2, total_damage_to_players: 50,
        players_eliminated: 0,
        units: [{ character_id: 'TFT19_Olaf', tier: 2, itemNames: ['TFT_Item_Bloodthirster'] }],
        traits: [{ name: 'TFT19_Brawler', style: 1, tier_current: 1, num_units: 2 }],
      })),
    },
  };
}

test('feedAllowed: nur laufendes Set, voller Tag, mit Supabase, Schalter', () => {
  const base = { env: {}, mode: 'auto', skipSupabase: false, labelSet: 19, fileSet: 19 };
  assert.equal(feedAllowed(base), null);
  assert.match(feedAllowed({ ...base, env: { EXPLORER_FEED: '0' } }), /EXPLORER_FEED=0/);
  assert.match(feedAllowed({ ...base, mode: 'today' }), /Teiltag/);
  assert.match(feedAllowed({ ...base, skipSupabase: true }), /no-supabase/);
  assert.match(feedAllowed({ ...base, labelSet: 18 }), /nicht das laufende Set/);
  assert.match(feedAllowed({ ...base, labelSet: null }), /nicht das laufende Set/);
});

test('feedRowsForMatch: 8 Zeilen mit genau den Spalten des Baus', () => {
  const rows = feedRowsForMatch(match('EUW1_1'), 'euw1');
  assert.equal(rows.length, 8);
  for (const r of rows) {
    assert.deepEqual(Object.keys(r).sort(), Object.keys(FEED_COLUMNS).sort());
    assert.equal(r.match_id, 'EUW1_1');
    assert.equal(typeof r.units, 'string');
    assert.ok(Array.isArray(JSON.parse(r.units)));
    assert.ok(Array.isArray(JSON.parse(r.traits)));
  }
  assert.deepEqual(rows.map((r) => r.placement), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(feedRowsForMatch({ info: {} }, 'euw1'), []);
});

test('feedRowsForMatch: mehrere Bots („BOT“) bleiben getrennte Bretter mit eigenen Werten', () => {
  const m = match('EUW1_9');
  m.info.participants[2].puuid = 'BOT';
  m.info.participants[5].puuid = 'BOT';
  m.info.participants[5].level = 6;
  const rows = feedRowsForMatch(m, 'euw1');
  assert.equal(rows.length, 8);
  assert.equal(new Set(rows.map((r) => r.puuid)).size, 8);
  const bots = rows.filter((r) => r.puuid.startsWith('BOT#'));
  assert.deepEqual(bots.map((r) => [r.puuid, r.placement, r.level]), [['BOT#2', 3, 8], ['BOT#5', 6, 6]]);
  // Original bleibt unveraendert (die Tagesstatistik liest dieselbe Partie).
  assert.equal(m.info.participants[2].puuid, 'BOT');
});

test('Schreiber: commit → Datei + Zeiger, Inhalt lesbar', async () => {
  const root = tmpRoot();
  const w = openFeedWriter({ root, set: 19, day: '2026-12-03', region: 'euw1', log: quiet });
  w.add(match('EUW1_1'));
  w.add(match('EUW1_2'));
  assert.equal(await w.commit({ patch: '19.1' }), true);
  const dir = path.join(root, '19', '2026-12-03');
  const ptr = JSON.parse(fs.readFileSync(path.join(dir, 'euw1.json'), 'utf8'));
  assert.equal(ptr.matches, 2);
  assert.equal(ptr.rows, 16);
  assert.equal(ptr.patch, '19.1');
  const lines = zlib.gunzipSync(fs.readFileSync(path.join(dir, ptr.file))).toString().trim().split('\n');
  assert.equal(lines.length, 16);
  assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')).length, 0);
  const listed = listFeedFiles({ root, set: 19, fromDay: '2026-12-01', toDay: '2026-12-04' });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].region, 'euw1');
  assert.equal(listed[0].rows, 16);
  assert.ok(listed[0].at > 0);
});

test('Schreiber: abort → keine Datei, kein Zeiger, nichts gelistet', async () => {
  const root = tmpRoot();
  const w = openFeedWriter({ root, set: 19, day: '2026-12-03', region: 'kr', log: quiet });
  w.add(match('KR_1'));
  await w.abort('Lauf abgebrochen');
  assert.equal(await w.commit(), false, 'nach abort kein commit');
  const dir = path.join(root, '19', '2026-12-03');
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual(listFeedFiles({ root, set: 19, fromDay: '2026-12-01', toDay: '2026-12-04' }), []);
});

test('Schreiber: Lauf ohne commit (Absturz) hinterlaesst nur .tmp, nichts gelistet', async () => {
  const root = tmpRoot();
  const w = openFeedWriter({ root, set: 19, day: '2026-12-03', region: 'na1', log: quiet });
  w.add(match('NA1_1'));
  const dir = path.join(root, '19', '2026-12-03');
  assert.ok(fs.readdirSync(dir).every((f) => f.startsWith('.') && f.endsWith('.tmp')));
  assert.deepEqual(listFeedFiles({ root, set: 19, fromDay: '2026-12-01', toDay: '2026-12-04' }), []);
  await w.abort();
});

test('Schreiber: zweiter Lauf ersetzt den Zeiger, Liste zeigt nur den neuen', async () => {
  const root = tmpRoot();
  const a = openFeedWriter({ root, set: 19, day: '2026-12-03', region: 'euw1', log: quiet, now: 1000 });
  a.add(match('EUW1_1'));
  await a.commit();
  const b = openFeedWriter({ root, set: 19, day: '2026-12-03', region: 'euw1', log: quiet, now: 2000 });
  b.add(match('EUW1_1'));
  b.add(match('EUW1_2'));
  await b.commit();
  const listed = listFeedFiles({ root, set: 19, fromDay: '2026-12-03', toDay: '2026-12-03' });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].rows, 16);
  assert.ok(listed[0].id.endsWith(b.runId));
});

test('Schreiber: leerer Tag → Zeiger mit 0 Spielen', async () => {
  const root = tmpRoot();
  const w = openFeedWriter({ root, set: 19, day: '2026-12-03', region: 'oc1', log: quiet });
  assert.equal(await w.commit(), true);
  const listed = listFeedFiles({ root, set: 19, fromDay: '2026-12-03', toDay: '2026-12-03' });
  assert.equal(listed[0].rows, 0);
});

test('Schreiber: ungueltige Eingaben werfen vor dem Anlegen', () => {
  const root = tmpRoot();
  assert.throws(() => openFeedWriter({ root, set: 19, day: '03.12.2026', region: 'euw1', log: quiet }));
  assert.throws(() => openFeedWriter({ root, set: 19, day: '2026-12-03', region: '../x', log: quiet }));
  assert.throws(() => openFeedWriter({ root, set: 0, day: '2026-12-03', region: 'euw1', log: quiet }));
  assert.deepEqual(fs.readdirSync(root), []);
});

test('listFeedFiles: falsches Set, fehlende Datei, kaputter Zeiger, Pfad im Dateinamen → uebersprungen', async () => {
  const root = tmpRoot();
  const w = openFeedWriter({ root, set: 19, day: '2026-12-03', region: 'euw1', log: quiet });
  w.add(match('EUW1_1'));
  await w.commit();
  const dir = path.join(root, '19', '2026-12-03');
  fs.writeFileSync(path.join(dir, 'kr.json'), '{kaputt');
  fs.writeFileSync(path.join(dir, 'na1.json'), JSON.stringify({ v: 1, set: 19, day: '2026-12-03', region: 'na1', runId: 'x', file: 'na1.x.ndjson.gz' }));
  fs.writeFileSync(path.join(dir, 'br1.json'), JSON.stringify({ v: 1, set: 18, day: '2026-12-03', region: 'br1', runId: 'x', file: 'br1.x.ndjson.gz' }));
  fs.writeFileSync(path.join(dir, 'la1.json'), JSON.stringify({ v: 1, set: 19, day: '2026-12-03', region: 'la1', runId: 'x', file: '../la1.ndjson.gz' }));
  const listed = listFeedFiles({ root, set: 19, fromDay: '2026-12-01', toDay: '2026-12-31' });
  assert.deepEqual(listed.map((f) => f.region), ['euw1']);
  assert.deepEqual(listFeedFiles({ root, set: 19, fromDay: '2026-12-04', toDay: '2026-12-31' }), []);
  assert.deepEqual(listFeedFiles({ root, set: 20, fromDay: '2026-12-01', toDay: '2026-12-31' }), []);
});

test('pruneFeedDays: nur Tage vor keepFrom, nur das genannte Set', () => {
  const root = tmpRoot();
  for (const [set, day] of [[19, '2026-12-01'], [19, '2026-12-02'], [19, '2026-12-03'], [18, '2026-10-01']]) {
    fs.mkdirSync(path.join(root, String(set), day), { recursive: true });
  }
  fs.mkdirSync(path.join(root, '19', 'kein-tag'), { recursive: true });
  assert.deepEqual(pruneFeedDays({ root, set: 19, keepFrom: '2026-12-02' }), ['2026-12-01']);
  assert.deepEqual(fs.readdirSync(path.join(root, '19')).sort(), ['2026-12-02', '2026-12-03', 'kein-tag']);
  assert.deepEqual(fs.readdirSync(path.join(root, '18')), ['2026-10-01']);
  assert.deepEqual(pruneFeedDays({ root, set: 21, keepFrom: '2026-12-02' }), []);
});

test('feedReadSql: Fenster, Spalten, Quoting, leere Liste', () => {
  const sql = feedReadSql({ table: 'feedraw', paths: ["/a/b'c.ndjson.gz"], wMs: 10, endMs: 20 });
  assert.match(sql, /CREATE TABLE feedraw AS/);
  assert.match(sql, /md5_number_upper\(match_id \|\| puuid\) AS rk_key/);
  assert.match(sql, /NULL::BIGINT AS fetched_ms/);
  assert.match(sql, /game_datetime >= 10 AND game_datetime < 20/);
  assert.ok(sql.includes("'/a/b''c.ndjson.gz'"));
  assert.ok(!/LIMIT/.test(sql));
  assert.match(feedReadSql({ table: 't', paths: ['/x'], wMs: 1, endMs: 2, limit: 5 }), /LIMIT 5/);
  assert.throws(() => feedReadSql({ table: 't', paths: [], wMs: 1, endMs: 2 }));
});
