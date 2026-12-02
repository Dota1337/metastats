import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPeakValues, peakGaps } from './tft-set-close.mjs';

test('Hoechstwerte: fehlend und zu niedrig zaehlen, hoeher als die Box nicht', async () => {
  const rows = [{ puuid: 'a', v: 100 }, { puuid: 'b', v: '200' }, { puuid: 'c', v: 300 }, { puuid: 'd', v: 5 }];
  const db = { query: async (sql, p) => { assert.deepEqual(p, [7, 'kr', 40]); return { rows }; } };
  const peaks = new Map([['a', 100], ['b', 199], ['d', 9]]);
  assert.deepEqual(await peakGaps(db, { set: 7, region: 'kr', peaks }), { players: 4, gaps: 2 });
});

test('Hoechstwerte seitenweise laden', async () => {
  const all = ['a', 'b', 'c'].map((puuid, i) => ({ puuid, final_value: String(i) }));
  const db = { query: async (sql, [, after, n]) => ({ rows: all.filter(r => r.puuid > after).slice(0, n) }) };
  assert.deepEqual([...(await loadPeakValues(db, 7, 2))], [['a', 0], ['b', 1], ['c', 2]]);
});
