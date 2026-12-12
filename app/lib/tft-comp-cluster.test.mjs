// Tests fuer Comps nach dem MetaTFT-Verfahren (app/lib/tft-comp-cluster.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLUSTER_RULES, boardFeatures, boardHash, buildClusterModel, assignBoard, compNames, compProfile, l1Dense,
} from './tft-comp-cluster.mjs';
import { heroBuildItemsFor } from './tft-hero-builds.mjs';

const f = (board, opts) => Object.fromEntries(boardFeatures(board, opts));

test('Stolperdraht: Gewichte der Fassung 2 sind MetaTFTs Werte (nur mit neuer Fassung aendern)', () => {
  assert.equal(CLUSTER_RULES.version, 2);
  assert.deepEqual({ ...CLUSTER_RULES.weights }, { unitItem: 1, unitStar: 0.5, traitUnit: 0.4, hero: 10 });
  assert.equal(CLUSTER_RULES.activeTraitsOnly, true);
  assert.equal(CLUSTER_RULES.buildMinLevel, 8);
});

test('Fingerabdruck: Items × 1 + Sterne × 0,5, aktive Traits × 0,4, Doppel-Units addieren', () => {
  const riot = {
    units: [
      { character_id: 'DA_Ziggs19', tier: 3, itemNames: ['A', 'B', 'C'] },
      { character_id: 'DA_Kobuko19', tier: 2, itemNames: [] },
      { character_id: 'DA_Kobuko19', tier: 1, itemNames: ['X'] },
      { character_id: 'DA_Arcanist19_Emblem', tier: 1, itemNames: [] },
    ],
    traits: [
      { name: 'DA_GlitterBomb19', num_units: 5, tier_current: 2 },
      { name: 'DA_Choreographer19', num_units: 1, tier_current: 0 },
      { name: 'DA_Ziggs19_UniqueTrait', num_units: 1, tier_current: 1 },
    ],
  };
  assert.deepEqual(f(riot), { 'u:DA_Ziggs19': 4.5, 'u:DA_Kobuko19': 1 + 1 + 0.5, 't:DA_GlitterBomb19': 2 });
  // Explorer-Zeile: andere Feldnamen, gleicher Abdruck
  const feed = {
    units: [{ characterId: 'DA_Ziggs19', tier: 3, items: ['A', 'B', 'C'] }, { characterId: 'DA_Kobuko19', tier: 2, items: [] }, { characterId: 'DA_Kobuko19', tier: 1, items: ['X'] }],
    traits: [{ name: 'DA_GlitterBomb19', num_units: 5, tier_current: 2 }, { name: 'DA_Choreographer19', num_units: 1, tier_current: 0 }],
  };
  assert.deepEqual(f(feed), f(riot));
  assert.deepEqual(boardFeatures({}), []);
});

test('Helden-Spalte: +10 bei ≥ 2 Listen-Items, hoechstens einmal, Diebeshandschuhe zaehlen nicht', () => {
  const heroLists = heroBuildItemsFor(19);
  const annie = (items) => ({ units: [{ character_id: 'DA_Annie19', tier: 2, itemNames: items }] });
  assert.equal(f(annie(['DA_JeweledGauntlet', 'DA_BlueBuff']), { heroLists })['h:DA_Annie19'], 10);
  assert.equal(f(annie(['DA_JeweledGauntlet_Radiant', 'DA_BlueBuff']), { heroLists })['h:DA_Annie19'], 10);
  assert.equal(f(annie(['DA_JeweledGauntlet']), { heroLists })['h:DA_Annie19'], undefined);
  assert.equal(f(annie(['DA_JeweledGauntlet', 'DA_BlueBuff', 'DA_ThiefsGloves']), { heroLists })['h:DA_Annie19'], undefined);
  const zwei = { units: [
    { character_id: 'DA_Annie19', tier: 2, itemNames: ['DA_JeweledGauntlet', 'DA_BlueBuff'] },
    { character_id: 'DA_Annie19', tier: 1, itemNames: ['DA_JeweledGauntlet', 'DA_BlueBuff'] },
  ] };
  assert.equal(f(zwei, { heroLists })['h:DA_Annie19'], 10, 'zwei Kopien: einmal +10');
});

// Synthetische Bretter: drei Spielweisen; Spielweise A kommt als fruehe
// (schwache) und spaete (starke) Form vor — sie muss EINE Comp werden.
function boardsFixture() {
  const out = [];
  let n = 0;
  const mk = (units, traits, level) => out.push({ key: `M${n++}`, level, features: boardFeatures({ units, traits }) });
  for (let i = 0; i < 400; i++) {
    const strong = i % 2 === 0;
    mk([
      { character_id: 'A1', tier: 3, itemNames: strong ? ['a', 'b', 'c'] : ['a'] },
      { character_id: 'A2', tier: strong ? 3 : 2, itemNames: strong ? ['a', 'b'] : [] },
      { character_id: 'A3', tier: 2, itemNames: [] },
      { character_id: 'A4', tier: 2, itemNames: [] },
      ...(strong ? [{ character_id: 'L5', tier: 1, itemNames: ['x'] }] : []),
    ], [{ name: 'TA', num_units: 4, tier_current: 2 }], strong ? 9 : 8);
    mk([
      { character_id: 'B1', tier: 2, itemNames: ['a', 'b', 'c'] },
      { character_id: 'B2', tier: 2, itemNames: [] },
      { character_id: 'B3', tier: 2, itemNames: [] },
      { character_id: 'B4', tier: 1, itemNames: [] },
    ], [{ name: 'TB', num_units: 4, tier_current: 2 }], 8);
    mk([
      { character_id: 'C1', tier: 2, itemNames: ['a', 'b', 'c'] },
      { character_id: 'C2', tier: 2, itemNames: ['d'] },
      { character_id: 'C3', tier: 2, itemNames: [] },
      { character_id: 'C4', tier: 2, itemNames: [] },
    ], [{ name: 'TC', num_units: 4, tier_current: 2 }], 9);
  }
  // Stufe < 8: baut nicht mit, wird aber zugeordnet
  mk([{ character_id: 'A1', tier: 2, itemNames: [] }, { character_id: 'A3', tier: 1, itemNames: [] }], [{ name: 'TA', num_units: 2, tier_current: 1 }], 5);
  return out;
}

const SMALL = { ...CLUSTER_RULES, merge: CLUSTER_RULES.merge, minShare: 0.05 };

test('Bau: drei Spielweisen, fruehe und spaete Form derselben Comp zusammengelegt', () => {
  const boards = boardsFixture();
  const model = buildClusterModel(boards, { rules: SMALL, k: 6, seeds: [1, 2] });
  const comps = new Map();
  for (const b of boards) {
    const ci = assignBoard(b.features, model, { rules: SMALL });
    const sig = b.features.find(([n]) => n.startsWith('t:'))?.[0];
    if (!comps.has(sig)) comps.set(sig, new Set());
    comps.get(sig).add(ci);
  }
  assert.equal(comps.get('t:TA').size, 1, 'TA stark/schwach/frueh in einer Comp');
  assert.equal(comps.get('t:TB').size, 1);
  assert.equal(comps.get('t:TC').size, 1);
  const ta = [...comps.get('t:TA')][0];
  assert.notEqual(ta, [...comps.get('t:TB')][0]);
  assert.notEqual(ta, [...comps.get('t:TC')][0]);
  const names = compNames(model, { rules: SMALL });
  assert.equal(new Set(names).size, names.length, 'Namen eindeutig');
  assert.ok(names[ta].startsWith('TA__A'), names[ta]);
});

test('Bau ist bestimmt: gleiche Eingabe, auch umsortiert → gleiches Modell', () => {
  const boards = boardsFixture();
  const a = buildClusterModel(boards, { rules: SMALL, k: 6, seeds: [1, 2] });
  const b = buildClusterModel([...boards].reverse(), { rules: SMALL, k: 6, seeds: [1, 2] });
  assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
  for (const c of a.comps) for (const cen of c.centroids) for (const [, v] of cen) assert.ok(Number.isInteger(v), 'Schwerpunkte ganzzahlig (× scale)');
});

test('Zuordnung: leeres Brett und fehlendes Modell → -1; duennes L1 = dichtes L1', () => {
  const boards = boardsFixture();
  const model = buildClusterModel(boards, { rules: SMALL, k: 6, seeds: [1] });
  assert.equal(assignBoard([], model), -1);
  assert.equal(assignBoard([['t:TA', 2]], model), -1, 'ohne Unit keine Comp');
  assert.equal(assignBoard(boards[0].features, null), -1);
  assert.equal(buildClusterModel([]).comps.length, 0);
  // duenn gegen dicht auf dem Profil der ersten Comp
  const prof = compProfile(model, 0, { rules: SMALL });
  const cols = model.columns;
  const dense = cols.map(c => prof.get(c) || 0);
  const x = Object.fromEntries(boards[3].features);
  const xd = cols.map(c => x[c] || 0);
  assert.ok(Math.abs(l1Dense(xd, dense) - cols.reduce((s, c, j) => s + Math.abs(xd[j] - dense[j]), 0)) < 1e-9);
});

test('Namen: Kollision mit vergebenen Schluesseln weicht auf die naechste Unit aus', () => {
  const model = { columns: ['t:T', 'u:U1', 'u:U2'], comps: [{ centroids: [[[0, 2000], [1, 4000], [2, 1000]]], size: 1 }] };
  assert.deepEqual(compNames(model, { taken: new Set() }), ['T__U1']);
  assert.deepEqual(compNames(model, { taken: new Set(['T__U1']) }), ['T__U2']);
  assert.equal(boardHash('x'), boardHash('x'));
  assert.notEqual(boardHash('x'), boardHash('y'));
});
