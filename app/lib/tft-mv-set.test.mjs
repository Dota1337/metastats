// Regel fuer das Set der aktuellen Marktwerte je Region (app/lib/tft-mv-set.ts).
// Zustaende wie am 02.12.2026 gemessen: kr frueh zurueckgesetzt, la1 zuletzt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mvSetFromStates } from './tft-mv-set.ts';

const ROWS = [
  { set_number: 18, region: 'kr', state: 'ended' },
  { set_number: 19, region: 'kr', state: 'open' },
  { set_number: 18, region: 'la1', state: 'reset_pending' },
  { set_number: 18, region: 'euw1', state: 'open' },
];

test('zurueckgesetzte Region liest das neue Set', () => {
  assert.equal(mvSetFromStates(ROWS, 'kr', 19), 19);
});

test('Region noch im alten Set zeigt die alten Werte weiter', () => {
  assert.equal(mvSetFromStates(ROWS, 'euw1', 19), 18);
});

test('Verdacht auf Reset: noch das alte Set', () => {
  assert.equal(mvSetFromStates(ROWS, 'la1', 19), 18);
});

test('ohne Zustand der Region: feste Set-Nummer', () => {
  assert.equal(mvSetFromStates(ROWS, 'na1', 19), 19);
  assert.equal(mvSetFromStates([], 'kr', 19), 19);
});

test('zwei laufende Zeilen sind kein eindeutiger Zustand → feste Set-Nummer', () => {
  const broken = [{ set_number: 18, region: 'kr', state: 'open' }, { set_number: 19, region: 'kr', state: 'open' }];
  assert.equal(mvSetFromStates(broken, 'kr', 19), 19);
});

test('Gross-/Kleinschreibung der Region egal', () => {
  assert.equal(mvSetFromStates(ROWS, 'KR', 19), 19);
});

test('Notschalter: immer die feste Set-Nummer', () => {
  assert.equal(mvSetFromStates(ROWS, 'euw1', 19, false), 19);
});
