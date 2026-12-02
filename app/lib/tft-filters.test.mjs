/**
 * Filter in der Adresse (tft-filters.ts). Rang beim Aufruf immer „alle"
 * (TFT_DEFAULT_BUCKET, User 02.12.2026) — nur ein Rang in der Adresse gilt.
 * Ein frueher gespeicherter Rang (localStorage) hielt Besucher dauerhaft auf
 * Gold oder Diamond+ fest, zum Set-Start mit leeren Seiten.
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { filtersFromSearchParams, filtersToQueryString, filtersToApiQueryString, filtersDataKey, loadInitialFilters, persistFilters, resolveMountFilters, FILTERS_STORAGE_KEY } from './tft-filters.ts';
import { TFT_DEFAULT_BUCKET, TIER_BUCKETS } from './tft-tier-bucket.ts';

const BASE = { patch: 'current', bucket: 'all', days: 3, region: 'all', velocity: 0 };

test('ohne Rang in der Adresse: Alle Raenge, Adresse ohne bucketAuto', () => {
  assert.equal(TFT_DEFAULT_BUCKET, 'all');
  assert.deepEqual(filtersFromSearchParams(new URLSearchParams('')), BASE);
  assert.deepEqual(filtersFromSearchParams(new URLSearchParams('region=euw1')), { ...BASE, region: 'euw1' });
  assert.equal(filtersToQueryString(BASE), 'patch=current&bucket=all&days=3&region=all');
});

test('Rundlauf: jeder Rang der Auswahl uebersteht die Adresse', () => {
  for (const bucket of TIER_BUCKETS) {
    const f = { ...BASE, bucket };
    assert.deepEqual(filtersFromSearchParams(new URLSearchParams(filtersToQueryString(f))), f, bucket);
  }
});

test('alte Adressen: automatischer Rang → Alle Raenge, Einzelrang → Gruppe, unbekannt → Alle Raenge', () => {
  const b = q => filtersFromSearchParams(new URLSearchParams(q)).bucket;
  assert.equal(b('patch=current&bucket=diamond_plus&days=3&region=all&bucketAuto=1'), 'all');
  assert.equal(b('bucket=diamond_plus'), 'diamond_plus');
  assert.equal(b('bucket=diamond'), 'diamond_plus');
  assert.equal(b('bucket=master'), 'master_plus');
  for (const raw of ['pro_pool', 'iron', 'quatsch', '', 'constructor']) assert.equal(b(`bucket=${raw}`), 'all', raw);
});

// Mount einer Liste mit Startdaten (useTftStatsList, useTftCompsData): welche
// Filter gelten wirklich, und muss neu geladen werden?
function withStorage(stored, fn) {
  const items = new Map(stored ? [[FILTERS_STORAGE_KEY, JSON.stringify(stored)]] : []);
  globalThis.window = { localStorage: { getItem: k => items.get(k) ?? null, setItem: (k, v) => items.set(k, v) } };
  try { return fn(); } finally { delete globalThis.window; }
}

test('Mount: Adresse = Server-Ansicht → nichts aendern, kein Abruf', () => {
  const sp = new URLSearchParams(filtersToQueryString(BASE));
  assert.deepEqual(withStorage(null, () => resolveMountFilters(BASE, sp)), { filters: BASE, change: null });
});

test('Mount: gespeicherter Rang gewinnt nie, gespeicherte Region schon', () => {
  for (const bucket of [...TIER_BUCKETS, 'master', 'pro_pool']) {
    for (const bucketAuto of [true, false]) {
      const r = withStorage({ ...BASE, bucket, bucketAuto }, () => resolveMountFilters(BASE, new URLSearchParams('')));
      assert.deepEqual(r, { filters: BASE, change: null }, `${bucket} ${bucketAuto}`);
    }
  }
  const r = withStorage({ ...BASE, bucket: 'gold', bucketAuto: false, region: 'euw1' }, () => resolveMountFilters(BASE, new URLSearchParams('')));
  assert.equal(r.change, 'data');
  assert.equal(r.filters.region, 'euw1');
  assert.equal(r.filters.bucket, 'all');
});

test('Speichern: ohne Rang, alles andere kommt zurueck', () => {
  const f = { ...BASE, bucket: 'gold', region: 'kr', days: 7, velocity: 1, deltaVs: 'base' };
  const back = withStorage(null, () => { persistFilters(f); return [window.localStorage.getItem(FILTERS_STORAGE_KEY), loadInitialFilters(new URLSearchParams(''))]; });
  assert.equal('bucket' in JSON.parse(back[0]), false);
  assert.deepEqual(back[1], { ...f, bucket: 'all' });
});

test('Mount: Adresse geht vor Speicher (Zurueck-Knopf nach replaceState)', () => {
  const stored = { ...BASE, region: 'kr' };
  const r = withStorage(stored, () => resolveMountFilters(BASE, new URLSearchParams('region=euw1&days=3')));
  assert.equal(r.change, 'data');
  assert.equal(r.filters.region, 'euw1');
});

test('Mount: Rang in der Adresse gilt (geteilter Link, Neuladen, Zurueck-Knopf)', () => {
  const r = withStorage({ ...BASE, bucket: 'master_plus' }, () => resolveMountFilters(BASE, new URLSearchParams('bucket=gold')));
  assert.equal(r.change, 'data');
  assert.equal(r.filters.bucket, 'gold');
});

test('Δ-Vergleich: alte Tage-Werte in der Adresse gelten als „an", alles andere als „aus"', () => {
  for (const [raw, want] of [['1', 1], ['3', 1], ['14', 1], ['21', 1], ['0', 0], ['-2', 0], ['x', 0], ['', 0]]) {
    assert.equal(filtersFromSearchParams(new URLSearchParams(`velocity=${raw}`)).velocity, want, raw);
  }
  assert.equal(new URLSearchParams(filtersToQueryString({ ...BASE, velocity: 1 })).get('velocity'), '1');
});

test('Δ-Vergleich: kein Teil der Listen-Abfrage und des Daten-Schluessels', () => {
  const on = { ...BASE, velocity: 1 };
  assert.equal(filtersToApiQueryString(on), filtersToQueryString(BASE));
  assert.equal(filtersToApiQueryString(BASE), filtersToQueryString(BASE));
  assert.equal(filtersDataKey(on), filtersDataKey(BASE));
});

test('Δ-Ziel „vs Haupt-Patch": nur mit Vergleich in der Adresse, nie in der Listen-Abfrage', () => {
  const base = { ...BASE, velocity: 1, deltaVs: 'base' };
  assert.equal(new URLSearchParams(filtersToQueryString(base)).get('vs'), 'base');
  assert.equal(new URLSearchParams(filtersToQueryString({ ...base, velocity: 0 })).get('vs'), null);
  assert.equal(filtersToApiQueryString(base), filtersToQueryString(BASE));
  assert.equal(filtersDataKey(base), filtersDataKey(BASE));
  assert.equal(filtersFromSearchParams(new URLSearchParams('velocity=1&vs=base')).deltaVs, 'base');
  assert.equal('deltaVs' in filtersFromSearchParams(new URLSearchParams('velocity=1&vs=x')), false);
  const r = withStorage(base, () => resolveMountFilters(BASE, new URLSearchParams('')));
  assert.equal(r.change, 'delta');
  assert.equal(r.filters.deltaVs, 'base');
});

test('Mount: gespeicherter Δ-Vergleich → uebernehmen, nicht laden', () => {
  const r = withStorage({ ...BASE, velocity: 7 }, () => resolveMountFilters(BASE, new URLSearchParams('')));
  assert.equal(r.change, 'delta');
  assert.equal(r.filters.velocity, 1);
});

// Set-Wechsel (02.12.2026): ein vor dem Wechsel gespeicherter Patch des alten
// Sets zeigt auf keiner Liste Zahlen → aktueller Patch. Set-Nummern aus
// tft-set.json, damit der Test den naechsten Set-Wechsel uebersteht.
test('Speicher: Patch eines frueheren Sets oder unbekannter Wert → aktueller Patch, Adresse bleibt', async () => {
  const { isStaleStoredPatch } = await import('./tft-filters.ts');
  const { CURRENT_SET } = await import('./current-set.ts');
  const old = `${CURRENT_SET - 1}.7`;
  const cur = `${CURRENT_SET}.1`;
  for (const p of ['current', 'previous', cur, `${CURRENT_SET}.2b`]) assert.equal(isStaleStoredPatch(p), false, p);
  for (const p of [old, `${CURRENT_SET - 1}.5c`, '15.24', 'Unreal', '', 'x.1']) assert.equal(isStaleStoredPatch(p), true, p);

  const staleMount = withStorage({ ...BASE, patch: old }, () => resolveMountFilters(BASE, new URLSearchParams('')));
  assert.deepEqual(staleMount, { filters: BASE, change: null });
  const keepRegion = withStorage({ ...BASE, patch: old, region: 'euw1' }, () => resolveMountFilters(BASE, new URLSearchParams('')));
  assert.equal(keepRegion.filters.patch, 'current');
  assert.equal(keepRegion.filters.region, 'euw1');
  const curMount = withStorage({ ...BASE, patch: cur }, () => resolveMountFilters(BASE, new URLSearchParams('')));
  assert.equal(curMount.filters.patch, cur);
  const linked = withStorage(null, () => resolveMountFilters(BASE, new URLSearchParams(`patch=${old}`)));
  assert.equal(linked.filters.patch, old);
});
