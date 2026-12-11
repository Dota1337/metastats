// 15-Uhr-Pruefdienst des Publishers (Welle 1, 11.12.2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newestDataThrough, lockBusy, retryDecision } from './publisher-retry.mjs';

test('Datenstand: juengster lesbarer, Unsinn zaehlt nicht', () => {
  assert.equal(newestDataThrough({ dataThrough: '2026-12-08' }, { dataThrough: '2026-12-09' }), '2026-12-09');
  assert.equal(newestDataThrough(null, { dataThrough: '2026-12-08' }), '2026-12-08', 'Speicher weg, Kopie da');
  assert.equal(newestDataThrough({ dataThrough: '2026-12-09' }, null), '2026-12-09');
  assert.equal(newestDataThrough(null, undefined), null);
  assert.equal(newestDataThrough({ dataThrough: 'gestern' }, { dataThrough: null }), null);
});

test('Sperre: fehlt = frei, lebender Prozess = belegt, toter = frei, unlesbar = belegt', () => {
  const alive = (pid) => pid === 4242;
  assert.equal(lockBusy(null, alive), false);
  assert.equal(lockBusy('4242\n', alive), true);
  assert.equal(lockBusy('1717', alive), false, 'Rest nach Absturz');
  assert.equal(lockBusy('', alive), true);
  assert.equal(lockBusy('abc', alive), true);
});

const OK = { targetDay: '2026-12-10', dataThrough: '2026-12-08', dayDone: true, busy: [] };

test('Start nur bei Ausfall: altes Datenende, Sammeltag fertig, nichts laeuft', () => {
  assert.equal(retryDecision(OK).start, true);
});

test('kein Start: laeuft etwas, Daten aktuell, Tag unfertig, Manifest unlesbar, Zieltag fehlt', () => {
  assert.equal(retryDecision({ ...OK, busy: ['metastats-snapshot-publisher.service'] }).start, false);
  assert.equal(retryDecision({ ...OK, busy: ['/run/lock/metastats-daily-crawl.lock'] }).start, false);
  assert.equal(retryDecision({ ...OK, dataThrough: '2026-12-10' }).start, false, 'Morgenlauf hat geklappt');
  assert.equal(retryDecision({ ...OK, dataThrough: '2026-12-11' }).start, false);
  assert.equal(retryDecision({ ...OK, dayDone: false }).start, false, 'Sammler noch nicht durch');
  assert.equal(retryDecision({ ...OK, dataThrough: null }).start, false);
  assert.equal(retryDecision({ ...OK, targetDay: null }).start, false);
});
