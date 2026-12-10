import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { patchVerdict, runVerdict, MIN_PATCH_ENTRIES } from './patch-notes-rules.mjs';

test('patchVerdict: Set-Start — erster Patch ganz leer ist kein Fehler', () => {
  assert.equal(patchVerdict({ patch: '19.1', setNumber: 19, totalEntries: 0 }), 'launch-empty');
});

test('patchVerdict: nur der erste Patch darf leer sein (19.2 und 19.10 nicht)', () => {
  assert.equal(patchVerdict({ patch: '19.2', setNumber: 19, totalEntries: 0 }), 'too-few');
  assert.equal(patchVerdict({ patch: '19.10', setNumber: 19, totalEntries: 0 }), 'too-few');
  assert.equal(patchVerdict({ patch: '18.1', setNumber: 19, totalEntries: 0 }), 'too-few');
});

test('patchVerdict: erster Patch mit ein paar Eintraegen folgt der normalen Regel', () => {
  assert.equal(patchVerdict({ patch: '19.1', setNumber: 19, totalEntries: 3 }), 'too-few');
  assert.equal(patchVerdict({ patch: '19.1', setNumber: 19, totalEntries: 40 }), 'ok');
});

test('patchVerdict: Grenze genau bei MIN_PATCH_ENTRIES', () => {
  assert.equal(MIN_PATCH_ENTRIES, 5);
  assert.equal(patchVerdict({ patch: '19.3', setNumber: 19, totalEntries: 4 }), 'too-few');
  assert.equal(patchVerdict({ patch: '19.3', setNumber: 19, totalEntries: 5 }), 'ok');
});

test('runVerdict: taeglicher Lauf am Set-Start (nur 19.1, leer) → nichts zu tun', () => {
  assert.equal(runVerdict({ succeeded: 0, launchOnly: 1, total: 1 }), 'launch-only');
});

test('runVerdict: Wochenlauf 19.1 leer + 19.2 noch leer → Fehler, nicht still gruen', () => {
  assert.equal(runVerdict({ succeeded: 0, launchOnly: 1, total: 2 }), 'fail');
});

test('runVerdict: eine Seite gelesen reicht, Abruffehler allein → Fehler', () => {
  assert.equal(runVerdict({ succeeded: 1, launchOnly: 1, total: 2 }), 'ok');
  assert.equal(runVerdict({ succeeded: 0, launchOnly: 0, total: 1 }), 'fail');
});

test('refresh-patch-notes.mjs nutzt die Regeln und startet nur als Skript (nur Text — ein Import wuerde abrufen)', () => {
  const src = readFileSync(new URL('../refresh-patch-notes.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('patchVerdict({ patch, setNumber, totalEntries })'));
  assert.ok(src.includes('runVerdict({ succeeded, launchOnly, total: patches.length })'));
  assert.ok(src.includes('resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))'));
  assert.ok(!/^main\(\)/m.test(src), 'main() darf nicht ungeschuetzt auf oberster Ebene stehen');
});
