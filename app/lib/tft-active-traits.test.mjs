// Aktive Traits einer Comp (tft-active-traits.ts). Anlass 27.10.2026: der
// Hinweis „noch N für nächste Stufe“ sprang zum naechsthoeheren Style statt
// zur naechsten Schwelle — Elderwood 7 zeigte „noch 4“ statt „noch 2“, Riftbeast
// 7–9 und Inferno 5–6 gar nichts (15 von 122 Zustaenden in Set 18).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeActiveTraits } from './tft-active-traits.ts';

// Stufen wie Set 18 (Bundle-Styles 1/3/4/5/6), auf das Noetige gekuerzt.
const TIERS = {
  Elderwood: [[3, 1], [5, 3], [7, 5], [9, 5], [11, 6]],
  Riftbeast: [[3, 1], [5, 3], [7, 5], [10, 5]],
  Hunter: [[2, 1], [3, 3], [4, 3], [5, 5]],
};
const bundle = {
  champions: Object.fromEntries(
    Object.keys(TIERS).flatMap((name) =>
      Array.from({ length: 11 }, (_, i) => [`${name}${i}`, { name: `${name}${i}`, traits: [name] }]),
    ),
  ),
  traits: Object.fromEntries(
    Object.entries(TIERS).map(([name, tiers]) => [
      `T_${name}`,
      { name, icon: null, tiers: tiers.map(([minUnits, style]) => ({ minUnits, style })) },
    ]),
  ),
};
const units = (name, n) => Array.from({ length: n }, (_, i) => ({ characterId: `${name}${i}` }));
const hint = (name, n) => {
  const [t] = computeActiveTraits(units(name, n), '', bundle);
  return t.nextStyleMinUnits == null ? null : t.nextStyleMinUnits - t.count;
};

test('naechste Stufe = naechste Schwelle, auch bei gleichem Style', () => {
  assert.equal(hint('Elderwood', 7), 2);
  assert.equal(hint('Elderwood', 8), 1);
  assert.equal(hint('Elderwood', 9), 2);
  assert.equal(hint('Hunter', 3), 1);
});

test('letzte Schwelle gleichen Styles wird noch angezeigt, ganz oben nichts mehr', () => {
  assert.equal(hint('Riftbeast', 7), 3);
  assert.equal(hint('Riftbeast', 9), 1);
  assert.equal(hint('Riftbeast', 10), null);
  assert.equal(hint('Elderwood', 11), null);
});

test('Quest-Stufe nie aus der Unit-Zahl: 7–10 Heartsteel = Gold wie im Spiel (Riot 03.12.: 10.765 Bretter)', () => {
  const b = {
    champions: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`H${i}`, { name: `H${i}`, traits: ['Heart'] }])),
    traits: { T_Heart: { name: 'Heart', icon: null, tiers: [[1, 1], [3, 3], [5, 3], [7, 5], [7, 6, true]].map(([minUnits, style, quest]) => ({ minUnits, style, ...(quest ? { quest } : {}) })) } },
  };
  const at = (n) => computeActiveTraits(Array.from({ length: n }, (_, i) => ({ characterId: `H${i}` })), '', b)[0];
  for (const n of [7, 10]) {
    assert.equal(at(n).tier, 'gold', String(n));
    assert.equal(at(n).nextStyleMinUnits, null, `${n}: Quest-Stufe ist keine naechste Schwelle`);
  }
  assert.equal(at(5).nextStyleMinUnits, 7);
});

test('Stufe und Farbe bleiben am hoechsten erreichten Style', () => {
  const [e7] = computeActiveTraits(units('Elderwood', 7), '', bundle);
  assert.equal(e7.style, 5);
  assert.equal(e7.tier, 'gold');
  assert.equal(e7.minUnits, 7);
  const [e9] = computeActiveTraits(units('Elderwood', 9), '', bundle);
  assert.equal(e9.minUnits, 9);
  assert.equal(e9.tier, 'gold');
});

// K/DA (Set 19) zaehlt die Sternsumme seiner Units (Anlass 03.12.2026: die
// Comp-Seiten zeigten die Unit-Zahl). Echtes Set-19-Bundle.
import { readFileSync } from 'node:fs';
const B19 = JSON.parse(readFileSync(new URL('../../public/tft-assets-19.json', import.meta.url), 'utf8'));
const KDA = ['DA_Neeko19', 'DA_Gragas19', 'DA_Evelynn19', 'DA_Kaisa19', 'DA_Leona19'];
const kdaOf = (list) => list.find(t => t.apiName === 'DA_KDA19');

test('K/DA als Schluessel-Trait: Schwelle der Stufe aus dem Cluster-Key', () => {
  // @5 = fuenfte Stufe = 13 Sterne, egal wie viele Units.
  const t = kdaOf(computeActiveTraits(KDA.map(id => ({ characterId: id })), 'DA_KDA19@5_DA_Neeko19', B19));
  assert.equal(t.count, 13);
  assert.equal(t.minUnits, 13);
  assert.equal(t.nextStyleMinUnits, 15);
});

test('K/DA als Neben-Trait: Schaetzung 2★ je Unit, 3★ mit Abzeichen', () => {
  const units = KDA.map(id => ({ characterId: id, gamesWithUnit: 100, star3Games: id === 'DA_Neeko19' ? 80 : 5 }));
  const t = kdaOf(computeActiveTraits(units, 'DA_Other19@2_DA_Neeko19', B19));
  assert.equal(t.count, 3 + 4 * 2);
  assert.equal(t.minUnits, 10);
});

test('normaler Trait zaehlt weiter Units', () => {
  const units = KDA.map(id => ({ characterId: id, gamesWithUnit: 100, star3Games: 90 }));
  const list = computeActiveTraits(units, 'DA_KDA19@5_DA_Neeko19', B19);
  for (const t of list) if (t.apiName !== 'DA_KDA19') assert.ok(t.count <= KDA.length, t.apiName);
});
