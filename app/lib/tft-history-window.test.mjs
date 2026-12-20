import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HISTORY_OVERLAP_SEC, historyStartSec } from './tft-history-window.mjs';

const START = 1_764_543_600;
const iso = (sec) => new Date(sec * 1000).toISOString();

test('ohne Stand gilt der Set-Start', () => {
  assert.equal(historyStartSec(START, null), START);
  assert.equal(historyStartSec(START, undefined), START);
  assert.equal(historyStartSec(START, 'kein Datum'), START);
});

test('mit Stand eine Woche davor, nie vor dem Set-Start', () => {
  assert.equal(HISTORY_OVERLAP_SEC, 7 * 86_400);
  assert.equal(historyStartSec(START, iso(START + 10 * 86_400)), START + 10 * 86_400 - HISTORY_OVERLAP_SEC);
  assert.equal(historyStartSec(START, iso(START + 3600)), START);
  assert.equal(historyStartSec(START, iso(START - 30 * 86_400)), START, 'Stand aus dem alten Set');
});

test('Set-Start unbekannt', () => {
  assert.equal(historyStartSec(null, null), null);
  assert.equal(historyStartSec(null, iso(START)), START - HISTORY_OVERLAP_SEC);
});
