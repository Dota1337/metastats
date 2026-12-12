/**
 * Katalog-Fassung 2 (tft-comp-cluster.mjs): Katalog aus Modell + Statistik,
 * Zuordnung ueber den gespeicherten Katalog, „unfertig“, alte Namen, Pruefsumme.
 *
 * Lauf: npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLUSTER_RULES, addBoardToStats, assignBoard, assignCatalogBoard, boardFeatures, buildClusterModel,
  carryKeysV2, catalogFromModel, isRestBoard, newCompStats,
} from './tft-comp-cluster.mjs';
import { catalogHash, isHeroComp, isPerfect, perfectEvaluable } from './tft-comp-catalog.mjs';

const SMALL = { ...CLUSTER_RULES, minShare: 0.05 };
const isUnit = () => true;
const u = (id, tier, items = []) => ({ character_id: id, tier, itemNames: items });

// Drei Spielweisen; klassische Familien wie der Sammler sie liefert
// (Trait am Spielende). TA hat zwei Familien: TA__A1 (stark) und TB__A1 (Rest).
function rawBoards() {
  const out = [];
  let n = 0;
  const mk = (units, traits, level, placement, fam) => out.push({ key: `M${n++}`, units, traits, level, placement, fam });
  for (let i = 0; i < 300; i++) {
    const strong = i % 3 !== 0;
    mk([u('A1', 3, ['a', 'b', 'c']), u('A2', 3, ['d']), u('A3', 2), u('A4', 2), u('A5', 2)],
      [{ name: 'TA', num_units: 5, tier_current: 2 }], strong ? 9 : 8, strong ? 2 : 6, strong ? 'TA__A1' : 'TB__A1');
    mk([u('B1', 2, ['a', 'b', 'c']), u('B2', 2, ['x', 'y']), u('B3', 2), u('B4', 1)],
      [{ name: 'TB', num_units: 4, tier_current: 2 }], 8, 4, 'TB__B1');
    mk([u('C1', 2, ['a', 'b', 'c']), u('C2', 2), u('C3', 2), u('C4', 2)],
      [{ name: 'TC', num_units: 4, tier_current: 2 }], 9, 7, 'TC__C1');
  }
  mk([u('A1', 2), u('A3', 1)], [{ name: 'TA', num_units: 2, tier_current: 1 }], 5, 8, 'TA__A1');
  return out;
}

function built() {
  const raw = rawBoards();
  const boards = raw.map(b => ({ ...b, features: boardFeatures(b) }));
  const model = buildClusterModel(boards, { rules: SMALL, k: 6, seeds: [1, 2] });
  const stats = model.comps.map(() => newCompStats());
  for (const b of boards) {
    const ci = assignBoard(b.features, model, { rules: SMALL });
    if (ci >= 0) addBoardToStats(stats[ci], b, { rules: SMALL });
  }
  return { raw, boards, model, stats, catalog: catalogFromModel(model, stats, { isUnit, rules: SMALL }) };
}

test('Katalog aus Modell: Name = groesste eigene Familie, Mitglieder per Mehrheit, Core/Carries/Reroll', () => {
  const { catalog } = built();
  assert.equal(catalog.version, 2);
  assert.ok(Array.isArray(catalog.model.columns) && catalog.model.columns.length > 0);
  const byKey = new Map(catalog.comps.map(c => [c.key, c]));
  assert.equal(new Set(catalog.comps.map(c => c.key)).size, catalog.comps.length, 'Namen eindeutig');
  const a = byKey.get('TA__A1');
  assert.ok(a, `TA-Comp heisst nach ihrer groessten Familie: ${[...byKey.keys()]}`);
  assert.deepEqual(a.members, ['TA__A1', 'TB__A1'], 'beide Familien der TA-Bretter gehoeren ihr');
  assert.deepEqual(a.core, ['A1', 'A2', 'A3', 'A4', 'A5']);
  assert.deepEqual(a.reroll, ['A1', 'A2'], '3★-Anteil ≥ 55 %');
  assert.deepEqual(a.carries, ['A1'], 'Carry der Namens-Familie (TB__A1 hat denselben)');
  assert.equal(a.label, 'TA__A1');
  assert.equal(a.games, 301, 'auch das Brett unter Stufe 8 zaehlt');
  const b = byKey.get('TB__B1');
  assert.deepEqual(b.carries, ['B1'], 'B2 traegt Items, ist aber keine Familien-Carry');
  assert.equal(b.targetLevel, 8);
  for (const c of catalog.comps) {
    assert.ok(Array.isArray(c.centroids) && c.centroids.length > 0);
    assert.equal(isHeroComp(c), false);
  }
  // Eine Familie gehoert genau einer Comp.
  const all = catalog.comps.flatMap(c => c.members);
  assert.equal(new Set(all).size, all.length);
});

test('Zuordnung ueber den gespeicherten Katalog = Zuordnung ueber das Modell (auch nach JSON hin und zurueck)', () => {
  const { boards, model, catalog } = built();
  const stored = JSON.parse(JSON.stringify(catalog));
  for (const b of boards) {
    const ci = assignBoard(b.features, model, { rules: SMALL });
    const comp = assignCatalogBoard(b.features, stored, { rules: SMALL });
    assert.equal(comp?.key ?? null, ci < 0 ? null : catalog.comps[ci].key);
  }
  assert.equal(assignCatalogBoard([['t:TA', 2]], stored), null, 'ohne Unit keine Comp');
  assert.equal(assignCatalogBoard(boards[0].features, { version: 2, comps: stored.comps }), null, 'ohne Modell keine Comp');
  assert.equal(assignCatalogBoard(boards[0].features, null), null);
});

test('Helden-Form wird nie erzeugt; Core unter 4 Units: nicht bewertbar, nie unfertig', () => {
  const model = { columns: ['t:T', 'u:H'], seed: 1, comps: [{ centroids: [[[0, 400], [1, 3000]]] }] };
  const st = newCompStats();
  for (let i = 0; i < 10; i++) addBoardToStats(st, { placement: 1, level: 8, fam: 'T__H', units: [u('H', 3, ['a', 'b'])] });
  const one = catalogFromModel(model, [st], { isUnit }).comps[0];
  assert.deepEqual([one.key, one.core, one.carries, one.reroll, one.targetLevel], ['T__H', ['H'], [], [], null]);
  assert.equal(isHeroComp(one), false);
  assert.equal(perfectEvaluable(one), false);
  assert.equal(isRestBoard(['X'], one), false);
  const empty = newCompStats();
  addBoardToStats(empty, { placement: 3, level: 6, fam: 'T__H', units: [u('H', 1)] });
  const none = catalogFromModel(model, [empty], { isUnit }).comps[0];
  assert.deepEqual([none.core, none.targetLevel], [[], null]);
  assert.equal(perfectEvaluable(none), false);
  const full = newCompStats();
  for (let i = 0; i < 10; i++) addBoardToStats(full, { placement: 2, level: 8, fam: 'T__H', units: ['H', 'b', 'c', 'd'].map(id => u(id, 2, id === 'H' ? ['a', 'b'] : [])) });
  const four = catalogFromModel(model, [full], { isUnit }).comps[0];
  assert.deepEqual([four.carries, four.targetLevel], [['H'], 8]);
  assert.equal(isPerfect(new Map([['H', 2], ['b', 1], ['c', 1], ['d', 1]]), 8, four), true);
  assert.equal(isPerfect(new Map([['H', 2], ['b', 1], ['c', 1], ['d', 1]]), 7, four), false);
});

test('Name: groesste eigene Familie mit Carry im Core schlaegt eine groessere mit fremdem Carry', () => {
  const model = { columns: ['t:T', 'u:a'], seed: 1, comps: [{ centroids: [[[0, 400], [1, 3000]]] }] };
  const st = newCompStats();
  const board = fam => ({ placement: 4, level: 8, fam, units: ['a', 'b', 'c', 'd'].map(id => u(id, 2)) });
  for (let i = 0; i < 60; i++) addBoardToStats(st, board('Front__TF'));
  for (let i = 0; i < 30; i++) addBoardToStats(st, board('T__a'));
  for (let i = 0; i < 12; i++) addBoardToStats(st, board('V__b'));
  const c = catalogFromModel(model, [st], { isUnit }).comps[0];
  assert.equal(c.key, 'T__a', 'TF steht auf keinem Brett');
  assert.deepEqual(c.carries, ['a', 'b'], 'V__b hat ≥ 10 % der Bretter');
  assert.deepEqual(c.members, ['Front__TF', 'T__a', 'V__b']);
});

test('Name ohne eigene Familie: MetaTFT-Name, der keine Familie einer anderen Comp ist', () => {
  const model = { columns: ['t:T', 'u:U1', 'u:U2'], seed: 1, comps: [
    { centroids: [[[0, 2000], [1, 4000], [2, 1000]]] },
    { centroids: [[[0, 2000], [1, 3000], [2, 3000]]] },
  ] };
  const s0 = newCompStats();
  const s1 = newCompStats();
  for (let i = 0; i < 5; i++) addBoardToStats(s0, { placement: 4, level: 8, fam: 'T__U1', units: [u('U1', 2), u('U2', 2)] });
  for (let i = 0; i < 3; i++) addBoardToStats(s1, { placement: 4, level: 8, fam: 'T__U1', units: [u('U1', 2), u('U2', 2)] });
  const cat = catalogFromModel(model, [s0, s1], { isUnit });
  assert.deepEqual(cat.comps.map(c => c.key), ['T__U1', 'T__U2']);
  assert.deepEqual(cat.comps[1].members, []);
});

test('Unfertig: Core-Regel der Fassung 1 gegen die zugeordnete Comp', () => {
  const comp = { core: ['a', 'b', 'c', 'd'] };
  assert.equal(isRestBoard(['x'], comp), true);
  assert.equal(isRestBoard(['a', 'b', 'c'], comp), false);
  assert.equal(isRestBoard(['a', 'b'], comp), true, '2 von 4 Treffern < min(4,3)');
  assert.equal(isRestBoard(new Set(['x']), { core: [] }), false, 'ohne Core nie unfertig');
  assert.equal(isRestBoard(['a'], { core: ['a'] }), false);
  assert.equal(isRestBoard(['x'], { core: ['a', 'b', 'c'] }), false, 'Core unter 4: nie unfertig');
});

test('Alte Namen: bekannte bleiben, unbekannte per Core an eine Comp, sonst Comp ohne Schwerpunkt', () => {
  const { catalog, boards } = built();
  const n = catalog.comps.length;
  carryKeysV2(catalog, [
    { key: 'TA__A1', core: ['A1'] },
    { key: 'OLD__B1', core: ['B1', 'B2', 'B3'] },
    { key: 'GONE__Z1', core: ['Z1', 'Z2'], carries: ['Z1'], reroll: [], targetLevel: 8 },
  ]);
  assert.equal(catalog.comps.length, n + 1);
  assert.ok(catalog.comps.find(c => c.key === 'TB__B1').adopted.includes('OLD__B1'));
  const stub = catalog.comps.find(c => c.key === 'GONE__Z1');
  assert.deepEqual([stub.centroids, stub.games, stub.members], [[], 0, ['GONE__Z1']]);
  for (const b of boards) assert.notEqual(assignCatalogBoard(b.features, catalog, { rules: SMALL })?.key, 'GONE__Z1');
});

test('Pruefsumme: Fassung 2 haengt an Schwerpunkten und Spalten, Fassung 1 bleibt wie vor dem 12.12.', () => {
  const { catalog } = built();
  const h = catalogHash(catalog);
  const moved = JSON.parse(JSON.stringify(catalog));
  moved.comps[0].centroids[0][0][1] += 1;
  assert.notEqual(catalogHash(moved), h);
  const cols = JSON.parse(JSON.stringify(catalog));
  cols.model.columns[0] = 'u:ZZ';
  assert.notEqual(catalogHash(cols), h);
  assert.equal(catalogHash(JSON.parse(JSON.stringify(catalog))), h, 'gleich nach JSON');
  // Wert vom Code vor der Fassung 2 (git HEAD d65e3eca), gemessen 12.12.2026.
  const v1 = { version: 1, comps: [
    { key: 'T__a', core: ['b', 'a', 'c', 'd'], reroll: ['a'], carries: ['a'], targetLevel: 8, members: ['T__a', 'T__b'], adopted: ['X__y'], games: 10, label: 'T__b' },
    { key: 'U__e', core: ['e', 'f', 'g', 'h'], reroll: [], carries: ['e'], targetLevel: null, members: ['U__e'], adopted: [], games: 5 },
  ] };
  assert.equal(catalogHash(v1), '2694412532bbd92b');
});
