// Units-Liste: Werte und Reihenfolge erst ab 30 Spielen (Welle 1, User 11.12.2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unitsForList, unitsTieredFirst, unitShowsStats, UNIT_STATS_MIN_GAMES } from './tft-unit-list.ts';

const u = (id, games, avg) => ({ characterId: id, games, avgPlacement: avg, top4Rate: 0.5, top1Rate: 0.1, pickRate: 0.01 });

test('Grenze: ab 30 Spielen Werte, darunter nicht', () => {
  assert.equal(UNIT_STATS_MIN_GAMES, 30);
  assert.equal(unitShowsStats({ games: 30 }), true);
  assert.equal(unitShowsStats({ games: 29 }), false);
  assert.equal(unitShowsStats({ games: 0 }), false);
});

test('Reihenfolge: Buchstaben zuerst, dann ab 30 in API-Reihenfolge, unter 30 nach Spielen', () => {
  const rows = [
    u('Exot', 3, 1.0),          // 1,00 aus 3 Spielen stuende sonst weit oben
    u('Carry', 50000, 3.4),
    u('Nische', 120, 3.9),
    u('Selten', 25, 2.0),
    u('Tank', 8000, 4.2),
    u('Neu', 29, 1.5),
  ];
  const ids = unitsForList(rows).map(r => r.characterId);
  assert.deepEqual(ids, ['Carry', 'Tank', 'Nische', 'Neu', 'Selten', 'Exot']);
  assert.equal(ids.length, rows.length, 'keine Unit faellt weg');
});

test('Companion-Reihenfolge (unitsTieredFirst) bleibt unveraendert', () => {
  const rows = [u('Exot', 3, 1.0), u('Carry', 50000, 3.4), u('Nische', 120, 3.9)];
  assert.deepEqual(unitsTieredFirst(rows).map(r => r.characterId), ['Carry', 'Exot', 'Nische']);
});
