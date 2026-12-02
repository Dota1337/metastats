import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLocalPg, observeSeeds, seedRows } from './tft-set-rank-seeds.mjs';

test('Saat-Spieler: ohne Master+, ohne Spielzahl raus, nach puuid sortiert', () => {
  const at = new Date('2026-12-02T12:00:00Z');
  const rows = seedRows('kr', [
    { puuid: 'b', tier: 'GOLD', division: 'II', lp: 40, count: 12 },
    { puuid: 'a', tier: 'DIAMOND', division: 'I', lp: 99, count: 80 },
    { puuid: 'c', tier: 'CHALLENGER', division: 'I', lp: 900, count: 200 },
    { puuid: 'd', tier: 'SILVER', division: 'I', lp: 1, count: null },
  ], at);
  assert.deepEqual(rows.map(r => r.puuid), ['a', 'b']);
  assert.deepEqual(rows[1], { puuid: 'b', region: 'kr', tier: 'GOLD', rank: 'II', lp: 40, games: 12, at: at.toISOString() });
});

test('nur die lokale Datenbank', () => {
  assert.equal(isLocalPg('postgresql://u:p@127.0.0.1:5432/metastats'), true);
  assert.equal(isLocalPg('postgres://u:p%40x@localhost/metastats'), true);
  assert.equal(isLocalPg('postgresql://u:p@db.example.com:5432/postgres'), false);
  assert.equal(isLocalPg('postgresql://u:127.0.0.1@db.example.com/postgres'), false);
  assert.equal(isLocalPg(''), false);
});

test('abgeschaltet oder fremde Datenbank: nichts', async () => {
  const seeds = [{ puuid: 'a', tier: 'GOLD', division: 'I', lp: 1, count: 5 }];
  const quiet = { log: () => {} };
  assert.equal(await observeSeeds('kr', seeds, new Date(), { env: { SET_RANK_WRITE: '0', DATABASE_URL: 'postgres://u:p@127.0.0.1:1/x' }, ...quiet }), null);
  assert.equal(await observeSeeds('kr', seeds, new Date(), { env: { DATABASE_URL: 'postgres://u:p@db.example.com/x' }, ...quiet }), null);
});

test('Datenbank nicht erreichbar: kein Wurf', async () => {
  const lines = [];
  const r = await observeSeeds('kr', [{ puuid: 'a', tier: 'GOLD', division: 'I', lp: 1, count: 5 }], new Date(),
    { env: { DATABASE_URL: 'postgres://u:p@127.0.0.1:1/x' }, log: l => lines.push(l) });
  assert.equal(r, null);
  assert.match(lines[0], /uebersprungen/);
});
