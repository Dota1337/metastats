import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DIGEST_TABLES, LOCK_FUNCTIONS, LOCK_TABLES, evaluateDigest, evaluateLock, SNAP, SNAP_DAY_SQL, evaluateLowRun, evaluateStates, rowOfDay, sliceDay } from './tft-set-contract.mjs';

const fns = Object.fromEntries(LOCK_FUNCTIONS.map(f => [f, `md5-${f}`]));
const db = (name, o = {}) => ({ triggers: LOCK_TABLES[name].map(t => ({ t, on: true })), fns, rejects: 0, unlocks: 0, ...o });

test('Sperre: gruen, fehlender oder abgeschalteter Ausloeser, Abweisung, ungleiche Funktion', () => {
  assert.equal(evaluateLock({ box: db('box'), supa: db('supa') }).ok, true);
  const off = db('supa');
  off.triggers = off.triggers.map(t => (t.t === 'tft_player_rank_history' ? { ...t, on: false } : t));
  assert.match(evaluateLock({ box: db('box'), supa: off }).detail, /supa: Sperre fehlt auf tft_player_rank_history/);
  assert.match(evaluateLock({ box: db('box', { rejects: 7 }), supa: db('supa') }).detail, /box: 7 Schreibversuche/);
  assert.equal(evaluateLock({ box: db('box', { rejects: 7 }), supa: db('supa'), rejectsSeen: { box: 7 } }).ok, true);
  assert.match(evaluateLock({ box: db('box'), supa: db('supa', { fns: { ...fns, tft_set_lock: 'anders' } }) }).detail, /tft_set_lock/);
  assert.equal(evaluateLock({ box: db('box', { fns: {} }), supa: db('supa') }).ok, false);
});

test('Zustand: haengender Verdacht, stehender Sammler, faelliger Abschluss', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const open = { set_number: 19, region: 'kr', state: 'open', last_run_at: '2026-12-10T11:50:00Z' };
  const ended = { set_number: 18, region: 'kr', state: 'ended', hold: true, ended_at: '2026-12-01T21:25:00Z' };
  assert.equal(evaluateStates([open, ended], now, ['kr']).ok, true, 'angehalten: 21 Tage Zeit');
  assert.match(evaluateStates([open, { ...ended, hold: false }], now, ['kr']).detail, /9 Tagen beendet/);
  assert.match(evaluateStates([{ ...open, last_run_at: '2026-12-10T09:00:00Z' }], now, ['kr']).detail, /seit 3 h keine/);
  assert.match(evaluateStates([{ ...open, last_run_at: null }], now, ['kr']).detail, /seit nie/);
  assert.match(evaluateStates([{ ...open, state: 'reset_pending', first_empty_at: '2026-12-08T12:00:00Z' }], now, ['kr']).detail, /48 h im Verdacht/);
  assert.match(evaluateStates([], now, ['kr']).detail, /0 laufende Sets/);
  assert.match(evaluateStates([open, { ...open, set_number: 20 }], now, ['kr']).detail, /2 laufende Sets/);
});

test('Pruefsumme: eine Region je Tag, Aenderung faellt auf', () => {
  const digest = Object.fromEntries(Object.entries(DIGEST_TABLES).map(([k, l]) => [k, Object.fromEntries(l.map(t => [t, { n: 10, h: '5' }]))]));
  const rows = ['kr', 'euw1'].map(region => ({ set_number: 18, region, state: 'closed', digest }));
  assert.equal(rowOfDay([], 0), null);
  assert.equal(rowOfDay([{ ...rows[0], state: 'ended' }], 0), null);
  assert.deepEqual([rowOfDay(rows, 0).region, rowOfDay(rows, 86_400_000).region], ['euw1', 'kr']);
  assert.equal(evaluateDigest(rows[0], structuredClone(digest)).ok, true);
  const got = structuredClone(digest);
  got.supa.tft_player_marketvalue_peaks = { n: 10, h: '6' };
  assert.match(evaluateDigest(rows[0], got).detail, /peaks: 10 → 10 Zeilen \(Inhalt anders\)/);
  delete got.box.tft_player_set_rank;
  assert.match(evaluateDigest(rows[0], got).detail, /keine Pruefsumme/);
  // Marktwert-Zeilen in Supabase: nur Anzahl, dazu ein Tag gegen die Box.
  const light = structuredClone(digest);
  light.supa[SNAP] = { n: digest.supa[SNAP].n };
  light.slice = { day: '2026-11-01', box: { n: 5, h: '1' }, supa: { n: 5, h: '1' } };
  assert.match(evaluateDigest(rows[0], light).detail, /unveraendert.*Stichtag 2026-11-01/);
  assert.match(evaluateDigest(rows[0], { ...light, slice: { ...light.slice, supa: { n: 5, h: '2' } } }).detail, /am 2026-11-01.*Inhalt anders/);
  light.supa[SNAP] = { n: Number(digest.supa[SNAP].n) - 1 };
  assert.equal(evaluateDigest(rows[0], light).ok, false);
});

test('Stichtag: jeder Besuch der Region ein anderer Tag, reihum', () => {
  const days = ['a', 'b', 'c'];
  const at = (d) => d * 86_400_000;
  assert.deepEqual([0, 14, 28, 42].map(d => sliceDay(days, 14, at(d))), ['a', 'b', 'c', 'a']);
  assert.equal(sliceDay(days, 14, at(13)), 'a');
  assert.equal(sliceDay([], 14, at(5)), null);
  // Dieselben Spalten wie die Pruefsumme der Datenbank.
  const cols = new RegExp(`when '${SNAP}' then '([^']+)'`).exec(readFileSync('supabase/migrations/0128_tft_set_lock.sql', 'utf8'))[1];
  assert.ok(SNAP_DAY_SQL.includes(`jsonb_build_array(${cols})`));
});

test('Migration 0128 legt genau die Sperren an, die der Vertrag verlangt', () => {
  const sql = readFileSync('supabase/migrations/0128_tft_set_lock.sql', 'utf8');
  for (const t of new Set([...LOCK_TABLES.box, ...LOCK_TABLES.supa])) assert.ok(sql.includes(`'${t}'`) || sql.includes(`public.${t}`), t);
  for (const t of new Set([...DIGEST_TABLES.box, ...DIGEST_TABLES.supa])) assert.ok(sql.includes(`when '${t}' then`), t);
  const rollback = readFileSync('supabase/rollback/0128_tft_set_lock_rollback.sql', 'utf8');
  for (const t of LOCK_TABLES.box) assert.ok(rollback.includes(t), t);
});

test('Eisen–Platin: Termin fehlt zu lange, Erfassung fehlt am Starttag, la1-Nachzuegler zaehlt nicht', () => {
  const ps = [{ set: 19, patch: '19.1', from_day: '2026-12-01' }];
  const kr = { set_number: 19, region: 'kr', state: 'open', low_run: null };
  const at = (d) => Date.parse(`${d}T13:00:00Z`);
  assert.equal(evaluateLowRun([kr], ps, at('2027-01-10')).ok, true);
  assert.match(evaluateLowRun([kr], ps, at('2027-02-25')).detail, /kein Termin fuer Set 20/);
  const ps2 = [...ps, { set: 20, patch: '20.1', from_day: '2027-03-24' }];
  assert.equal(evaluateLowRun([kr], ps2, at('2027-03-23')).ok, true);
  assert.match(evaluateLowRun([kr], ps2, at('2027-03-24')).detail, /kr: Eisen–Platin nicht/);
  const done = { phase: 'B', start: '2027-03-24', complete: true };
  assert.equal(evaluateLowRun([{ ...kr, low_run: done }], ps2, at('2027-03-24')).ok, true);
  assert.equal(evaluateLowRun([{ ...kr, low_run: { ...done, complete: false } }], ps2, at('2027-03-25')).ok, false);
  assert.equal(evaluateLowRun([{ ...kr, set_number: 18, region: 'la1' }], ps, at('2026-12-02')).ok, true);
});

test('Rekorde: geprueft wird, wo noch geschrieben werden darf (wie die Sperre 0128)', async () => {
  const { peakCheckTargets } = await import('./tft-set-contract.mjs');
  const rows = [
    { set_number: 19, region: 'kr', state: 'open' },
    { set_number: '19', region: 'euw1', state: 'reset_pending' },
    { set_number: 18, region: 'kr', state: 'ended' },
    { set_number: 18, region: 'na1', state: 'closing' },
    { set_number: 18, region: 'euw1', state: 'closed' },
  ];
  assert.deepEqual(peakCheckTargets(rows), [{ set: 18, region: 'kr' }, { set: 19, region: 'euw1' }, { set: 19, region: 'kr' }]);
  const lock = readFileSync(new URL('../../supabase/migrations/0128_tft_set_lock.sql', import.meta.url), 'utf8');
  assert.ok(lock.includes("s.state in ('open', 'reset_pending', 'ended')"), 'Sperre 0128 hat andere Schreib-Zustaende');
});

test('Rekorde: gruen ohne Luecke und ohne Kandidaten, rot ab einer Luecke, nur Zahlen im Text', async () => {
  const { evaluatePeakGaps } = await import('./tft-set-contract.mjs');
  const ok = evaluatePeakGaps([{ set: 19, region: 'kr', players: 143, missing: 0, low: 0 }, { set: 19, region: 'me1', players: 0, missing: 0, low: 0 }], '2026-12-08');
  assert.equal(ok.ok, true);
  assert.match(ok.detail, /^143 Spieler in 2 Regionen/);
  assert.equal(evaluatePeakGaps([], '2026-12-08').ok, true);
  assert.match(evaluatePeakGaps([{ set: 19, region: 'kr', players: 0, missing: 0, low: 0 }], '2026-12-08').detail, /keine Spieler/);
  const one = evaluatePeakGaps([{ set: 19, region: 'euw1', players: 84, missing: 1, low: 0 }], '2026-12-08');
  assert.equal(one.ok, false);
  assert.equal(one.detail, 'euw1/19: 1 fehlen, 0 zu niedrig (von 84) — Marktwert-Tage bis 2026-12-08');
  const low = evaluatePeakGaps([{ set: 19, region: 'kr', players: 5, missing: 0, low: 2 }], '2026-12-08');
  assert.equal(low.ok, false);
  const many = evaluatePeakGaps(Array.from({ length: 8 }, (_, i) => ({ set: 19, region: `r${i}`, players: 9, missing: 1, low: 0 })), 'x');
  assert.match(many.detail, /… \+2 Regionen/);
});
