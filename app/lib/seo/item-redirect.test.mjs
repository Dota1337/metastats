/**
 * Alte Item-Seiten → gleichnamiges Item des laufenden Sets (Google-Duplikate,
 * Search Console 03.12.2026). Zuordnung: itemRedirectMap (build-known-ids.mjs),
 * Weiterleitung: itemRedirectTarget (item-redirect.ts), noindex: itemInCurrentSet.
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { itemRedirectMap, MIN_ACTIVE_ITEMS } from '../../../scripts/build-known-ids.mjs';
import { itemRedirectTarget, itemRedirectStatus, itemRedirectEnabled } from './item-redirect.ts';
import { itemInCurrentSet } from '../tft-item-path.ts';
import known from './known-ids.generated.json' with { type: 'json' };

const load = n => JSON.parse(readFileSync(new URL(`../../../public/tft-assets-${n}.json`, import.meta.url), 'utf8'));
const set = JSON.parse(readFileSync(new URL('../../../public/tft-set.json', import.meta.url), 'utf8')).setNumber;
const bundles = {};
for (const n of known.sets) bundles[n] = load(n);
const current = bundles[set];
const map = itemRedirectMap(bundles, set);

test('Zuordnung: Quelle nie im laufenden Set aktiv, Ziel immer aktiv, gleicher Name', () => {
  const active = new Set(current.active.items);
  const entries = Object.entries(map);
  assert.ok(entries.length > 50, `zu wenige Weiterleitungen: ${entries.length}`);
  for (const [from, to] of entries) {
    assert.ok(!active.has(from), `${from} ist im laufenden Set aktiv`);
    assert.ok(active.has(to), `Ziel ${to} ist nicht aktiv`);
    const oldName = Object.values(bundles).map(b => b.items?.[from]?.name).find(Boolean);
    assert.equal(current.items[to].name, oldName, `${from} → ${to}: Name weicht ab`);
  }
});

test('Zuordnung ist in der erzeugten Liste und kennt das Infinity-Edge-Paar', () => {
  assert.deepEqual(known.itemRedirects, map, 'known-ids.generated.json veraltet — npm run pretest');
  if (set === 19) assert.equal(map.TFT_Item_InfinityEdge, 'DA_InfinityEdge');
});

test('ohne Bundle des laufenden Sets oder mit unfertiger aktiver Liste: keine Weiterleitung', () => {
  const { [set]: _drop, ...older } = bundles;
  assert.deepEqual(itemRedirectMap(older, set), {});
  const short = { ...bundles, [set]: { ...current, active: { items: current.active.items.slice(0, MIN_ACTIVE_ITEMS - 1) } } };
  assert.deepEqual(itemRedirectMap(short, set), {});
  assert.deepEqual(itemRedirectMap(bundles, null), {});
});

test('mehrdeutiger Name im laufenden Set: keine Weiterleitung', () => {
  const items = { OLD_A: { name: 'Doppel' }, NEW_A: { name: 'Doppel' }, NEW_B: { name: 'Doppel' } };
  const filler = Array.from({ length: MIN_ACTIVE_ITEMS }, (_, i) => `F${i}`);
  for (const f of filler) items[f] = { name: f };
  const b = { 1: { items, active: { items: ['OLD_A'] } }, 2: { items, active: { items: ['NEW_A', 'NEW_B', ...filler] } } };
  assert.deepEqual(itemRedirectMap(b, 2), {});
  b[2].active.items = ['NEW_A', ...filler];
  assert.deepEqual(itemRedirectMap(b, 2), { OLD_A: 'NEW_A' });
});

test('Weiterleitungs-Ziel: nur /tft/items/<id>, kodiert, sonst null', () => {
  const m = new Map([['TFT_Item_InfinityEdge', 'DA_InfinityEdge'], ["Old'Item", "New'Item"]]);
  assert.equal(itemRedirectTarget('/tft/items/TFT_Item_InfinityEdge', m), '/tft/items/DA_InfinityEdge');
  assert.equal(itemRedirectTarget(`/tft/items/${encodeURIComponent("Old'Item")}`, m), `/tft/items/${encodeURIComponent("New'Item")}`);
  assert.equal(itemRedirectTarget('/tft/items/DA_InfinityEdge', m), null, 'aktuelles Item bleibt');
  assert.equal(itemRedirectTarget('/tft/items/TFT_Item_InfinityEdge/opengraph-image', m), null, 'tiefere Pfade bleiben');
  assert.equal(itemRedirectTarget('/tft/items', m), null);
  assert.equal(itemRedirectTarget('/tft/units/TFT_Item_InfinityEdge', m), null);
  assert.equal(itemRedirectTarget('/tft/items/%E0%A4%A', m), null, 'kaputte Kodierung');
});

test('Schalter: an ausser bei 0, 308 ausser bei 307', () => {
  assert.equal(itemRedirectEnabled(undefined), true);
  assert.equal(itemRedirectEnabled('0'), false);
  assert.equal(itemRedirectStatus(undefined), 308);
  assert.equal(itemRedirectStatus('307'), 307);
  assert.equal(itemRedirectStatus('301'), 308);
});

test('noindex-Regel: aktive Items und ihre Varianten ja, alte Items nein, unfertige Liste ohne Aussage', () => {
  assert.equal(itemInCurrentSet(current, current.active.items[0]), true);
  for (const from of Object.keys(map)) assert.equal(itemInCurrentSet(current, from), false, from);
  if (set === 19) assert.equal(itemInCurrentSet(current, 'DA_18_AfterShock'), false, 'altes Item ohne Nachfolger');
  assert.equal(itemInCurrentSet({ items: current.items, active: { items: ['X'] } }, 'X'), null);
  assert.equal(itemInCurrentSet({ items: current.items }, 'X'), null);
  assert.equal(itemInCurrentSet(null, 'X'), null);
  // Variante mit gleichnamigem aktivem Grund-Item zaehlt zum laufenden Set.
  const items = { DA_X: { name: 'X' }, DA_X_Upgrade: { name: 'X' } };
  const act = ['DA_X', ...Array.from({ length: MIN_ACTIVE_ITEMS }, (_, i) => `F${i}`)];
  assert.equal(itemInCurrentSet({ items, active: { items: act } }, 'DA_X_Upgrade'), true);
});
