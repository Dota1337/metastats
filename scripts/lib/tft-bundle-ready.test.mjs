import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bundleReady, waitForBundle, MIN_BUNDLE_CHAMPIONS } from './tft-bundle-ready.mjs';

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'bundle-ready-'));
  mkdirSync(join(root, 'public'));
  return root;
}
const champs = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`DA_19_U${i}`, { cost: 1 }]));
const put = (root, set, body) => writeFileSync(join(root, 'public', `tft-assets-${set}.json`), typeof body === 'string' ? body : JSON.stringify(body));

test('bundleReady: fehlend, unlesbar, falsches Set, zu wenige Units, ok', () => {
  const root = repo();
  try {
    assert.match(bundleReady(root, 19).why, /tft-assets-19\.json fehlt/);
    put(root, 19, '{kaputt');
    assert.match(bundleReady(root, 19).why, /unlesbar/);
    put(root, 19, { set: 18, champions: champs(90) });
    assert.match(bundleReady(root, 19).why, /traegt Set 18/);
    put(root, 19, { set: 19, champions: champs(MIN_BUNDLE_CHAMPIONS - 1) });
    assert.match(bundleReady(root, 19).why, /nur 39 Units/);
    put(root, 19, { set: 19, champions: champs(MIN_BUNDLE_CHAMPIONS) });
    assert.deepEqual(bundleReady(root, 19), { ok: true, champions: MIN_BUNDLE_CHAMPIONS });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('waitForBundle: wartet, bis die Datei kommt', async () => {
  const root = repo();
  try {
    let t = 0;
    const seen = [];
    const res = await waitForBundle(root, 19, {
      timeoutMs: 10 * 60_000, pollMs: 60_000, now: () => t,
      log: (why) => seen.push(why),
      sleep: async (ms) => { t += ms; if (t >= 3 * 60_000) put(root, 19, { set: 19, champions: champs(60) }); },
    });
    assert.equal(res.ok, true);
    assert.equal(seen.length, 3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('waitForBundle: gibt nach der Frist mit dem letzten Grund auf', async () => {
  const root = repo();
  try {
    let t = 0;
    let sleeps = 0;
    const res = await waitForBundle(root, 19, {
      timeoutMs: 5 * 60_000, pollMs: 60_000, now: () => t,
      sleep: async (ms) => { t += ms; sleeps++; },
    });
    assert.equal(res.ok, false);
    assert.match(res.why, /fehlt/);
    assert.equal(sleeps, 5);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('waitForBundle: liegt die Datei schon da, kein Warten', async () => {
  const root = repo();
  try {
    put(root, 18, { set: 18, champions: champs(91) });
    let sleeps = 0;
    const res = await waitForBundle(root, 18, { sleep: async () => { sleeps++; } });
    assert.equal(res.ok, true);
    assert.equal(sleeps, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
