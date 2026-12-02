/**
 * Vorab-Skript fuer gespeicherte Filter (stats-pending.ts, SEO-Plan E3).
 *
 * Der teure Fehler: das Skript setzt KEIN Merkmal, React stellt nach der
 * Hydration aber andere Filter ein — dann stand die fremde Standardansicht
 * sichtbar da. Deshalb laeuft jeder Fall gegen loadInitialFilters, die
 * Funktion, die der Browser danach wirklich benutzt. Ein Merkmal zu viel ist
 * erlaubt (kurz Ladeanzeige), eines zu wenig nicht.
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { STATS_PENDING_SCRIPT, PENDING_ATTR, STATS_PENDING_CSS } from './stats-pending.ts';
import { CURRENT_SET } from '../current-set.ts';
import {
  loadInitialFilters, filtersFromSearchParams, filtersDataKey, FILTERS_STORAGE_KEY, DAYS_MIN, DAYS_MAX,
} from '../tft-filters.ts';

// Fuehrt das Skript mit nachgebautem Browser aus; liefert die gesetzten Merkmale.
function runScript({ path = '/tft/units', search = '', stored }) {
  const attrs = new Map();
  const timers = [];
  const env = {
    document: { documentElement: { setAttribute: (k, v) => attrs.set(k, v), removeAttribute: k => attrs.delete(k) } },
    location: { pathname: path, search },
    localStorage: { getItem: k => (k === FILTERS_STORAGE_KEY && stored !== undefined ? stored : null) },
    setTimeout: fn => timers.push(fn),
    URLSearchParams,
  };
  new Function(...Object.keys(env), STATS_PENDING_SCRIPT)(...Object.values(env));
  return { attrs, timers };
}

// Wie der Browser danach entscheidet (UnitsClient: loadInitialFilters).
function clientDiffers(stored, search = '') {
  const sp = new URLSearchParams(search);
  const server = filtersFromSearchParams(sp);
  const g = globalThis;
  const prev = g.window;
  g.window = { localStorage: { getItem: k => (k === FILTERS_STORAGE_KEY && stored !== undefined ? stored : null), setItem() {} } };
  try {
    return filtersDataKey(loadInitialFilters(sp)) !== filtersDataKey(server);
  } finally {
    if (prev === undefined) delete g.window; else g.window = prev;
  }
}

// Blendet das <style> die Zeilen aus? Nachbau des Selektors.
const hidesRows = attrs => attrs.has(PENDING_ATTR);

const STORED = [
  undefined,
  'kaputt{',
  'null',
  '42',
  JSON.stringify({}),
  JSON.stringify({ patch: 'current', bucket: 'diamond_plus', bucketAuto: true, days: 3, region: 'all', velocity: 0 }),
  JSON.stringify({ patch: 'current', bucket: 'all', bucketAuto: true, days: 3, region: 'all', velocity: 0 }),
  JSON.stringify({ patch: 'current', bucket: 'diamond_plus', bucketAuto: false, days: 3, region: 'all', velocity: 0 }),
  JSON.stringify({ patch: 'current', bucket: 'master_plus', bucketAuto: false, days: 3, region: 'all', velocity: 0 }),
  JSON.stringify({ patch: 'current', bucket: 'master', bucketAuto: false, days: 3, region: 'all', velocity: 0 }),
  JSON.stringify({ patch: 'current', bucket: 'diamond', bucketAuto: false }),
  JSON.stringify({ patch: 'current', bucket: 7, bucketAuto: false }),
  JSON.stringify({ patch: '18.3', bucket: 'diamond_plus', bucketAuto: true, days: 3, region: 'all', velocity: 0 }),
  JSON.stringify({ patch: 'previous' }),
  // Set-Wechsel: Patch eines frueheren Sets, unbekannter Wert, Patch des laufenden Sets.
  JSON.stringify({ patch: `${CURRENT_SET - 1}.7` }),
  JSON.stringify({ patch: `${CURRENT_SET - 1}.7`, region: 'euw1' }),
  JSON.stringify({ patch: `${CURRENT_SET}.1` }),
  JSON.stringify({ patch: 'Unreal' }),
  JSON.stringify({ patch: '15.24' }),
  JSON.stringify({ patch: 5 }),
  JSON.stringify({ days: 7 }),
  JSON.stringify({ days: '3' }),
  JSON.stringify({ days: null }),
  JSON.stringify({ days: 99 }),
  JSON.stringify({ days: 'x' }),
  JSON.stringify({ days: 0 }),
  JSON.stringify({ region: 'euw1' }),
  JSON.stringify({ region: 'all' }),
  JSON.stringify({ region: 3 }),
  JSON.stringify({ velocity: 3 }),
  JSON.stringify({ velocity: '7' }),
  JSON.stringify({ velocity: 5 }),
  JSON.stringify({ velocity: 0 }),
  JSON.stringify({ bucketAuto: false }),
  JSON.stringify({ bucketAuto: 'false', bucket: 'master_plus' }),
  // Δ-Vergleich: alte Tage-Werte und „an" — aendern die Zahlen der Liste nicht.
  ...[1, 2, 3, 7, 14, 21, -1, 'x'].flatMap(v => [JSON.stringify({ velocity: v }), JSON.stringify({ velocity: String(v) })]),
  ...Array.from({ length: DAYS_MAX - DAYS_MIN + 3 }, (_, i) => JSON.stringify({ days: DAYS_MIN - 1 + i })),
];

test('kein ausgelassenes Merkmal: wo der Browser andere Filter einstellt, sind die Zeilen ausgeblendet', () => {
  let differing = 0;
  for (const stored of STORED) {
    const { attrs } = runScript({ stored });
    if (!clientDiffers(stored)) continue;
    differing++;
    assert.ok(hidesRows(attrs), `fremde Zahlen sichtbar: Speicher ${stored}`);
  }
  assert.ok(differing > 5);
});

test('gleiche Filter wie der Server → kein Merkmal (keine unnoetige Ladeanzeige)', () => {
  for (const stored of [
    undefined,
    JSON.stringify({ patch: 'current', bucket: 'diamond_plus', bucketAuto: true, days: 3, region: 'all', velocity: 0 }),
    JSON.stringify({ patch: 'current', bucket: 'all', bucketAuto: true, days: 3, region: 'all', velocity: 0 }),
    // Frueher gespeicherter Rang: zaehlt nicht, die Seite startet mit allen Raengen.
    JSON.stringify({ bucket: 'gold', bucketAuto: false }),
    JSON.stringify({ patch: 'current', days: 3, region: 'all', velocity: 0 }),
  ]) {
    const { attrs, timers } = runScript({ stored });
    assert.equal(attrs.size, 0, `Merkmal gesetzt bei ${stored}`);
    assert.equal(timers.length, 0);
  }
  // Vor dem Set-Wechsel gespeicherter Patch: der Browser stellt den aktuellen ein → keine Ladeanzeige.
  for (const p of [`${CURRENT_SET - 1}.7`, `${CURRENT_SET - 1}.5c`, 'Unreal']) {
    const { attrs } = runScript({ stored: JSON.stringify({ patch: p, days: 3, region: 'all', bucketAuto: true }) });
    assert.equal(attrs.size, 0, `Merkmal gesetzt bei Patch ${p}`);
  }
});

test('nur der Δ-Vergleich gespeichert → kein Merkmal (eigene Abfrage, die Liste bleibt dieselbe)', () => {
  for (const v of [1, 3, 7]) {
    const stored = JSON.stringify({ patch: 'current', bucket: 'diamond_plus', bucketAuto: true, days: 3, region: 'all', velocity: v });
    assert.equal(runScript({ stored }).attrs.size, 0, stored);
    assert.equal(clientDiffers(stored), false, stored);
  }
});

test('Filter in der Adresse oder fremde Seite → kein Merkmal', () => {
  const stored = JSON.stringify({ region: 'euw1' });
  assert.equal(runScript({ stored, search: '?region=all' }).attrs.size, 0);
  assert.equal(runScript({ stored, search: '?days=3' }).attrs.size, 0);
  assert.equal(runScript({ stored, path: '/tft/units/TFT18_Lux' }).attrs.size, 0);
  assert.equal(runScript({ stored, path: '/tft' }).attrs.size, 0);
  for (const path of ['/tft/units', '/tft/items/', '/tft/traits', '/tft/comps', '/en/tft/comps', '/ko/tft/units', '/zh/tft/items/',
    '/tft/comps/atlas', '/tft/comps/atlas/', '/en/tft/comps/atlas']) {
    assert.equal(runScript({ stored, path }).attrs.get(PENDING_ATTR), '1', path);
  }
  // Kein Sprach-Vorsatz: /de gibt es nicht, /enx ist keine Sprache. Comp-
  // Detailseiten und Geschwister der Uebersicht haben keine Startdaten.
  for (const path of ['/de/tft/comps', '/enx/tft/comps', '/en/tft/units/TFT18_Lux', '/en/tft',
    '/tft/comps/atlasx', '/tft/comps/community', '/tft/comps/lunar-aphelios', '/de/tft/comps/atlas']) {
    assert.equal(runScript({ stored, path }).attrs.size, 0, path);
  }
});

test('Notausgang: das Merkmal faellt nach dem Zeitgeber wieder weg', () => {
  const { attrs, timers } = runScript({ stored: JSON.stringify({ region: 'kr' }) });
  assert.equal(timers.length, 1);
  timers[0]();
  assert.equal(attrs.size, 0);
});

test('CSS: genau die beiden Regeln, nichts aus dem Speicher', () => {
  assert.equal(STATS_PENDING_CSS,
    'html[data-tft-pending] [data-e3-rows]{display:none!important}html[data-tft-pending] [data-e3-wait]{display:block!important}');
});
