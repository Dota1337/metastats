import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runWithRetries } from './mv-peaks-retry.mjs';

const setup = (failures, over = {}) => {
  const log = [];
  let calls = 0;
  const run = runWithRetries(async () => {
    calls++;
    if (calls <= failures) throw new Error(`weg ${calls}`);
    return 'ok';
  }, {
    waitsMs: [10, 20], cleanup: async () => { log.push('zu'); }, wait: async (ms) => { log.push(ms); }, ...over,
  });
  return { run, log, calls: () => calls };
};

test('Erfolg sofort: kein zweiter Versuch', async () => {
  const s = setup(0);
  assert.equal(await s.run, 'ok');
  assert.deepEqual([s.calls(), s.log], [1, []]);
});

test('Stoerung: Verbindungen zu, warten, neu', async () => {
  const s = setup(2);
  assert.equal(await s.run, 'ok');
  assert.deepEqual([s.calls(), s.log], [3, ['zu', 10, 'zu', 20]]);
});

test('dauerhaft kaputt: letzter Fehler kommt an', async () => {
  const s = setup(9);
  await assert.rejects(s.run, /weg 3/);
  assert.equal(s.calls(), 3);
});

test('ohne Wartezeiten oder nach Ablauf der Gesamtzeit kein neuer Versuch', async () => {
  const a = setup(9, { waitsMs: [] });
  await assert.rejects(a.run, /weg 1/);
  let t = 0;
  const b = setup(9, { now: () => (t += 100), maxElapsedMs: 50 });
  await assert.rejects(b.run, /weg 1/);
});
