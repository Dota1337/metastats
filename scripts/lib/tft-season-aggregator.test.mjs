import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upsertSeasonStats } from './tft-season-aggregator.mjs';

// Ohne Partien (Ablage geraeumt) darf eine vorhandene Saisonzeile nie auf 0 fallen.
test('upsertSeasonStats: ohne Partien bleibt eine vorhandene Zeile unberuehrt', async () => {
  const calls = [];
  const db = { query: async (sql, params) => { calls.push({ sql, params }); return { rowCount: 0, rows: [] }; } };
  const r = await upsertSeasonStats(db, 'p', 'kr', 18, { matches: [] });
  assert.deepEqual(r, { sampleSize: 0 });
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /on conflict \(puuid, region, set_number\) do nothing/);
  assert.doesNotMatch(calls[0].sql, /do update/);
  assert.deepEqual(calls[0].params, ['p', 'kr', 18]);
});
