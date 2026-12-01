/**
 * Teiltag im Publisher (Plan Teil 3, TFT_PARTIAL_DAY=1): Quelle des Teiltags,
 * Teil-Lauf-Entscheid, Manifest-Felder, Fenster-Vergleich der
 * Wiederverwendung und die Uebergabe der Vorab-Rechnung.
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  pinPartialDay, decidePartialRun, isPartialRunPerm, manifestPartialFields,
  reusableEntry, reuseWindowFor, PARTIAL_RUN_MAX_BASE_AGE_MS,
} from './publish-snapshot-bundle.mjs';
import { readDataEndHandoff, readPartialDayHandoff, writeDataEndHandoff } from './lib/data-end-handoff.mjs';

const E = '2026-12-01';
const D = '2026-12-02';
const AT = '2026-12-02T11:35:00.000Z';
const ON = { TFT_PARTIAL_DAY: '1' };

test('pinPartialDay: aus ohne Schalter, ohne Endtag oder mit FULL_DAY_WINDOW=0', () => {
  const handoff = { dataEnd: E, partialThrough: D, partialAt: AT };
  assert.deepEqual(pinPartialDay({ env: {}, dataEnd: E, endSource: 'precompute', mergeMode: false, handoff }), { partial: null, source: 'off' });
  assert.equal(pinPartialDay({ env: ON, dataEnd: null, mergeMode: false, handoff }).partial, null);
  assert.equal(pinPartialDay({ env: { ...ON, FULL_DAY_WINDOW: '0' }, dataEnd: E, mergeMode: false, handoff }).partial, null);
});

test('pinPartialDay: Vorab-Rechnung, DB, Teil-Lauf von Hand', () => {
  const handoff = { dataEnd: E, partialThrough: D, partialAt: AT };
  assert.deepEqual(pinPartialDay({ env: ON, dataEnd: E, endSource: 'precompute', mergeMode: false, handoff }),
    { partial: { partialThrough: D, partialAt: AT }, source: 'precompute' });
  // Vorab-Rechnung lief ohne Teiltag → keiner (gleiche Fenster wie ihre Listen)
  assert.deepEqual(pinPartialDay({ env: ON, dataEnd: E, endSource: 'precompute', mergeMode: false, handoff: null, dbPartial: { partialThrough: D, partialAt: AT } }),
    { partial: null, source: 'precompute' });
  // anderer Endtag in der Uebergabe → kein Teiltag
  assert.equal(pinPartialDay({ env: ON, dataEnd: '2026-11-30', endSource: 'precompute', mergeMode: false, handoff }).partial, null);
  // E von --end/API: DB
  assert.deepEqual(pinPartialDay({ env: ON, dataEnd: E, endSource: '--end', mergeMode: false, handoff, dbPartial: { partialThrough: D, partialAt: AT } }),
    { partial: { partialThrough: D, partialAt: AT }, source: 'db' });
  assert.equal(pinPartialDay({ env: ON, dataEnd: E, endSource: 'api', mergeMode: false, dbPartial: { partialThrough: '2026-12-03', partialAt: AT } }).partial, null);
  // MERGE: Teiltag der Basis, nur wenn deren E passt
  const base = { dataThrough: E, partialThrough: D, partialAt: AT };
  assert.deepEqual(pinPartialDay({ env: ON, dataEnd: E, mergeMode: true, mergeBase: base }), { partial: { partialThrough: D, partialAt: AT }, source: 'manifest' });
  assert.equal(pinPartialDay({ env: ON, dataEnd: E, mergeMode: true, mergeBase: { dataThrough: E } }).partial, null);
});

test('decidePartialRun: Teil-Lauf nur bei gleichen Tagen und Patches, frischer Basis, ohne Hand-Schalter', () => {
  const now = Date.parse('2026-12-02T12:00:00Z');
  const patches = { current: '19.3', previous: '19.2' };
  const base = {
    builtAt: '2026-12-02T10:00:00.000Z', patches, dataThrough: E, fullThrough: E, partialThrough: D, partialAt: '2026-12-02T08:40:00.000Z',
    entries: { a: { url: 'x' } },
  };
  const ok = { env: ON, flagged: false, base, dataEnd: E, partial: { partialThrough: D, partialAt: AT }, patches, now };
  assert.equal(decidePartialRun(ok), true);
  assert.equal(decidePartialRun({ ...ok, env: {} }), false);
  assert.equal(decidePartialRun({ ...ok, env: { ...ON, PUBLISH_PARTIAL_AUTO: '0' } }), false);
  assert.equal(decidePartialRun({ ...ok, flagged: true }), false);
  assert.equal(decidePartialRun({ ...ok, partial: null }), false);
  // Fensterwechsel: neuer Endtag (Nachtlauf) oder erstes Stueck des Tages
  assert.equal(decidePartialRun({ ...ok, dataEnd: D, partial: { partialThrough: '2026-12-03', partialAt: AT } }), false);
  assert.equal(decidePartialRun({ ...ok, base: { ...base, partialThrough: undefined } }), false);
  // Patchwechsel
  assert.equal(decidePartialRun({ ...ok, patches: { current: '19.4', previous: '19.3' } }), false);
  // alte oder leere Basis
  assert.equal(decidePartialRun({ ...ok, now: Date.parse(base.builtAt) + PARTIAL_RUN_MAX_BASE_AGE_MS + 1 }), false);
  assert.equal(decidePartialRun({ ...ok, base: { ...base, entries: {} } }), false);
  assert.equal(decidePartialRun({ ...ok, base: null }), false);
});

test('isPartialRunPerm + manifestPartialFields', () => {
  assert.equal(isPartialRunPerm({ patch: 'current', region: 'all' }), true);
  assert.equal(isPartialRunPerm({ patch: 'current', region: 'euw1' }), false);
  assert.equal(isPartialRunPerm({ patch: 'previous', region: 'all' }), false);
  assert.deepEqual(manifestPartialFields({ mergeMode: false, dataEnd: E, partial: null }), {});
  assert.deepEqual(manifestPartialFields({ mergeMode: false, dataEnd: E, partial: { partialThrough: D, partialAt: AT } }),
    { fullThrough: E, partialThrough: D, partialAt: AT });
  assert.deepEqual(manifestPartialFields({ mergeMode: true, base: { dataThrough: E } }), {});
  assert.deepEqual(manifestPartialFields({ mergeMode: true, base: { dataThrough: E, partialThrough: D, partialAt: AT } }),
    { fullThrough: E, partialThrough: D, partialAt: AT });
});

test('reusableEntry: Eintrag mit Fenster nur bei gleichem Start- UND Endtag', () => {
  const now = Date.parse('2026-12-02T12:00:00Z');
  const patches = { current: '19.3', previous: '19.2' };
  const fp = '2026-11-19|2026-11-25|500000';
  const key = 'tft/units/19.2/all__3d__master_plus__mg0.json';
  const entry = { key, url: 'https://blob/x', builtAt: '2026-12-01T20:00:00.000Z', startDay: '2026-11-23', endDay: '2026-11-25' };
  const args = {
    alias: 'previous', key, patches, fingerprints: { '19.2': fp },
    oldManifest: { patches, fingerprints: { '19.2': fp } }, baseEntries: { [key]: entry }, now, relabeledAt: {},
  };
  const want = reuseWindowFor({ dataEnd: E, requestedDays: 3, patch: '19.2', row: { first_day: '2026-11-19', last_day: '2026-11-25' } });
  assert.deepEqual(want, { startDay: '2026-11-23', endDay: '2026-11-25' });
  assert.equal(reusableEntry({ ...args, expectWindow: want }), entry);
  assert.equal(reusableEntry({ ...args, expectWindow: { startDay: '2026-11-22', endDay: '2026-11-25' } }), null);
  assert.equal(reusableEntry({ ...args, expectWindow: { startDay: '2026-11-23', endDay: '2026-11-24' } }), null);
  // Eintrag von vor der Umstellung (ohne Felder): Fingerabdruck entscheidet wie bisher
  const legacy = { key, url: 'https://blob/x', builtAt: entry.builtAt };
  assert.equal(reusableEntry({ ...args, baseEntries: { [key]: legacy }, expectWindow: want }), legacy);
  // Vorpatch mit Teiltag: Fenster endet trotzdem am Patch-Ende
  assert.deepEqual(reuseWindowFor({ dataEnd: E, partialEnd: D, requestedDays: 3, patch: '19.2', row: { first_day: '2026-11-19', last_day: '2026-11-25' } }), want);
  assert.equal(reuseWindowFor({ dataEnd: null, requestedDays: 3, patch: '19.2', row: { first_day: '2026-11-19', last_day: '2026-11-25' } }), null);
});

test('Uebergabe: Teiltag nur zusammen mit seinem Endtag; ohne bleibt die Datei wie bisher', () => {
  const dir = mkdtempSync(join(tmpdir(), 'partial-handoff-'));
  try {
    const p = join(dir, 'h.json');
    writeDataEndHandoff(E, p);
    assert.equal(readDataEndHandoff(p), E);
    assert.equal(readPartialDayHandoff(p), null);
    writeDataEndHandoff(E, p, { partialThrough: D, partialAt: AT });
    assert.equal(readDataEndHandoff(p), E);
    assert.deepEqual(readPartialDayHandoff(p), { dataEnd: E, partialThrough: D, partialAt: AT });
    // ohne Endtag wird kein Teiltag geschrieben
    writeDataEndHandoff(null, p, { partialThrough: D, partialAt: AT });
    assert.equal(readDataEndHandoff(p), null);
    assert.equal(readPartialDayHandoff(p), null);
    // alte Datei (> 6 h) zaehlt nicht
    writeDataEndHandoff(E, p, { partialThrough: D, partialAt: AT });
    assert.equal(readPartialDayHandoff(p, Date.now() + 7 * 3600 * 1000), undefined);
    assert.equal(readPartialDayHandoff(join(dir, 'fehlt.json')), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
