import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, assignAny, assignBoard, assignRest, carryKeys, isPerfect, perfectEvaluable, keyCarryOf, scaledMinGames, compClusterKey, aliasMap, mergedAliasMap, splitFamilyKey, familyOfCluster, catalogHash, isHeroComp, withHeroComps, foldHeroComps } from './tft-comp-catalog.mjs';

// Familie mit `games` Spielen; units: id → [Anwesenheit 0..1, 3★-Anteil 0..1].
const fam = (key, games, units, top4ByLevel) => ({
  fam: key,
  games,
  units: Object.fromEntries(Object.entries(units).map(([id, [p, s3 = 0]]) => [id, { g: Math.round(p * games), s3: Math.round(p * games * s3) }])),
  top4ByLevel,
});

const SPELL = fam('DA_18_Spellweaver__DA_18_Veigar', 15000, {
  DA_18_Veigar: [1, 0.99], DA_18_LeBlanc: [1, 0.7], DA_18_Ornn: [1, 0.93], DA_18_RekSai: [0.99, 0.9],
  DA_18_Alistar: [0.98, 0.63], DA_Fiddlesticks18: [0.99, 0.05], DA_18_Cassiopeia: [0.8, 0.1], DA_18_Lux: [0.3],
});
// Fruehausscheider-Familie: Core steckt komplett im Spellweaver-Core.
const BLACK = fam('DA_18_Blackthorn__DA_18_Veigar', 900, {
  DA_18_Veigar: [1, 0.4], DA_18_LeBlanc: [0.9], DA_18_Ornn: [0.85], DA_18_Alistar: [0.8], DA_18_Kennen: [0.4],
});
// Core aus nur einer Unit → keine eigene Comp.
const EZ = fam('DA_18_Executioner__DA_18_Ezreal', 17000, { DA_18_Ezreal: [1], DA_18_Azir: [0.5], DA_18_Soraka: [0.4] });
const FAST = fam('DA_18_Adaptor__DA_18_Aphelios', 20000, {
  DA_18_Aphelios: [1, 0.02], DA_18_Nidalee: [0.95], DA_18_Taric: [0.9], DA_18_Ivern: [0.85], DA_18_Kennen: [0.8], DA_18_Ezreal: [0.5],
}, { 8: 300, 9: 900, 10: 50 });

test('kleiner Core ergibt keine Comp, Teilmenge wird Mitglied', () => {
  const cat = buildCatalog([SPELL, BLACK, EZ, FAST]);
  const keys = cat.comps.map(c => c.key);
  assert.deepEqual(keys.sort(), ['DA_18_Adaptor__DA_18_Aphelios', 'DA_18_Spellweaver__DA_18_Veigar']);
  const spell = cat.comps.find(c => c.key === SPELL.fam);
  assert.deepEqual(spell.members, [SPELL.fam, BLACK.fam]);
  assert.equal(spell.games, 15900);
  assert.equal(aliasMap(cat).get(BLACK.fam), SPELL.fam);
  // Executioner·Ezreal: typisches Brett nur {Ezreal} → 1 Treffer, keine Comp.
  assert.equal(aliasMap(cat).has(EZ.fam), false);
});

test('Familien ohne Mitgliedschaft werden ueber ihr typisches Brett fest zugeordnet', () => {
  // Zu kleiner Core (unter 75 %), aber typisches Brett traegt 5 Spellweaver-Units.
  const LOOSE = fam('DA_18_Arcana__DA_18_LeBlanc', 150, {
    DA_18_LeBlanc: [0.7], DA_18_Veigar: [0.65], DA_18_Ornn: [0.6], DA_18_RekSai: [0.55], DA_18_Alistar: [0.5], DA_18_Lux: [0.3],
  });
  const cat = buildCatalog([SPELL, BLACK, EZ, FAST, LOOSE]);
  const spell = cat.comps.find(c => c.key === SPELL.fam);
  assert.deepEqual(spell.adopted, [LOOSE.fam]);
  assert.equal(aliasMap(cat).get(LOOSE.fam), SPELL.fam);
  assert.equal(aliasMap(cat).get(SPELL.fam), SPELL.fam);
});

test('Nachschlagen ueber zwei Patch-Kataloge: der neuere gewinnt', () => {
  const old = { version: 1, comps: [{ key: 'A__X', core: [], reroll: [], carries: [], targetLevel: null, members: ['A__X', 'B__Y'], adopted: [], games: 1 }] };
  const neu = { version: 1, comps: [{ key: 'C__Z', core: [], reroll: [], carries: [], targetLevel: null, members: ['C__Z', 'B__Y'], adopted: [], games: 1 }] };
  const m = mergedAliasMap([old, neu]);
  assert.equal(m.get('B__Y'), 'C__Z');
  assert.equal(m.get('A__X'), 'A__X');
});

test('Einfrieren: Obermenge eines eingefrorenen Cores wird Mitglied, keine neue Comp', () => {
  const prev = buildCatalog([SPELL, FAST]);
  const BIG = fam('DA_18_Arcana__DA_18_LeBlanc', 900, Object.fromEntries([
    ...Object.entries(SPELL.units).filter(([, x]) => x.g / SPELL.games >= 0.75).map(([id]) => [id, [0.95]]),
    ['DA_18_Lux', [0.9]],
  ]));
  const cat = buildCatalog([SPELL, FAST, BIG], { prev, freeze: true });
  assert.equal(cat.comps.some(c => c.key === BIG.fam), false);
  assert.ok(cat.comps.find(c => c.key === SPELL.fam).members.includes(BIG.fam));
});

test('Gleichstand bei Treffern und Anteil: Comp mit Carry auf dem Brett gewinnt vor der groesseren', () => {
  const A = { key: 'T__A', core: ['u1', 'u2', 'u3', 'u4'], reroll: [], carries: ['u1'], targetLevel: null, members: ['T__A'], adopted: [], games: 9000 };
  const B = { key: 'T__B', core: ['u5', 'u6', 'u7', 'u8'], reroll: [], carries: ['u5'], targetLevel: null, members: ['T__B'], adopted: [], games: 100 };
  const cat = { version: 1, comps: [A, B] };
  assert.equal(assignBoard(['u2', 'u3', 'u4', 'u5', 'u6', 'u7'], cat)?.key, 'T__B');
  assert.equal(assignBoard(['u1', 'u2', 'u3', 'u6', 'u7', 'u8'], cat)?.key, 'T__A');
  assert.equal(assignBoard(['u2', 'u3', 'u4', 'u6', 'u7', 'u8'], cat)?.key, 'T__A');
});

test('Zielstufe: liegen die zwei haeufigsten Stufen knapp beieinander, gilt die niedrigere', () => {
  const units = { a: [1], b: [1], c: [1], d: [1] };
  const near = buildCatalog([fam('T__a', 1000, units, { 8: 400, 9: 360, 7: 40 })], { isUnit: () => true });
  assert.equal(near.comps[0].targetLevel, 8);
  const near2 = buildCatalog([fam('T__a', 1000, units, { 8: 360, 9: 400, 7: 40 })], { isUnit: () => true });
  assert.equal(near2.comps[0].targetLevel, 8);
  const clear = buildCatalog([fam('T__a', 1000, units, { 8: 200, 9: 560, 7: 40 })], { isUnit: () => true });
  assert.equal(clear.comps[0].targetLevel, 9);
});

test('Namen bleiben ueber Kataloge, wenn die Kerne zu mindestens 70 % gleich sind', () => {
  const old = buildCatalog([SPELL, FAST]);
  // Neuer Patch: dieselbe Comp heisst klassisch anders (anderer Trait), Kern fast gleich.
  const SPELL2 = fam('DA_18_Arcana__DA_18_Veigar', 15000, Object.fromEntries(Object.entries(SPELL.units).map(([id, x]) => [id, [x.g / SPELL.games, x.s3 / Math.max(1, x.g)]])));
  const OTHER = fam('DA_18_Sniper__DA_18_Jhin', 800, { DA_18_Jhin: [1], DA_18_A: [0.9], DA_18_B: [0.9], DA_18_C: [0.8] });
  // Ohne die alte Familie im neuen Patch: kein fremder Trait im Namen.
  const plain = buildCatalog([SPELL2, OTHER], { names: old });
  assert.deepEqual(plain.comps.map(c => c.key).sort(), ['DA_18_Arcana__DA_18_Veigar', 'DA_18_Sniper__DA_18_Jhin']);
  // Steckt die alte Familie (als Teilmenge) in der neuen Comp, bleibt ihr Name.
  const cat = buildCatalog([SPELL2, OTHER, BLACK, { ...SPELL, games: 300 }], { names: old });
  const keys = cat.comps.map(c => c.key).sort();
  assert.deepEqual(keys, ['DA_18_Sniper__DA_18_Jhin', 'DA_18_Spellweaver__DA_18_Veigar']);
  assert.equal(aliasMap(cat).get(SPELL2.fam), SPELL.fam);
});

// Adress-Name (label, Plan 03.12.2026 Punkt 2): meistgespielte eigene Familie.
// Familie mit anderer Spielzahl, gleiche Anteile je Unit.
const scaled = (f, games) => ({
  ...f, games,
  units: Object.fromEntries(Object.entries(f.units).map(([id, x]) => [id, { g: Math.round((x.g / f.games) * games), s3: Math.round((x.s3 / f.games) * games) }])),
});

// Gleicher Trait, andere Carry, Core im Spellweaver-Core → Mitglied.
const LEB = fam('DA_18_Spellweaver__DA_18_LeBlanc', 900, {
  DA_18_LeBlanc: [1], DA_18_Veigar: [0.9], DA_18_Ornn: [0.9], DA_18_Alistar: [0.85], DA_18_Lux: [0.4],
});

test('label: meistgespielte eigene Familie mit dem Trait des Namens', () => {
  const cat = buildCatalog([SPELL, BLACK, LEB, FAST]);
  for (const c of cat.comps) assert.equal(c.label, c.key, 'Name ist selbst die meistgespielte Familie');
  // Mitglied mit gleichem Trait und mehr Spielen als die Namens-Familie → label wechselt auf sie.
  const big = buildCatalog([SPELL, BLACK, scaled(LEB, 30000), FAST]);
  const spell = big.comps.find(c => c.members.includes(LEB.fam));
  assert.equal(spell.key, SPELL.fam);
  assert.equal(spell.label, LEB.fam);
  assert.ok(aliasMap(big).get(spell.label) === spell.key, 'label loest auf dieselbe Comp auf');
  // Mitglied mit ANDEREM Trait bleibt aussen vor, auch mit mehr Spielen (Ueberschrift nennt den Trait des Namens).
  const other = buildCatalog([SPELL, scaled(BLACK, 30000), FAST]);
  const host = other.comps.find(c => c.members.includes(BLACK.fam));
  assert.equal(host.label, host.key);
});

test('label beim Einfrieren: bleibt ab der Haelfte der Spiele, wechselt bei klarem Vorsprung', () => {
  const prev = buildCatalog([SPELL, scaled(LEB, 30000), FAST]);
  const host = prev.comps.find(c => c.members.includes(LEB.fam)).key;
  assert.equal(prev.comps.find(c => c.key === host).label, LEB.fam);
  // Heute knapp vorn die Namens-Familie: altes label bleibt (16000 ≥ 0,5 × 17000).
  const near = buildCatalog([scaled(SPELL, 17000), scaled(LEB, 16000), FAST], { prev, freeze: true });
  assert.equal(near.comps.find(c => c.key === host).label, LEB.fam);
  // Klarer Vorsprung (900 < 0,5 × 15000): label wechselt.
  const clear = buildCatalog([SPELL, LEB, FAST], { prev, freeze: true });
  assert.equal(clear.comps.find(c => c.key === host).label, SPELL.fam);
  // Ohne Spiele im Fenster: frueheres label bleibt.
  const quiet = buildCatalog([FAST], { prev, freeze: true });
  assert.equal(quiet.comps.find(c => c.key === host).label, LEB.fam);
});

test('label: frueheres label, das keine eigene Familie mehr ist, wird ignoriert', () => {
  const prev = { version: 1, comps: buildCatalog([SPELL, FAST]).comps.map(c => ({ ...c, label: 'X__fremd' })) };
  const cat = buildCatalog([SPELL, FAST], { prev, freeze: true });
  for (const c of cat.comps) assert.equal(c.label, c.key);
});

test('Pruefsumme: ohne label wie bisher, label zaehlt mit', () => {
  const cat = buildCatalog([SPELL, FAST]);
  const bare = { ...cat, comps: cat.comps.map(({ label, ...c }) => c) };
  const other = { ...cat, comps: cat.comps.map((c, i) => (i === 0 ? { ...c, label: 'X__y' } : c)) };
  assert.notEqual(catalogHash(cat), catalogHash(bare));
  assert.notEqual(catalogHash(cat), catalogHash(other));
  // Katalog ohne label (vor 04.12.2026): Pruefsumme aus denselben Feldern wie vorher.
  assert.equal(catalogHash(bare), catalogHash({ ...bare, comps: bare.comps.map(c => ({ ...c, label: null })) }));
});

test('Pruefsumme haengt nicht an der Reihenfolge, wohl aber am Inhalt', () => {
  const cat = buildCatalog([SPELL, BLACK, FAST]);
  const shuffled = { ...cat, comps: [...cat.comps].reverse().map(c => ({ ...c, core: [...c.core].reverse() })) };
  assert.equal(catalogHash(cat), catalogHash(shuffled));
  const changed = { ...cat, comps: cat.comps.map((c, i) => (i === 0 ? { ...c, core: c.core.slice(1) } : c)) };
  assert.notEqual(catalogHash(cat), catalogHash(changed));
  assert.match(catalogHash(cat), /^[0-9a-f]{16}$/);
});

test('Familien unter 200 Spielen zaehlen nicht', () => {
  const cat = buildCatalog([fam('A__X', 199, { A1: [1], A2: [1], A3: [1], A4: [1] })], { isUnit: () => true });
  assert.equal(cat.comps.length, 0);
});

test('Reroll-Units = Core-Units mit 3★-Anteil ab 55 %; Zielstufe aus Top-4-Brettern', () => {
  const cat = buildCatalog([SPELL, FAST]);
  const spell = cat.comps.find(c => c.key === SPELL.fam);
  assert.deepEqual(spell.reroll.sort(), ['DA_18_Alistar', 'DA_18_LeBlanc', 'DA_18_Ornn', 'DA_18_RekSai', 'DA_18_Veigar']);
  const fast = cat.comps.find(c => c.key === FAST.fam);
  assert.deepEqual(fast.reroll, []);
  assert.equal(fast.targetLevel, 9);
});

test('Brett geht an die Comp mit den meisten Core-Treffern', () => {
  const cat = buildCatalog([SPELL, FAST]);
  // Fruehes Brett mit 4 von 7 Spellweaver-Units
  assert.equal(assignBoard(['DA_18_Veigar', 'DA_18_LeBlanc', 'DA_18_Ornn', 'DA_18_RekSai', 'DA_18_Kennen'], cat)?.key, SPELL.fam);
  // 3 von 7 sind weniger als die Haelfte des Cores
  assert.equal(assignBoard(['DA_18_Veigar', 'DA_18_LeBlanc', 'DA_18_Ornn', 'DA_18_Kennen'], cat), null);
  // 3 von 5 Aphelios-Units gegen 2 von 7 Spellweaver
  assert.equal(assignBoard(['DA_18_Aphelios', 'DA_18_Nidalee', 'DA_18_Taric', 'DA_18_Veigar', 'DA_18_LeBlanc'], cat)?.key, FAST.fam);
});

const restComp = (key, core, carries, games) => ({ key, core, reroll: [], carries, targetLevel: 8, members: [key], adopted: [], games });

test('Unfertiges Brett: meiste Core-Units, dann Carry, dann Spiele, dann Name', () => {
  const cat = { version: 1, comps: [
    restComp('T__a', ['a', 'b', 'c', 'd'], ['a'], 500),
    restComp('U__e', ['e', 'f', 'g', 'h'], ['e'], 900),
    restComp('V__b', ['b', 'i', 'j', 'k'], ['b'], 100),
  ] };
  const key = units => assignAny(units, cat)?.comp.key;
  assert.equal(assignBoard(['a', 'b'], cat), null, 'Katalog-Regel greift nicht');
  assert.equal(key(['a', 'b', 'e']), 'T__a', '2 Treffer vor 1');
  assert.equal(key(['b']), 'V__b', '1:1 — der Carry steht auf dem Brett');
  assert.equal(key(['d', 'h']), 'U__e', '1:1 ohne Carry — die meistgespielte');
  assert.deepEqual(assignAny(['a', 'b', 'e'], cat).rest, true);
  assert.equal(assignAny(['x', 'y'], cat), null, 'ohne Core-Treffer keine Comp');
  assert.equal(assignRest([], cat), null);
  assert.equal(assignAny(['a'], { version: 1, comps: [] }), null);
  const tie = { version: 1, comps: [restComp('Z__a', ['a', 'b', 'c', 'd'], ['b'], 5), restComp('A__a', ['a', 'e', 'f', 'g'], ['e'], 5)] };
  assert.equal(assignRest(['a'], tie).key, 'A__a');
  assert.equal(assignRest(['a'], { ...tie, comps: [...tie.comps].reverse() }).key, 'A__a', 'unabhaengig von der Reihenfolge');
});

test('Fertiges Brett geht immer ueber die Katalog-Regel', () => {
  const cat = { version: 1, comps: [restComp('T__a', ['a', 'b', 'c', 'd'], ['a'], 500), restComp('U__e', ['e', 'f', 'g', 'h'], ['e'], 900)] };
  for (const units of [['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'e'], ['e', 'f', 'g', 'h', 'a']]) {
    const want = assignBoard(units, cat);
    assert.ok(want);
    assert.deepEqual(assignAny(units, cat), { comp: want, rest: false });
  }
});

test('carryKeys: benutzte Namen fallen nie weg; zweimal anwenden aendert nichts', () => {
  const make = () => ({ version: 1, comps: [restComp('T__a', ['a', 'b', 'c', 'd'], ['a'], 500), restComp('U__e', ['e', 'f', 'g', 'h'], ['e'], 900)] });
  const used = [
    { key: 'U__e', core: ['zz'], reroll: [], carries: [], targetLevel: null },
    { key: 'S__a', core: ['a', 'b', 'c', 'q'], reroll: [], carries: ['a'], targetLevel: 8 },
    { key: 'Q__x', core: ['x', 'y', 'z', 'w'], reroll: ['x'], carries: ['x'], targetLevel: 7 },
    { key: 'Q__y', core: ['x', 'y', 'z', 'w'], reroll: [], carries: ['y'], targetLevel: 7 },
  ];
  const cat = carryKeys(make(), used);
  const alias = aliasMap(cat);
  assert.equal(alias.get('U__e'), 'U__e', 'bekannter Name bleibt');
  assert.equal(alias.get('S__a'), 'T__a');
  assert.equal(alias.get('Q__x'), 'Q__x');
  assert.equal(alias.get('Q__y'), 'Q__y', 'uebernommene Comps nehmen keine anderen auf');
  assert.deepEqual(cat.comps.find(c => c.key === 'Q__x'), { key: 'Q__x', core: ['x', 'y', 'z', 'w'], reroll: ['x'], carries: ['x'], targetLevel: 7, members: ['Q__x'], adopted: [], games: 0, label: 'Q__x' });
  assert.equal(catalogHash(carryKeys(structuredClone(cat), used)), catalogHash(cat));
  assert.equal(catalogHash(carryKeys(make(), [...used].reverse())), catalogHash(cat), 'unabhaengig von der Reihenfolge');
  assert.equal(catalogHash(carryKeys(make(), [])), catalogHash(make()));
});

test('Perfekt: Reroll braucht alle Reroll-Units auf 3★, sonst Zielstufe + Core + Carries 2★', () => {
  const cat = buildCatalog([SPELL, FAST]);
  const spell = cat.comps.find(c => c.key === SPELL.fam);
  const three = new Map(spell.reroll.map(id => [id, 3]));
  assert.equal(isPerfect(three, 6, spell), true);
  three.set('DA_18_Alistar', 2);
  assert.equal(isPerfect(three, 6, spell), false);
  const fast = cat.comps.find(c => c.key === FAST.fam);
  const board = new Map(fast.core.map(id => [id, 2]));
  assert.equal(isPerfect(board, 9, fast), true);
  assert.equal(isPerfect(board, 8, fast), false);
  board.set('DA_18_Aphelios', 1);
  assert.equal(isPerfect(board, 9, fast), false);
});

test('Einfrieren: vorhandene Comps bleiben, neue Familien kommen dazu', () => {
  const prev = buildCatalog([SPELL, FAST]);
  // Am naechsten Tag rutscht Cassiopeia unter 75 % — eingefroren bleibt der Core gleich.
  const spell2 = fam(SPELL.fam, 14000, { ...Object.fromEntries(Object.entries(SPELL.units).map(([id, x]) => [id, [x.g / SPELL.games]])), DA_18_Cassiopeia: [0.6] });
  const NEW = fam('DA_18_Sniper__DA_18_Jhin', 800, { DA_18_Jhin: [1], DA_18_A: [0.9], DA_18_B: [0.9], DA_18_C: [0.8] });
  const cat = buildCatalog([spell2, FAST, BLACK, NEW], { prev, freeze: true });
  const spell = cat.comps.find(c => c.key === SPELL.fam);
  assert.ok(spell.core.includes('DA_18_Cassiopeia'));
  assert.ok(spell.members.includes(BLACK.fam));
  assert.ok(cat.comps.some(c => c.key === NEW.fam));
  // Zielstufe darf nachgefuellt werden, wenn der Vortag keine hatte.
  assert.equal(prev.comps.find(c => c.key === SPELL.fam).targetLevel, null);
  const spell3 = fam(SPELL.fam, 14000, Object.fromEntries(Object.entries(SPELL.units).map(([id, x]) => [id, [x.g / SPELL.games]])), { 6: 900, 7: 100 });
  const cat3 = buildCatalog([spell3, FAST], { prev, freeze: true });
  assert.equal(cat3.comps.find(c => c.key === SPELL.fam).targetLevel, 6);
});

test('Schluessel nutzt Trait und Carry der Comp mit der Stufe auf diesem Brett', () => {
  const comp = { key: 'DA_FloraFatalis18__DA_18_Azir', core: [], reroll: [], carries: [], targetLevel: null, members: [], games: 0 };
  assert.equal(compClusterKey(comp, [{ name: 'DA_FloraFatalis18', tier_current: 2, style: 2 }, { name: 'DA_18_Executioner', tier_current: 3, style: 3 }]), 'DA_FloraFatalis18@2_DA_18_Azir');
  assert.equal(compClusterKey(comp, [{ name: 'DA_18_Executioner', tier_current: 3, style: 3 }]), 'DA_FloraFatalis18@0_DA_18_Azir');
  assert.deepEqual(splitFamilyKey('DA_18_Stargazer_Mountain__DA_18_Lulu'), ['DA_18_Stargazer_Mountain', 'DA_18_Lulu']);
  assert.equal(familyOfCluster('TFT17_Stargazer_Mountain@8_TFT17_Lulu*3#TFT17_Milio'), 'TFT17_Stargazer_Mountain__TFT17_Lulu');
  assert.equal(familyOfCluster('TFT17_SpaceGroove@3_TFT17_Samira~TwoTanky'), 'TFT17_SpaceGroove__TFT17_Samira');
  assert.equal(familyOfCluster('DA_18_Spellweaver__DA_18_Veigar'), 'DA_18_Spellweaver__DA_18_Veigar');
});

test('Anlauftage: Mindestspiele skaliert mit der Datenmenge, 60 bis 200', () => {
  assert.equal(scaledMinGames(1_000_000), 200);
  assert.equal(scaledMinGames(5_000_000), 200);
  assert.equal(scaledMinGames(450_000), 90);
  assert.equal(scaledMinGames(100_000), 60);
  assert.equal(scaledMinGames(0), 60);
  const f = fam('A__X', 120, { A1: [1], A2: [1], A3: [1], A4: [1] });
  assert.equal(buildCatalog([f], { isUnit: () => true }).comps.length, 0);
  assert.equal(buildCatalog([f], { isUnit: () => true, minGames: 90 }).comps.length, 1);
});

test('Einfrieren: Zielstufe kommt aus der meistgespielten Mitglieds-Familie, wenn der Name keine hat', () => {
  const units = { a: [1], b: [1], c: [1], d: [1] };
  const prev = { version: 1, comps: [{ key: 'T__a', core: ['a', 'b', 'c', 'd'], reroll: [], carries: ['a'], targetLevel: null, members: ['T__a', 'U__a', 'V__a'], adopted: [], games: 1 }] };
  // Die Namens-Familie fehlt am Tag, die Mitglieder haben Top-4 je Stufe.
  const cat = buildCatalog([fam('U__a', 600, units, { 8: 500 }), fam('V__a', 900, units, { 9: 800 })], { isUnit: () => true, prev, freeze: true });
  assert.equal(cat.comps[0].targetLevel, 9);
});

test('Perfekt nur bewertbar mit Reroll-Satz oder Zielstufe; Carry im Namen', () => {
  const base = { key: 'DA_18_Adaptor__DA_18_Aphelios', core: ['a'], reroll: [], carries: [], targetLevel: null, members: [], adopted: [], games: 0 };
  assert.equal(perfectEvaluable(base), false);
  assert.equal(perfectEvaluable({ ...base, targetLevel: 8 }), true);
  assert.equal(perfectEvaluable({ ...base, reroll: ['a'] }), true);
  assert.equal(perfectEvaluable(null), false);
  assert.equal(keyCarryOf(base), 'DA_18_Aphelios');
});

// ---------- Helden-Comps (User 06.12.2026) ----------

const hc = (key, core, extra = {}) => ({ key, core, reroll: [], carries: [core[0]], targetLevel: 8, members: [key], adopted: [], games: 100, ...extra });

test('Helden-Comps: je Trait und Held eine, Familien gehoeren nur ihr, nie per Units zugeordnet', () => {
  const cat = { version: 1, comps: [
    hc('Ion__MF', ['MF', 'Jinx', 'Gwen', 'Annie'], { members: ['Ion__MF', 'Ion__Annie', 'Front__Annie'], games: 900 }),
    hc('Jug__Kayle', ['Kayle', 'Yuumi', 'Karthus', 'Mel'], { games: 500 }),
  ] };
  withHeroComps(cat, ['Annie', 'Olaf']);
  const keys = cat.comps.map(c => c.key);
  // Ion/Jug je Held + Front__Annie (stand als Familie in einer Comp).
  assert.deepEqual(keys.slice().sort(), ['Front__Annie', 'Ion__Annie', 'Ion__MF', 'Ion__Olaf', 'Jug__Annie', 'Jug__Kayle', 'Jug__Olaf']);
  assert.deepEqual(cat.comps.find(c => c.key === 'Ion__MF').members, ['Ion__MF']);
  const alias = aliasMap(cat);
  assert.equal(alias.get('Ion__Annie'), 'Ion__Annie');
  assert.equal(alias.get('Front__Annie'), 'Front__Annie');
  assert.ok(isHeroComp(cat.comps.find(c => c.key === 'Jug__Olaf')));
  assert.equal(isHeroComp(cat.comps.find(c => c.key === 'Ion__MF')), false);
  // Ein Brett nur mit Annie landet nie in einer Helden-Comp (Rest-Regel: Gast-Comp).
  assert.equal(assignAny(['Annie'], cat).comp.key, 'Ion__MF');
  assert.equal(assignAny(['MF', 'Jinx', 'Gwen', 'Annie'], cat).comp.key, 'Ion__MF');
  // Zweiter Aufruf aendert nichts.
  const h = catalogHash(cat);
  assert.equal(catalogHash(withHeroComps(cat, ['Annie', 'Olaf'])), h);
  // Ohne Helden: unveraendert.
  const plain = { version: 1, comps: [hc('Ion__MF', ['MF', 'Jinx', 'Gwen', 'Annie'])] };
  const before = catalogHash(plain);
  assert.equal(catalogHash(withHeroComps(plain, [])), before);
});

test('Helden-Comps: Comp mit Helden-Namen — label nach Nicht-Held wird Name, sonst wird sie die Helden-Comp', () => {
  const cat = { version: 1, comps: [
    // Heartsteel: label nach Ezreal → heisst Heartsteel__Ezreal, Helden-Comp neu.
    hc('HS__Sett', ['Sett', 'Ezreal', 'Ahri', 'Gnar'], { members: ['HS__Sett', 'HS__Ezreal'], label: 'HS__Ezreal', games: 800 }),
    // Juggernaut: label ist der Held → Helden-Comp, die uebrigen Familien gehen an Jug__Kayle.
    hc('Jug__Olaf', ['Olaf', 'Kayle', 'Yuumi', 'Karthus'], { members: ['Jug__Olaf', 'Jug__Karthus'], label: 'Jug__Olaf', games: 600 }),
    hc('Jug__Kayle', ['Kayle', 'Yuumi', 'Karthus', 'Mel'], { games: 500 }),
  ] };
  withHeroComps(cat, ['Sett', 'Olaf']);
  const by = new Map(cat.comps.map(c => [c.key, c]));
  assert.ok(by.has('HS__Ezreal') && !isHeroComp(by.get('HS__Ezreal')));
  assert.deepEqual(by.get('HS__Ezreal').members, ['HS__Ezreal']);
  assert.ok(isHeroComp(by.get('HS__Sett')));
  assert.ok(isHeroComp(by.get('Jug__Olaf')));
  assert.equal(by.get('Jug__Olaf').label, 'Jug__Olaf');
  assert.deepEqual(by.get('Jug__Olaf').members, ['Jug__Olaf']);
  assert.ok(by.get('Jug__Kayle').adopted.includes('Jug__Karthus'));
  const alias = aliasMap(cat);
  assert.equal(alias.get('Jug__Karthus'), 'Jug__Kayle');
  assert.equal(alias.get('HS__Sett'), 'HS__Sett');
  // Bretter des alten Olaf-Cores gehen jetzt an Jug__Kayle.
  assert.equal(assignAny(['Olaf', 'Kayle', 'Yuumi', 'Karthus'], cat).comp.key, 'Jug__Kayle');
});

test('Helden-Comps: Einfrieren nimmt sie mit, neue Familien werden nie ihr Mitglied', () => {
  const prev = withHeroComps({ version: 1, comps: [hc('Ion__MF', ['MF', 'Jinx', 'Gwen', 'Annie'])] }, ['Annie']);
  const units = { MF: [1], Jinx: [1], Gwen: [1], Annie: [1], Lux: [1] };
  // Neue Familie mit Annie im Core, Trait ohne Comp: darf nicht in Ion__Annie landen.
  const cat = buildCatalog([fam('Glit__Lux', 400, units)], { isUnit: () => true, prev, freeze: true });
  const alias = aliasMap(cat);
  assert.notEqual(alias.get('Glit__Lux'), 'Ion__Annie');
  assert.ok(cat.comps.some(c => c.key === 'Ion__Annie' && isHeroComp(c)));
});

test('Helden-Comps: Notschalter legt sie in eine Comp ihres Traits zurueck', () => {
  const cat = withHeroComps({ version: 1, comps: [
    hc('Ion__MF', ['MF', 'Jinx', 'Gwen', 'Annie'], { games: 900 }),
    hc('Ion__Zeri', ['Zeri', 'Jinx', 'Gwen', 'Lux'], { games: 950 }),
  ] }, ['Annie', 'Olaf']);
  const comps = new Map(cat.comps.map(c => [c.key, c]));
  const lookup = foldHeroComps(aliasMap(cat), comps);
  assert.equal(lookup.get('Ion__Annie'), 'Ion__MF', 'Annie steht im Core von Ion__MF');
  assert.equal(lookup.get('Ion__Olaf'), 'Ion__Zeri', 'sonst die meistgespielte des Traits');
  assert.equal([...comps.values()].filter(isHeroComp).length, 0);
});

// Set-Start ohne Daten (Probe, 10.12.2026): leerer Katalog statt Platzhalter.
test('Set-Start: leerer Katalog, keine Zuordnung', () => {
  const cat = buildCatalog([]);
  assert.deepEqual(cat.comps, []);
  assert.equal(assignAny(['DA_Ezreal19', 'DA_Azir19'], cat), null);
  assert.equal(assignAny(new Set(), cat), null);
});
