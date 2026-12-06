/**
 * Tests fuer den zweiten Versuch fehlgeschlagener Listen (publish-retry.mjs).
 *
 * Warum: am 04.12.2026 fehlte nach einem 502 einen Tag lang die Units-Liste
 * der Standardansicht (Sitemap ohne Units). Rettet der zweite Versuch eine
 * Liste, muss die Laufbilanz stimmen — sonst gilt der Endpunkt weiter als tot
 * (Exit 1) oder ein weitergetragener alter Stand bleibt neben dem neuen stehen.
 *
 * Lauf: npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIST_RETRY_BUDGET_MS, applyListRetry, listManifestEntry, listRetryOutcome } from './publish-retry.mjs';
import { DETAIL_RETRY_BUDGET_MS } from './comps-detail-stock.mjs';
import { deadEndpointNames } from '../publish-snapshot-bundle.mjs';

const KEY = 'tft/units/19.1/all/3d/all/mg0.json';
const uploaded = (o = {}) => ({ uploaded: true, key: KEY, url: 'https://blob/x.json', bytes: 1200, builtAt: '2026-12-04T10:56:00Z', ...o });

// Lauf vom 04.12. nachgestellt: units 1 echter Fehler, Eintrag des Vorlaufs weitergetragen.
function run({ optional = false, carried = true, unitsOk = 122 } = {}) {
  const old = { key: KEY, url: 'https://blob/alt.json', bytes: 900, builtAt: '2026-12-03T09:20:00Z' };
  return {
    failure: { endpoint: 'units', key: KEY, optional, carried },
    tally: { errors: optional ? 0 : 1, optionalErrors: optional ? 1 : 0, carried: carried ? 1 : 0, uploaded: 1843, skipped: 1082, empty: 1000, bytes: 5 },
    endpointStats: { units: { ok: unitsOk, total: 165, empty: 42, optionalErrors: optional ? 1 : 0 } },
    entries: carried ? { [KEY]: old } : {},
  };
}
const attempted = (t) => t.uploaded + t.skipped + t.errors;

test('Budget wie beim zweiten Versuch der Detail-Staende', () => {
  assert.equal(LIST_RETRY_BUDGET_MS, 15 * 60 * 1000);
  assert.equal(LIST_RETRY_BUDGET_MS, DETAIL_RETRY_BUDGET_MS);
});

test('Manifest-Eintrag: gleiche Felder wie im ersten Durchgang, Fenster nur fuer den Vorpatch', () => {
  assert.deepEqual(listManifestEntry(uploaded()), { key: KEY, url: 'https://blob/x.json', bytes: 1200, builtAt: '2026-12-04T10:56:00Z' });
  assert.deepEqual(listManifestEntry(uploaded({ window: { startDay: '2026-11-28', endDay: '2026-12-01' } })),
    { key: KEY, url: 'https://blob/x.json', bytes: 1200, builtAt: '2026-12-04T10:56:00Z', startDay: '2026-11-28', endDay: '2026-12-01' });
});

test('gerettet: neuer Eintrag ersetzt den weitergetragenen, Fehler wird Erfolg', () => {
  const s = run();
  const before = attempted(s.tally);
  const o = listRetryOutcome(s.failure, uploaded());
  assert.equal(o.status, 'fixed');
  applyListRetry(s, s.failure, o);
  assert.equal(s.entries[KEY].url, 'https://blob/x.json');
  assert.deepEqual({ ...s.tally }, { errors: 0, optionalErrors: 0, carried: 0, uploaded: 1844, skipped: 1082, empty: 1000, bytes: 1205 });
  assert.equal(s.endpointStats.units.ok, 123);
  assert.equal(attempted(s.tally), before, 'Nenner der 50-%-Regel unveraendert');
});

test('gerettet: ein ganz ausgefallener Endpunkt gilt danach nicht mehr als tot (kein Exit 1)', () => {
  const s = run({ unitsOk: 0, carried: false });
  s.endpointStats.units = { ok: 0, total: 1, empty: 0, optionalErrors: 0 };
  assert.deepEqual(deadEndpointNames(s.endpointStats), ['units']);
  applyListRetry(s, s.failure, listRetryOutcome(s.failure, uploaded()));
  assert.deepEqual(deadEndpointNames(s.endpointStats), []);
  assert.equal(s.tally.carried, 0, 'nichts weitergetragen → Zaehler bleibt');
  assert.equal(s.tally.errors, 0);
  assert.equal(s.entries[KEY].url, 'https://blob/x.json');
});

test('optionale Liste gerettet: optionaler Fehler zurueck, auch am Endpunkt', () => {
  const s = run({ optional: true });
  applyListRetry(s, s.failure, listRetryOutcome(s.failure, uploaded()));
  assert.equal(s.tally.optionalErrors, 0);
  assert.equal(s.tally.errors, 0);
  assert.equal(s.tally.uploaded, 1844);
  assert.equal(s.endpointStats.units.optionalErrors, 0);
  assert.equal(s.endpointStats.units.ok, 123);
});

test('zweiter Versuch gemessen leer: alter Stand raus, zaehlt als leer statt als Fehler', () => {
  const s = run();
  const before = attempted(s.tally);
  const o = listRetryOutcome(s.failure, { skipped: true, reason: 'empty payload' });
  assert.equal(o.status, 'empty');
  applyListRetry(s, s.failure, o);
  assert.equal(KEY in s.entries, false);
  assert.deepEqual({ ...s.tally }, { errors: 0, optionalErrors: 0, carried: 0, uploaded: 1843, skipped: 1083, empty: 1001, bytes: 5 });
  assert.equal(s.endpointStats.units.empty, 43);
  assert.equal(s.endpointStats.units.ok, 122);
  assert.equal(attempted(s.tally), before);
});

test('zweiter Versuch mit Patch-Drift: alter Stand raus, uebersprungen, nicht leer', () => {
  const s = run();
  const o = listRetryOutcome(s.failure, { skipped: true, reason: 'patch drift: key=19.1 body=19.2' });
  assert.equal(o.status, 'skipped');
  applyListRetry(s, s.failure, o);
  assert.equal(KEY in s.entries, false);
  assert.equal(s.tally.errors, 0);
  assert.equal(s.tally.skipped, 1083);
  assert.equal(s.tally.empty, 1000);
  assert.equal(s.endpointStats.units.empty, 42);
});

test('wieder Fehler, Zeit um oder kein Ergebnis: alles bleibt, weitergetragener Stand bleibt', () => {
  for (const r of [{ error: 'HTTP 502' }, { budget: true }, undefined, null, {}]) {
    const s = run();
    const snapshot = JSON.stringify(s);
    const o = listRetryOutcome(s.failure, r);
    assert.ok(['failed', 'budget'].includes(o.status), JSON.stringify(r));
    applyListRetry(s, s.failure, o);
    assert.equal(JSON.stringify(s), snapshot, JSON.stringify(r));
  }
});

test('Probelauf: Antwort ohne Upload zaehlt als Erfolg wie im ersten Durchgang', () => {
  const s = run();
  const r = { uploaded: false, key: KEY, bytes: 700, builtAt: 't', url: '(dry-run)' };
  assert.equal(listRetryOutcome(s.failure, r).status, 'failed');
  const o = listRetryOutcome(s.failure, r, { dryRun: true });
  assert.equal(o.status, 'fixed');
  applyListRetry(s, s.failure, o);
  assert.equal(s.tally.uploaded, 1843);
  assert.equal(s.tally.errors, 0);
  assert.equal(s.endpointStats.units.ok, 123);
});
