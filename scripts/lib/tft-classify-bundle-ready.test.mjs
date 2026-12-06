/**
 * classifierBundleReady (06.12.2026): dieselbe Bereit-Regel wie der Tagestreiber
 * UND der Klassifizierer hat die Daten wirklich geladen — auch wenn ein frueherer
 * Lesefehler noch im 60-s-Fehlerspeicher steht (vn2: 2 Zeilen um 02:22:35 UTC,
 * eine Minute nach dem Deploy noch ohne Datei eingeordnet). Eigene Datei, weil
 * der Test in ein leeres Arbeitsverzeichnis wechselt.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = mkdtempSync(join(tmpdir(), 'classify-ready-'));
mkdirSync(join(root, 'public'));
// current-set.mjs liest das laufende Set beim Laden aus dem Arbeitsverzeichnis.
writeFileSync(join(root, 'public', 'tft-set.json'), JSON.stringify({ setNumber: 98, currentSet: { number: 98 } }));
process.chdir(root);
const { classifierBundleReady, classifyComp } = await import('./tft-classify-comp.mjs');

const SET = 98;
const champions = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`DA_98_U${i}`, { cost: (i % 5) + 1 }]));
const traits = { DA_98_Solo: { tiers: [{ minUnits: 1 }] }, DA_98_Group: { tiers: [{ minUnits: 2 }, { minUnits: 4 }] } };

test('fehlt → nicht bereit; Klassifizierer laeuft im Fail-Safe (Fehlerspeicher gesetzt)', () => {
  let t = 0;
  const r = classifierBundleReady(SET, { now: () => t });
  assert.equal(r.ok, false);
  assert.match(r.why, /tft-assets-98\.json fehlt/);
  // Klassifizieren ohne Datei setzt den 60-s-Fehlerspeicher (wie am 02.12. um 00:18).
  classifyComp({ traits: [], units: [{ character_id: 'DA_98_U0', tier: 1, itemNames: [] }], level: 5 }, { currentSet: SET });
});

test('Datei kommt: nach der 30-s-Sperre bereit, obwohl der 60-s-Fehlerspeicher noch laeuft', () => {
  writeFileSync(join(root, 'public', `tft-assets-${SET}.json`), JSON.stringify({ set: SET, champions, traits }));
  // Innerhalb von 30 s nach der letzten Pruefung: gemerktes Ergebnis.
  assert.equal(classifierBundleReady(SET, { now: () => 1 }).ok, false);
  const r = classifierBundleReady(SET, { now: () => 31_000 + 1 });
  assert.equal(r.ok, true, r.why);
  // Einmal geladen: sofort bereit, ohne erneutes Lesen.
  assert.deepEqual(classifierBundleReady(SET), { ok: true });
});

test('Datei mit falschem Set ist nicht bereit', () => {
  writeFileSync(join(root, 'public', 'tft-assets-97.json'), JSON.stringify({ set: 96, champions, traits }));
  assert.match(classifierBundleReady(97, { now: () => 0 }).why, /traegt Set 96/);
});

test.after(() => { process.chdir(tmpdir()); rmSync(root, { recursive: true, force: true }); });
