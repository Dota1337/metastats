// Tests fuer Teil 3 (3-Stunden-Stuecke): Reihenfolge, Ablage, Spieler-Auswahl,
// Aufraeumen der Stueck-Zeilen, Spuren und Schalter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { mapPool, orderedPool } from './ordered-pool.mjs';
import { openMatchStore, pruneStore, prevDay, recentDays, STORE_KEEP_DAYS, MATCH_ID_RE } from './tft-match-store.mjs';
import { queryReason, nextPlayerState, MAX_PENDING_TRIES } from './tft-slice-players.mjs';
import { buildMatchOrder, uniqueByPuuid, rankedCount, createDiscovery, DEFAULT_SAMPLE_SIZES } from './tft-allranks-discovery.mjs';
import { sliceCleanupPlan, distinctSliceRuns, RUN_ID_TABLES, DAILY_TABLES } from './tft-supabase-writer.mjs';
import { laneGroups, runLanes, sliceSwitch, sliceTooLate, crawlConcurrency, lanesOn } from './tft-crawl-lanes.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('orderedPool: verarbeitet streng in Reihenfolge, auch bei wild gemischten Antwortzeiten', async () => {
  const items = Array.from({ length: 60 }, (_, i) => i);
  const seen = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const r = await orderedPool(items, { concurrency: 6 }, async (x) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await sleep((x * 7919) % 13);
    inFlight--;
    return x * 2;
  }, (v, item, i) => { assert.equal(v, item * 2); seen.push(i); });
  assert.deepEqual(seen, items);
  assert.equal(r.consumed, 60);
  assert.equal(r.stopped, false);
  assert.ok(maxInFlight <= 6 && maxInFlight > 1, `parallel: ${maxInFlight}`);
});

test('orderedPool: haelt hoechstens maxAhead Ergebnisse vor', async () => {
  const items = Array.from({ length: 40 }, (_, i) => i);
  let started = 0;
  let consumed = 0;
  let maxGap = 0;
  await orderedPool(items, { concurrency: 4, maxAhead: 5 }, async (x) => {
    started++;
    maxGap = Math.max(maxGap, started - consumed);
    await sleep(x === 0 ? 30 : 1);
    return x;
  }, () => { consumed++; });
  assert.ok(maxGap <= 5, `Abstand ${maxGap}`);
});

test('orderedPool: Stopp laesst einen lueckenlosen Anfang verarbeitet zurueck', async () => {
  const items = Array.from({ length: 100 }, (_, i) => i);
  const seen = [];
  let stop = false;
  const r = await orderedPool(items, { concurrency: 5, shouldStop: () => stop }, async (x) => {
    await sleep((x * 31) % 7);
    if (x === 20) stop = true;
    return x;
  }, (v) => seen.push(v));
  assert.equal(r.stopped, true);
  assert.deepEqual(seen, Array.from({ length: seen.length }, (_, i) => i));
  assert.ok(seen.length >= 21 && seen.length < 100);
});

test('orderedPool: mit concurrency 1 genau der alte Ablauf', async () => {
  const log = [];
  await orderedPool([1, 2, 3], { concurrency: 1 }, async (x) => { log.push(`f${x}`); return x; }, (v) => log.push(`c${v}`));
  assert.deepEqual(log, ['f1', 'c1', 'f2', 'c2', 'f3', 'c3']);
});

test('mapPool: Ergebnisse an ihrem Platz, Stopp beendet nur den Start neuer Eintraege', async () => {
  const { results, done } = await mapPool([5, 1, 3, 2], 3, async (x) => { await sleep(x); return x * 10; });
  assert.deepEqual(results, [50, 10, 30, 20]);
  assert.deepEqual(done, [true, true, true, true]);
  let n = 0;
  const r2 = await mapPool(Array.from({ length: 50 }, (_, i) => i), 2, async (x) => { n++; await sleep(1); return x; }, { shouldStop: () => n >= 10 });
  const doneCount = r2.done.filter(Boolean).length;
  assert.ok(doneCount >= 10 && doneCount < 50);
  assert.deepEqual(r2.done.slice(0, doneCount), Array(doneCount).fill(true), 'fertig ist ein Anfang');
});

test('Ablage: ablegen, lesen, kaputte Datei gilt als fehlend', () => {
  const root = mkdtempSync(join(tmpdir(), 'tftstore-'));
  try {
    const s = openMatchStore(root, '2026-12-02', 'euw1');
    assert.equal(s.has('EUW1_1234567890'), false);
    assert.equal(s.put('EUW1_1234567890', { info: { queue_id: 1100 } }), true);
    assert.equal(s.put('../etc/passwd', { x: 1 }), false, 'keine Pfade');
    assert.equal(s.has('EUW1_1234567890'), true);
    assert.deepEqual(s.get('EUW1_1234567890'), { info: { queue_id: 1100 } });
    // neue Instanz liest den Bestand von der Platte
    const s2 = openMatchStore(root, '2026-12-02', 'euw1');
    assert.equal(s2.size(), 1);
    // kaputte Datei
    writeFileSync(join(s2.dir, 'm', 'EUW1_9999999999.json.gz'), 'kein gzip');
    const s3 = openMatchStore(root, '2026-12-02', 'euw1');
    assert.equal(s3.has('EUW1_9999999999'), true);
    assert.equal(s3.get('EUW1_9999999999'), null);
    assert.equal(s3.has('EUW1_9999999999'), false);
    assert.equal(existsSync(join(s3.dir, 'm', 'EUW1_9999999999.json.gz')), false);
    // Reste
    writeFileSync(join(s3.dir, 'm', 'EUW1_1.json.gz.123.tmp'), 'x');
    assert.equal(s3.cleanTmp(), 1);
    // JSON mit Tag/Region-Pruefung
    s3.writeJson('players.json', { players: { a: { count: 3 } } });
    assert.deepEqual(s3.readJson('players.json').players, { a: { count: 3 } });
    assert.equal(openMatchStore(root, '2026-12-03', 'euw1').readJson('players.json'), null);
    assert.throws(() => openMatchStore(root, '2026-12-0x', 'euw1'));
    assert.throws(() => openMatchStore(root, '2026-12-02', '../x'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Ablage: pruneStore behaelt nur die genannten Tage', () => {
  const root = mkdtempSync(join(tmpdir(), 'tftstore-'));
  try {
    for (const d of ['2026-11-30', '2026-12-01', '2026-12-02']) mkdirSync(join(root, d, 'euw1'), { recursive: true });
    mkdirSync(join(root, 'anderes'));
    const removed = pruneStore(root, ['2026-12-02', prevDay('2026-12-02')]);
    assert.deepEqual(removed, ['2026-11-30']);
    assert.deepEqual(readdirSync(root).sort(), ['2026-12-01', '2026-12-02', 'anderes']);
    assert.deepEqual(pruneStore(join(root, 'fehlt'), []), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Ablage: Sammeltage zaehlen, Monats-/Jahreswechsel und Schalttag, nie weniger als 2', () => {
  assert.equal(recentDays('2026-12-06', STORE_KEEP_DAYS).length, STORE_KEEP_DAYS);
  const week = recentDays('2027-01-03', 9);
  assert.equal(week.length, 9);
  assert.equal(week[0], '2027-01-03');
  assert.equal(week[8], '2026-12-26');
  assert.ok(recentDays('2028-03-01', 3).includes('2028-02-29'));
  for (const n of [0, 1, NaN, 2.5]) assert.throws(() => recentDays('2026-12-06', n));
  assert.throws(() => recentDays('06.12.2026', 9));
  const root = mkdtempSync(join(tmpdir(), 'tftstore-'));
  try {
    const days = ['2026-11-25', '2026-11-26', '2026-11-27', ...recentDays('2026-12-06', 9)];
    for (const d of days) mkdirSync(join(root, d, 'euw1'), { recursive: true });
    // Zu kurze Liste: nichts loeschen, auch nicht den laufenden Tag.
    assert.deepEqual(pruneStore(root, []), []);
    assert.deepEqual(pruneStore(root, ['2026-12-06']), []);
    assert.equal(readdirSync(root).length, days.length);
    // Grenze: D-8 (28.11.) bleibt, D-9 und aelter gehen.
    assert.deepEqual(pruneStore(root, recentDays('2026-12-06', 9)), ['2026-11-25', '2026-11-26', '2026-11-27']);
    assert.ok(existsSync(join(root, '2026-11-28')) && existsSync(join(root, '2026-12-06')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Ablage reicht fuer das laengste Fenster der Seite plus Puffer', () => {
  const src = readFileSync(new URL('../../app/lib/tft-filters.ts', import.meta.url), 'utf8');
  const m = /export const DAYS_MAX = (\d+);/.exec(src);
  assert.ok(m, 'DAYS_MAX nicht gefunden');
  // Laufender Tag + 7 Fenstertage + 1 Puffer fuer einen ausgefallenen Nachtlauf.
  assert.ok(STORE_KEEP_DAYS >= Number(m[1]) + 2, `STORE_KEEP_DAYS ${STORE_KEEP_DAYS} < DAYS_MAX ${m[1]} + 2`);
  // Verlaufskurve (30-Tage-Ansicht, Dateien 35 Tage) ebenso nachzaehlbar.
  const trend = /export const COMP_TREND_WINDOW_DAYS = (\d+);/.exec(readFileSync(new URL('../../app/lib/comp-trend-files.mjs', import.meta.url), 'utf8'));
  assert.ok(trend, 'COMP_TREND_WINDOW_DAYS nicht gefunden');
  assert.ok(STORE_KEEP_DAYS >= Number(trend[1]) + 2, `STORE_KEEP_DAYS ${STORE_KEEP_DAYS} < COMP_TREND_WINDOW_DAYS ${trend[1]} + 2`);
});

test('Spiel-IDs aller aktiven Regionen passen zum Ablage-Muster', () => {
  for (const id of ['EUW1_8062747345', 'KR_7781234567', 'ME1_123456789', 'OC1_598765432', 'VN2_812345678', 'LA2_1599988877', 'RU_512345678']) {
    assert.ok(MATCH_ID_RE.test(id), id);
  }
});

test('Spieler-Auswahl: wer neu abgefragt wird', () => {
  assert.equal(queryReason(undefined, { count: 10 }), 'new');
  assert.equal(queryReason({ count: 10, pending: true }, { count: 10 }), 'pending');
  assert.equal(queryReason({ count: 10 }, { count: 11 }), 'changed');
  assert.equal(queryReason({ count: 10 }, { count: 10 }), null);
  assert.equal(queryReason({ count: null }, { count: 10 }), 'no-count');
  assert.equal(queryReason({ count: 10 }, { count: null }), 'no-count');
});

test('Spieler-Stand: Spielzahl nur nach sauberem Abruf, Luecken bleiben markiert', () => {
  const ranked = (id) => (id.startsWith('R') ? true : id.startsWith('N') ? false : null);
  // Abruf fehlgeschlagen: alte Zahl bleibt, markiert
  assert.deepEqual(nextPlayerState({ prev: { count: 10, ids: ['R1'] }, entry: { count: 12 }, fetched: { ok: false }, rankedOf: ranked }),
    { count: 10, ids: ['R1'], pending: true, tries: 1 });
  // zwei neue gewertete Spiele gefunden: gedeckt
  assert.deepEqual(nextPlayerState({ prev: { count: 10, ids: ['R1'] }, entry: { count: 12 }, fetched: { ok: true, ids: ['R3', 'R2', 'R1'] }, rankedOf: ranked }),
    { count: 12, ids: ['R3', 'R2', 'R1'], pending: false, tries: 0 });
  // ein Spiel fehlt noch in Riots Liste: nur die gedeckte Zahl merken
  const s = nextPlayerState({ prev: { count: 10, ids: ['R1'] }, entry: { count: 12 }, fetched: { ok: true, ids: ['R2', 'N9', 'R1'] }, rankedOf: ranked });
  assert.deepEqual(s, { count: 11, ids: ['R2', 'N9', 'R1'], pending: true, tries: 1 });
  assert.equal(queryReason(s, { count: 12 }), 'pending');
  // nach MAX_PENDING_TRIES wird die volle Zahl uebernommen
  let st = { count: 11, ids: ['R2'], pending: true, tries: MAX_PENDING_TRIES };
  st = nextPlayerState({ prev: st, entry: { count: 12 }, fetched: { ok: true, ids: ['R2'] }, rankedOf: ranked });
  assert.deepEqual(st, { count: 12, ids: ['R2'], pending: false, tries: 0 });
  // Daten eines neuen Spiels fehlen: markiert
  assert.equal(nextPlayerState({ prev: undefined, entry: { count: 5 }, fetched: { ok: true, ids: ['X1'] }, rankedOf: ranked }).pending, true);
  // neuer Spieler, alles da
  assert.deepEqual(nextPlayerState({ prev: undefined, entry: { count: 5 }, fetched: { ok: true, ids: ['R1'] }, rankedOf: ranked }),
    { count: 5, ids: ['R1'], pending: false, tries: 0 });
  // nicht abgefragt: Stand bleibt
  assert.deepEqual(nextPlayerState({ prev: { count: 5, ids: ['R1'], pending: false, tries: 0 }, entry: { count: 5 }, fetched: null, rankedOf: ranked }),
    { count: 5, ids: ['R1'], pending: false, tries: 0 });
});

test('Spiel-Reihenfolge wie im Sammler: erstes Auftreten, Rang des ersten Finders', () => {
  const players = [{ puuid: 'a', tier: 'CHALLENGER' }, { puuid: 'b', tier: 'MASTER' }, { puuid: 'c', tier: 'GOLD' }];
  const ids = { a: ['m3', 'm2'], b: ['m2', 'm1'], c: ['m4', 'm3'] };
  const { order, tierOf } = buildMatchOrder(players, (p) => ids[p.puuid]);
  assert.deepEqual(order, ['m3', 'm2', 'm1', 'm4']);
  assert.equal(tierOf.get('m2'), 'challenger');
  assert.equal(tierOf.get('m1'), 'master');
  assert.equal(tierOf.get('m4'), 'gold');
  const { unique } = uniqueByPuuid([{ puuid: 'a', tier: 'MASTER' }, { puuid: 'a', tier: 'GOLD' }, { puuid: 'b', tier: 'GOLD' }]);
  assert.deepEqual(unique.map((p) => p.tier), ['MASTER', 'GOLD']);
  assert.equal(rankedCount({ wins: 3, losses: 4 }), 7);
  assert.equal(rankedCount({ wins: 3 }), null);
});

test('Spieler-Auswahl: gleiche Abrufe und Reihenfolge wie der alte Sammler', async () => {
  const calls = [];
  const rl = async (url) => {
    calls.push(url.replace(/^https:\/\/euw1\.api\.riotgames\.com\/tft\/league\/v1\//, ''));
    if (/challenger|grandmaster|master$/.test(url)) return { entries: [{ puuid: `${url.split('/').pop()}-1`, leaguePoints: 1, wins: 2, losses: 3 }] };
    const m = /entries\/(\w+)\/(\w+)\?page=(\d)/.exec(url);
    if (m[3] !== '1') return [];
    return [{ puuid: `${m[1]}-${m[2]}`, leaguePoints: 0, rank: m[2], wins: 1, losses: 1 }];
  };
  const { discoverPlayers } = createDiscovery({ rl, region: 'euw1', sampleSizes: { DIAMOND: 2 }, log: () => {} });
  const players = await discoverPlayers();
  assert.deepEqual(players.map((p) => p.puuid), ['challenger-1', 'grandmaster-1', 'master-1', 'DIAMOND-I', 'DIAMOND-II']);
  assert.equal(players[0].count, 5);
  assert.equal(players[0].tier, 'CHALLENGER');
  assert.deepEqual(calls.slice(0, 4), ['challenger', 'grandmaster', 'master', 'entries/DIAMOND/I?page=1']);
  assert.equal(DEFAULT_SAMPLE_SIZES.DIAMOND, 1000);
});

test('Aufraeumen der Stueck-Zeilen: je run_id alle Tabellen, Duelle fremder Sets', () => {
  const runs = distinctSliceRuns([
    { run_id: 'r1', set_number: 18 }, { run_id: 'r1', set_number: 18 }, { run_id: 'r2', set_number: 19 }, { run_id: null },
  ]);
  assert.deepEqual(runs, [{ runId: 'r1', setNumber: 18 }, { runId: 'r2', setNumber: 19 }]);
  const jobs = sliceCleanupPlan({ region: 'euw1', day: '2026-12-02', runs, keepRunId: 'r2', keepSet: 19 });
  const byRun = jobs.filter((j) => j.filters.run_id);
  assert.equal(byRun.length, RUN_ID_TABLES.length);
  assert.ok(byRun.every((j) => j.filters.run_id === 'eq.r1' && j.filters.set_number === 'eq.18' && j.filters.region === 'eq.euw1'));
  assert.deepEqual(jobs.filter((j) => !j.filters.run_id), [
    { table: 'tft_daily_comp_matchups', filters: { region: 'eq.euw1', day: 'eq.2026-12-02', set_number: 'eq.18' } },
  ]);
  assert.deepEqual(sliceCleanupPlan({ region: 'euw1', day: '2026-12-02', runs: [], keepRunId: 'x', keepSet: 19 }), []);
  // jede Tabelle mit run_id ist eine Tagestabelle des Writers
  for (const t of RUN_ID_TABLES) assert.ok(DAILY_TABLES.includes(t), t);
});

test('Spuren: je Weltregion, Reihenfolge der Regionen bleibt, Spuren laufen gleichzeitig', async () => {
  const lanes = laneGroups(['kr', 'euw1', 'na1', 'eun1', 'oc1', 'jp1']);
  assert.deepEqual(lanes, [
    { route: 'europe', regions: ['euw1', 'eun1'] },
    { route: 'americas', regions: ['na1'] },
    { route: 'asia', regions: ['kr', 'jp1'] },
    { route: 'sea', regions: ['oc1'] },
  ]);
  const active = new Set();
  let maxActive = 0;
  const order = [];
  await runLanes(lanes, async (r) => {
    active.add(r);
    maxActive = Math.max(maxActive, active.size);
    await sleep(5);
    order.push(r);
    active.delete(r);
  });
  assert.equal(maxActive, 4);
  assert.ok(order.indexOf('euw1') < order.indexOf('eun1'));
  let n = 0;
  await runLanes(lanes, async () => { n++; await sleep(1); }, { shouldStop: () => n >= 4 });
  assert.equal(n, 4, 'nach dem Stopp keine neue Region');
});

test('Schalter der Stuecke und des Nachtlaufs', () => {
  assert.equal(sliceSwitch({}).mode, 'off');
  assert.equal(sliceSwitch({ TFT_SLICES: 'shadow' }).mode, 'shadow');
  assert.equal(sliceSwitch({ TFT_SLICES: 'ON' }).mode, 'on');
  assert.equal(sliceSwitch({ TFT_SLICES: 'yes' }).mode, 'off');
  assert.equal(sliceSwitch({ TFT_SLICES: 'on', TFT_SLICES_UNTIL: '2026-12-05' }, '2026-12-05').mode, 'on');
  assert.equal(sliceSwitch({ TFT_SLICES: 'on', TFT_SLICES_UNTIL: '2026-12-05' }, '2026-12-06').mode, 'off');
  assert.equal(sliceSwitch({ TFT_SLICES: 'on', TFT_SLICES_UNTIL: 'morgen' }, '2026-12-06').mode, 'off');
  assert.equal(lanesOn({}), false);
  assert.equal(lanesOn({ DAILY_CRAWL_LANES: '1' }), true);
  assert.equal(crawlConcurrency({}), null);
  assert.equal(crawlConcurrency({ TFT_CRAWL_CONCURRENCY: '6' }), 6);
  assert.equal(crawlConcurrency({ TFT_CRAWL_CONCURRENCY: '99' }), null);
  // 04:14 UTC: Sammeltag endet in 46 min → Stueck ja; 04:16 → nein; 05:01 → neuer Tag, ja
  assert.equal(sliceTooLate(new Date('2026-12-02T04:14:00Z')), false);
  assert.equal(sliceTooLate(new Date('2026-12-02T04:16:00Z')), true);
  assert.equal(sliceTooLate(new Date('2026-12-02T05:01:00Z')), false);
  assert.equal(sliceTooLate(new Date('2026-12-02T23:05:00Z')), false);
});
