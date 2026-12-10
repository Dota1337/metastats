import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPeakValues, peakGaps } from './tft-set-close.mjs';

test('Hoechstwerte: fehlend und zu niedrig zaehlen, hoeher als die Box nicht', async () => {
  const rows = [{ puuid: 'a', v: 100 }, { puuid: 'b', v: '200' }, { puuid: 'c', v: 300 }, { puuid: 'd', v: 5 }];
  const db = { query: async (sql, p) => { assert.deepEqual(p, [7, 'kr', 40, null]); return { rows }; } };
  const peaks = new Map([['a', 100], ['b', 199], ['d', 9]]);
  // c fehlt, b ist zu niedrig, d hoeher als die Box (in Ordnung)
  assert.deepEqual(await peakGaps(db, { set: 7, region: 'kr', peaks }), { players: 4, gaps: 2, missing: 1, low: 1 });
});

test('Hoechstwerte: Stichtag geht als Parameter an die Abfrage, Mindestspiele aus der gemeinsamen Konstante', async () => {
  const { PEAK_MIN_SAMPLE } = await import('./mv-peaks-sql.mjs');
  let seen = null;
  const db = { query: async (sql, p) => { seen = { sql, p }; return { rows: [] }; } };
  assert.deepEqual(await peakGaps(db, { set: 19, region: 'euw1', peaks: new Map(), until: '2026-12-08' }), { players: 0, gaps: 0, missing: 0, low: 0 });
  assert.deepEqual(seen.p, [19, 'euw1', PEAK_MIN_SAMPLE, '2026-12-08']);
  assert.ok(seen.sql.includes('snapshot_date <= $4::date'), seen.sql);
});

test('Hoechstwerte seitenweise laden', async () => {
  const all = ['a', 'b', 'c'].map((puuid, i) => ({ puuid, final_value: String(i) }));
  const db = { query: async (sql, [, after, n]) => ({ rows: all.filter(r => r.puuid > after).slice(0, n) }) };
  assert.deepEqual([...(await loadPeakValues(db, 7, 2))], [['a', 0], ['b', 1], ['c', 2]]);
});
