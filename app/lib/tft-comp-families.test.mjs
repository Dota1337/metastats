import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachPatchDeltas, topFamilyKeys, visibleFamilies, currentSetFamilies, TOP_FAMILY_LIMIT, buildCompFamilies, leanCompRow,
  familyShowsUnit, SHOWN_BOARD_UNITS, itemListFamilies, ITEM_COMP_LIMIT, ITEM_COMP_MIN_COPIES, compareFamilies,
  familyLinkKey, compLinkKey, listFamilyTargets, markNameSuffixes, familyRowsFor,
  chipsFromParams, chipsToQuery, knownChips, compSearchOptions,
} from './tft-comp-families.ts';
import { compTraitFamilyKey } from './tft-cluster.ts';
import { buildPatchDeltaIndex } from './tft-patch-delta.ts';

const fam = (key, games, extra = {}) => ({
  familyKey: key, trait: 'DA_Trait', carry: 'DA_Carry', carries: [], tanks: [],
  totalGames: games, variants: [], ...extra,
});

// Δ „vs Vorpatch": Cluster-Zeilen beider Patches, Schluessel wie die Liste.
const K1 = 'DA_Trait@6_DA_Carry';
const K2 = 'DA_Trait@8_DA_Carry';
const K3 = 'DA_Other@4_DA_X';
const deltaIndex = (current, previous) => buildPatchDeltaIndex('comp', { patch: '18.4', prev: '18.3' },
  { hasData: true, currentPatch: '18.4', previousPatch: '18.3', current, previous });
const famOf = (k, extra = {}) => fam(compTraitFamilyKey(k), 0, { mainComp: { slug: k }, ...extra });

test('attachPatchDeltas: Familie summiert alle ihre Cluster beider Patches', () => {
  const idx = deltaIndex(
    [{ k: K1, g: 300, a: 4.0 }, { k: K2, g: 100, a: 3.0 }],
    [{ k: K1, g: 200, a: 4.5 }, { k: K2, g: 200, a: 4.0 }],
  );
  const [f] = attachPatchDeltas([famOf(K1, { variants: [{ slug: K1, _clusterKeys: [K1] }, { slug: K2 }] })], idx, false);
  // jetzt (1200+300)/400 = 3,75; vorher (900+800)/400 = 4,25
  assert.ok(Math.abs(f.delta.deltaAvgPlace - -0.5) < 1e-9);
  assert.equal(f.mainComp.delta, f.delta);
  assert.ok(Math.abs(f.variants[0].delta.deltaAvgPlace - -0.5) < 1e-9);
  assert.equal(f.variants[1].delta.deltaAvgPlace, null, 'K2 jetzt unter der Mindestmenge');
});

test('attachPatchDeltas: zusammengelegte Familien zaehlen mit, fremde nicht', () => {
  const idx = deltaIndex(
    [{ k: K1, g: 200, a: 4.0 }, { k: K3, g: 200, a: 2.0 }],
    [{ k: K1, g: 200, a: 4.0 }, { k: K3, g: 200, a: 4.0 }],
  );
  const solo = attachPatchDeltas([famOf(K1)], idx, false)[0];
  assert.equal(solo.delta.deltaAvgPlace, 0);
  const merged = attachPatchDeltas([famOf(K1, { memberKeys: [compTraitFamilyKey(K1), compTraitFamilyKey(K3)] })], idx, false)[0];
  assert.equal(merged.delta.deltaAvgPlace, -1);
  // Beide Seiten je Katalog-Comp gezaehlt: nur die Comp selbst, keine Mitglieder.
  const catIdx = buildPatchDeltaIndex('comp', { patch: '18.4', prev: '18.3' }, {
    hasData: true, currentPatch: '18.4', previousPatch: '18.3', assign: 'catalog',
    current: [{ k: K1, g: 200, a: 4.0 }, { k: K3, g: 200, a: 2.0 }],
    previous: [{ k: K1, g: 200, a: 4.0 }, { k: K3, g: 200, a: 4.0 }],
  });
  assert.equal(catIdx.assign, 'catalog');
  const cat = attachPatchDeltas([famOf(K1, { memberKeys: [compTraitFamilyKey(K1), compTraitFamilyKey(K3)] })], catIdx, false)[0];
  assert.equal(cat.delta.deltaAvgPlace, 0);
});

test('attachPatchDeltas: ohne Daten kein erfundener Pfeil, Sortierung nach Δ mit Luecken hinten', () => {
  const fams = [famOf(K3, { weightedAvgPlacement: 4.1 }), famOf(K1, { weightedAvgPlacement: 4.0 })];
  assert.equal(attachPatchDeltas(fams, null, true), fams);
  const idx = deltaIndex([{ k: K1, g: 200, a: 4.0 }], [{ k: K1, g: 200, a: 4.2 }]);
  const out = attachPatchDeltas(fams, idx, true);
  assert.deepEqual(out.map(f => f.mainComp.slug), [K1, K3]);
  assert.equal(out[1].delta, null);
  assert.equal(fams[1].delta, undefined, 'Eingabe bleibt unveraendert');
});

test('topFamilyKeys waehlt nach Spielen, nicht nach Reihenfolge', () => {
  const fams = Array.from({ length: TOP_FAMILY_LIMIT + 5 }, (_, i) => fam(`f${i}`, i));
  const keys = topFamilyKeys(fams);
  assert.equal(keys.size, TOP_FAMILY_LIMIT);
  assert.ok(keys.has(`f${TOP_FAMILY_LIMIT + 4}`) && !keys.has('f0'));
  assert.equal(topFamilyKeys(fams.slice(0, TOP_FAMILY_LIMIT)), null);
});

test('topFamilyKeys: Gleichstand auf Platz 40/41 haengt nicht an der Eingangsreihenfolge', () => {
  // 39 klar vorne, dann 3 Familien mit gleichen Spielen um 1 Platz.
  const fams = [
    ...Array.from({ length: TOP_FAMILY_LIMIT - 1 }, (_, i) => fam(`top${String(i).padStart(2, '0')}`, 1000 + i)),
    fam('tie_c', 10), fam('tie_a', 10), fam('tie_b', 10),
  ];
  const a = [...topFamilyKeys(fams)].sort();
  const b = [...topFamilyKeys([...fams].reverse())].sort();
  assert.deepEqual(a, b);
  assert.ok(a.includes('tie_a') && !a.includes('tie_b') && !a.includes('tie_c'));
});

test('leanCompRow: laesst Mitspiel-Anteil und altes Trend-Feld weg', () => {
  const row = {
    slug: 'DA_Trait@6_DA_Carry', clusterKey: 'DA_Trait@6_DA_Carry', games: 100,
    typicalUnits: [{ characterId: 'DA_Carry', count: 90, cooccurrence: { DA_X: 0.5 } }],
    velocity: { deltaAvgPlace: -0.12, gamesNow: 80, gamesPrev: 70, avgPlaceNow: 3.9, isNew: false },
  };
  const lean = leanCompRow(row);
  assert.equal('velocity' in lean, false);
  assert.equal('cooccurrence' in lean.typicalUnits[0], false);
  assert.equal(lean.games, 100);
  assert.equal(row.typicalUnits[0].cooccurrence.DA_X, 0.5, 'Eingabe bleibt unveraendert');
  assert.equal(row.velocity.gamesPrev, 70, 'Eingabe bleibt unveraendert');
});

test('visibleFamilies: ohne Suche Top-Schnitt in Eingangsreihenfolge, Suche hebt ihn auf', () => {
  const assets = { traits: { DA_Trait: { name: 'Stargazer' } }, champions: { DA_Carry: { name: 'Lulu' }, DA_X: { name: 'Soraka' } } };
  const fams = [fam('c', 5), fam('a', 50), fam('b', 1, { carries: ['DA_X'] })];
  assert.deepEqual(visibleFamilies(fams, new Set(['a', 'c']), '', assets).map(f => f.familyKey), ['c', 'a']);
  assert.deepEqual(visibleFamilies(fams, new Set(['a']), 'soraka', assets).map(f => f.familyKey), ['b']);
});

test('visibleFamilies: Suche findet Unit auf dem gezeigten Brett und Helden-Augment, Namens-Treffer zuerst', () => {
  const assets = {
    set: 19, items: {},
    traits: { DA_Trait: { name: 'Stargazer' } },
    champions: { DA_Carry: { name: 'Lulu' }, DA_Annie19: { name: 'Annie' }, DA_X: { name: 'Soraka' } },
    augments: { DA_Annie19_HeroAugment: { name: "Tibbers! I Can't See the Stage", icon: 'x', tier: 1, i18n: { de: { name: 'Tibbers! Ich kann die Bühne nicht sehen', desc: '' } } } },
  };
  const heroBoard = {
    clusterKey: 'DA_Trait@2_DA_Annie19', games: 100,
    typicalUnits: [{ characterId: 'DA_Annie19', count: 100, gamesWithUnit: 100, carryItemGamesAll: 90,
      topItems: [{ apiName: 'DA_InfinityEdge', count: 90 }, { apiName: 'DA_JeweledGauntlet', count: 80 }, { apiName: 'DA_GuinsoosRageblade', count: 70 }] }],
  };
  const fams = [
    fam('b', 50, { mainComp: { clusterKey: 'k1', typicalUnits: [{ characterId: 'DA_Annie19', count: 5 }] } }),
    fam('h', 30, { mainComp: { clusterKey: 'k2', typicalUnits: [{ characterId: 'DA_Carry', count: 9 }] }, variants: [{ clusterKey: 'k2' }, heroBoard] }),
    fam('n', 10, { carries: ['DA_Annie19'], mainComp: { clusterKey: 'k3', typicalUnits: [] } }),
    fam('z', 1, { trait: 'DA_Other', mainComp: { clusterKey: 'k4', typicalUnits: [{ characterId: 'DA_X', count: 1 }] } }),
  ];
  const keys = (q, lang) => visibleFamilies(fams, new Set(['z']), q, assets, lang).map(f => f.familyKey);
  // Name (Carry Annie) vor Brett (b) und Abzeichen (h, Kennung DA_Annie19_HeroAugment).
  assert.deepEqual(keys('annie'), ['n', 'b', 'h']);
  // Augment-Name: nur die Familie, deren Zeile das Abzeichen zeigt — b hat Annie ohne Items.
  assert.deepEqual(keys('tibbers'), ['h']);
  assert.deepEqual(keys('bühne', 'de'), ['h']);
  assert.deepEqual(keys('soraka'), ['z']);
});

test('visibleFamilies: Kaertchen — alle muessen passen, genannter Carry zuerst, Freitext zusaetzlich', () => {
  const assets = {
    set: 19, items: {}, augments: {},
    traits: { DA_Trait: { name: 'Stargazer' }, DA_Other: { name: 'Ionic Spark' } },
    champions: { DA_Carry: { name: 'Lulu' }, DA_Annie19: { name: 'Annie' }, DA_Gwen19: { name: 'Gwen' }, DA_X: { name: 'Soraka' } },
  };
  const board = (...ids) => ({ clusterKey: 'k', typicalUnits: ids.map((id, i) => ({ characterId: id, count: 10 - i })) });
  const fams = [
    fam('b', 50, { mainComp: board('DA_Carry', 'DA_Annie19') }),
    fam('g', 40, { trait: 'DA_Other', mainComp: board('DA_Annie19', 'DA_Gwen19') }),
    fam('n', 10, { carries: ['DA_Annie19'], mainComp: board('DA_Gwen19') }),
    fam('z', 1, { trait: 'DA_Other', mainComp: board('DA_X') }),
  ];
  const keys = (q, chips) => visibleFamilies(fams, new Set(['z']), q, assets, 'en', chips).map(f => f.familyKey);
  const unit = id => ({ kind: 'unit', id });
  // Annie: genannter Carry (n) vor Brett-Treffern in Eingangsreihenfolge; ohne Kaertchen der Top-Schnitt.
  assert.deepEqual(keys('', [unit('DA_Annie19')]), ['n', 'b', 'g']);
  // UND: Annie + Gwen nur, wo beide stehen.
  assert.deepEqual(keys('', [unit('DA_Annie19'), unit('DA_Gwen19')]), ['n', 'g']);
  // Trait-Kaertchen: Trait der Comp.
  assert.deepEqual(keys('', [{ kind: 'trait', id: 'DA_Other' }]), ['g', 'z']);
  assert.deepEqual(keys('', [unit('DA_Annie19'), { kind: 'trait', id: 'DA_Other' }]), ['g']);
  // Freitext dazu: nur, was auch zum Text passt (Gwen steht nur auf den Brettern → Eingangsreihenfolge).
  assert.deepEqual(keys('gwen', [unit('DA_Annie19')]), ['g', 'n']);
  // Leer: unveraendert, auch dasselbe Array-Ergebnis wie ohne Parameter.
  assert.deepEqual(keys('', []), ['z']);
  assert.deepEqual(visibleFamilies(fams, new Set(['z']), '', assets).map(f => f.familyKey), ['z']);
});

test('Kaertchen in der Adresse: lesen, schreiben, fremde Zeichen und Doppel verwerfen', () => {
  const sp = new URLSearchParams('units=DA_Annie19,DA_Gwen19,DA_Annie19,<x>&traits=DA_IonicSpark19&patch=current');
  const chips = chipsFromParams(sp);
  assert.deepEqual(chips, [{ kind: 'unit', id: 'DA_Annie19' }, { kind: 'unit', id: 'DA_Gwen19' }, { kind: 'trait', id: 'DA_IonicSpark19' }]);
  assert.equal(chipsToQuery(chips), '&units=DA_Annie19,DA_Gwen19&traits=DA_IonicSpark19');
  assert.equal(chipsToQuery([]), '');
  assert.deepEqual(chipsFromParams(new URLSearchParams('')), []);
  const assets = { champions: { DA_Annie19: {} }, traits: {} };
  assert.deepEqual(knownChips(chips, assets), [{ kind: 'unit', id: 'DA_Annie19' }]);
  assert.deepEqual(knownChips(chips, null), []);
});

test('compSearchOptions: Units der Bretter und Traits der Comps, die das Bundle kennt', () => {
  const assets = { traits: { DA_T: {} }, champions: { DA_A: {}, DA_B: {} } };
  const fams = [fam('a', 1, { trait: 'DA_T', variants: [{ typicalUnits: [{ characterId: 'DA_B' }, { characterId: 'DA_Unknown' }] }, { typicalUnits: [{ characterId: 'DA_A' }] }] }),
    fam('b', 1, { trait: 'DA_Gone', variants: [] })];
  assert.deepEqual(compSearchOptions(fams, assets), { units: ['DA_A', 'DA_B'], traits: ['DA_T'] });
  assert.deepEqual(compSearchOptions(fams, null), { units: [], traits: [] });
});

test('markNameSuffixes: gleiche Namen bekommen den Key-Carry, wer ihn schon im Namen hat bleibt', () => {
  const f = (key, trait, carry, carries) => fam(key, 1, { trait, carry, carries, mainComp: { clusterKey: `${trait}@4_${carry}` } });
  const fams = [
    f('a', 'DA_Ionic', 'DA_MF', ['DA_Jinx', 'DA_Gwen']),
    f('b', 'DA_Ionic', 'DA_Zeri', ['DA_Jinx', 'DA_Gwen']),
    f('c', 'DA_Choreo', 'DA_Mel', ['DA_Ahri', 'DA_Mel']),
    f('d', 'DA_Choreo', 'DA_Smeech', ['DA_Ahri', 'DA_Mel']),
    f('e', 'DA_Choreo', 'DA_Ahri', ['DA_Ahri']),
    f('g', 'DA_Two', 'DA_A', ['DA_A', 'DA_B']),
    f('h', 'DA_Two', 'DA_B', ['DA_A', 'DA_B']),
  ];
  markNameSuffixes(fams, [], null);
  assert.deepEqual(fams.map(x => x.nameSuffix ?? null), ['DA_MF', 'DA_Zeri', null, 'DA_Smeech', null, 'DA_A', 'DA_B']);
  // Zeilen mit Zusatz (Teilliste): der gilt, auch ohne die gleichnamige andere Familie.
  const solo = [f(compTraitFamilyKey('DA_Ionic@4_DA_MF'), 'DA_Ionic', 'DA_MF', ['DA_Jinx', 'DA_Gwen'])];
  markNameSuffixes(solo, [{ slug: 'DA_Ionic@4_DA_MF', nameSuffix: 'DA_MF' }], null);
  assert.equal(solo[0].nameSuffix, 'DA_MF');
});

test('familyRowsFor: Teilliste traegt den ueber alle Zeilen gerechneten Namens-Zusatz', () => {
  const row = (trait, carry, games) => ({ slug: `${trait}@4_${carry}`, clusterKey: `${trait}@4_${carry}`, games });
  const rows = [row('DA_Ionic', 'DA_MF', 900), row('DA_Ionic', 'DA_Zeri', 50), row('DA_Other', 'DA_X', 500)];
  // Ansicht: Familien je Zeile, gleiche genannte Carries, nur die zwei groessten gezeigt.
  const view = list => {
    const fams = list.map(r => fam(compTraitFamilyKey(r.slug), r.games, {
      trait: r.slug.split('@')[0], carry: r.slug.split('_').slice(-2).join('_'), carries: ['DA_Jinx'],
      mainComp: { slug: r.slug, clusterKey: r.slug, games: r.games }, variants: [],
    }));
    markNameSuffixes(fams, list, null);
    return fams.sort((x, y) => y.totalGames - x.totalGames).slice(0, 2);
  };
  const subset = familyRowsFor(rows, view);
  assert.deepEqual(subset.map(r => [r.slug, r.nameSuffix]), [['DA_Ionic@4_DA_MF', 'DA_MF'], ['DA_Other@4_DA_X', null]]);
  assert.equal(view(subset)[0].nameSuffix, 'DA_MF');
});

test('currentSetFamilies behaelt nur Traits aus dem aktuellen Bundle', () => {
  const assets = { traits: { DA_Trait: {} }, champions: {} };
  const out = currentSetFamilies([fam('a', 1), fam('b', 1, { trait: 'TFT17_Old' })], assets);
  assert.deepEqual(out.map(f => f.familyKey), ['a']);
});

test('Core/Flex: zusammengelegte Variante zaehlt alle Gruppenzeilen, Hauptzeile ihr gezeigtes Board', () => {
  const units = (o) => Object.entries(o).map(([characterId, g]) => ({ characterId, count: g, gamesWithUnit: g }));
  const row = (slug, games, u) => ({ slug, clusterKey: slug, games, avgPlacement: 4, top4Rate: 0.5, top1Rate: 0.1, pickRate: 0.01, typicalUnits: units(u) });
  // T@8 und T@9 haben dieselben Units -> eine Variante mit 160 Spielen.
  // B: 60 + 60 von 160 = 75 % -> Core (nur der Anker: 60/100 bzw. 60/160 -> Flex)
  // A: 90 + 20 von 160 = 69 % -> Flex (nur der Anker: 90/100 -> Core)
  const rows = [
    row('DA_T@8_DA_C', 100, { DA_C: 100, A: 90, B: 60 }),
    row('DA_T@9_DA_C', 60, { DA_C: 60, A: 20, B: 60 }),
    row('DA_T@7_DA_C', 40, { DA_C: 40, D: 40 }),
  ];
  const [f] = buildCompFamilies(rows, 'games', null);
  const merged = f.variants.find(v => v._mergedFromBuilds);
  assert.equal(merged.games, 160);
  assert.deepEqual(merged.coreFlex, { DA_C: 'core', A: 'flex', B: 'core' });
  const single = f.variants.find(v => !v._mergedFromBuilds);
  assert.deepEqual(single.coreFlex, { DA_C: 'core', D: 'core' });
  // Hauptzeile = gezeigtes Board (hier die zusammengelegte Gruppe mit den
  // meisten Spielen), nicht die Familie (dort waeren A, B und D Flex).
  assert.equal(f.totalGames, 200);
  assert.equal(f.mainComp._mergedFromBuilds?.length, 2);
  assert.deepEqual(f.mainComp.coreFlex, { DA_C: 'core', A: 'flex', B: 'core' });
});

test('familyShowsUnit: nur die meistgespielten Units des gezeigten Bretts zaehlen', () => {
  const units = Array.from({ length: 11 }, (_, i) => ({ characterId: 'U' + i, count: 100 - i }));
  const fam = { mainComp: { typicalUnits: units.slice().reverse() } };
  assert.equal(familyShowsUnit(fam, 'U0'), true);
  assert.equal(familyShowsUnit(fam, 'U' + (SHOWN_BOARD_UNITS - 1)), true);
  assert.equal(familyShowsUnit(fam, 'U' + SHOWN_BOARD_UNITS), false);
  assert.equal(familyShowsUnit({ mainComp: {} }, 'U0'), false);
});

// Item-Detailseite (User 02.11.2026): Comps nach Kopien des Items auf ihren
// Item-Traegern, meiste zuerst, ab 30 Kopien, hoechstens 10.
test('itemListFamilies: Kopien auf Item-Traegern (auch Tanks), meiste zuerst, Rest zaehlt nicht', () => {
  const u = (characterId, games, items) => ({
    characterId, count: games, gamesWithUnit: games,
    topItems: Object.entries(items).map(([apiName, count]) => ({ apiName, count })),
  });
  const row = (slug, games, units) => ({ slug, clusterKey: slug, games, avgPlacement: 4, top4Rate: 0.5, top1Rate: 0.1, pickRate: 0.01, typicalUnits: units });
  const rows = [
    // Tank traegt Items → zaehlt mit; Filler traegt kaum Items → zaehlt nicht.
    row('DA_T@4_DA_Carry', 1000, [u('DA_Carry', 1000, { DA_IE: 900, DA_GS: 800, DA_X: 700 }), u('DA_Tank', 1000, { DA_Garg: 950, DA_IE: 20 }), u('DA_Filler', 1000, { DA_IE: 40, DA_Only: 300 })]),
    // Weniger Spiele, aber mehr Kopien → steht vorne.
    row('DA_W@4_DA_C4', 600, [u('DA_C4', 600, { DA_IE: 950, DA_Y: 500 })]),
    row('DA_U@4_DA_C2', 500, [u('DA_C2', 500, { DA_IE: ITEM_COMP_MIN_COPIES, DA_Y: 480, DA_Z: 470 })]),
    row('DA_V@4_DA_C3', 400, [u('DA_C3', 400, { DA_IE: ITEM_COMP_MIN_COPIES - 1, DA_Y: 390, DA_Z: 380 })]),
  ];
  assert.deepEqual(itemListFamilies(rows, null, 'DA_IE').map(f => f.familyKey), ['DA_W__DA_C4', 'DA_T__DA_Carry', 'DA_U__DA_C2']);
  assert.deepEqual(itemListFamilies(rows, null, 'DA_Garg').map(f => f.familyKey), ['DA_T__DA_Carry'], 'Tank-Item');
  assert.deepEqual(itemListFamilies(rows, null, 'DA_Only'), [], 'nur auf einer Unit ohne Items');
  assert.deepEqual(itemListFamilies(rows, null, 'DA_Fehlt'), []);
  // Hoechstens 10, Gleichstand nach Schluessel.
  const many = Array.from({ length: ITEM_COMP_LIMIT + 2 }, (_, i) =>
    row(`DA_M${String(i).padStart(2, '0')}@4_DA_C${i}`, 300, [u(`DA_C${i}`, 300, { DA_IE: 100, DA_Y: 290 })]));
  const top = itemListFamilies(many, null, 'DA_IE');
  assert.equal(top.length, ITEM_COMP_LIMIT);
  assert.equal(top[0].familyKey, 'DA_M00__DA_C0');
});

// Kleine Zeilen (tft-comp-minor-rows, 0103): zaehlen in die Summen der Familie,
// nicht in Varianten, Brett oder Rollen.
test('buildCompFamilies: minorRows zaehlen in die Familien-Summen, Brett und Varianten bleiben', () => {
  const units = (o) => Object.entries(o).map(([characterId, g]) => ({ characterId, count: g, gamesWithUnit: g }));
  const minor = (clusterKey, games, avgPlacement) => ({ clusterKey, games, avgPlacement, top4Rate: 0.25, top1Rate: 0, pickRate: games / 1000 });
  const COMP = 'DA_J__DA_Ashe';
  const anchor = {
    slug: 'DA_J@3_DA_Ashe', clusterKey: 'DA_J@3_DA_Ashe', compKey: COMP, games: 200, avgPlacement: 3.5, top4Rate: 0.6, top1Rate: 0.2, pickRate: 0.2,
    typicalUnits: units({ DA_Ashe: 200, DA_Vi: 200 }),
    minorRows: [minor('DA_J@2_DA_Ashe', 150, 5), minor('DA_H@2_DA_Ashe', 50, 5), minor('DA_J@3_DA_Ashe', 999, 8)],
  };
  const without = buildCompFamilies([{ ...anchor, minorRows: undefined }], 'avg', null)[0];
  const [f] = buildCompFamilies([anchor], 'avg', null);
  // Die Zusatzzeile mit der Kennung der vollen Zeile zaehlt nicht doppelt.
  assert.equal(f.totalGames, 400);
  assert.equal(f.mainComp.games, 400, 'auch bei nur einer Variante die Familien-Summe');
  assert.ok(Math.abs(f.weightedAvgPlacement - (3.5 * 200 + 5 * 200) / 400) < 1e-9);
  assert.equal(f.mainComp.avgPlacement, f.weightedAvgPlacement);
  assert.ok(Math.abs(f.weightedTop4Rate - (0.6 * 200 + 0.25 * 200) / 400) < 1e-9);
  assert.ok(Math.abs(f.familyPickRate - 0.4) < 1e-9);
  assert.equal(f.variants.length, 1);
  assert.equal(f.mainComp.slug, without.mainComp.slug);
  assert.deepEqual(f.carries, without.carries);
  assert.deepEqual(f.mainComp.coreFlex, without.mainComp.coreFlex);
  // Comp-Name = klassische Familie der Anker-Zeile, dazu die Familie der Hunter-Zeile.
  assert.deepEqual(f.memberKeys, [COMP, 'DA_H__DA_Ashe']);
});

test('buildCompFamilies: ohne minorRows unveraendert (eine Variante behaelt ihre Werte)', () => {
  const r = { slug: 'DA_T@3_DA_C', clusterKey: 'DA_T@3_DA_C', games: 300, avgPlacement: 4.2, top4Rate: 0.5, top1Rate: 0.1, pickRate: 0.03, typicalUnits: [] };
  const [f] = buildCompFamilies([r], 'avg', null);
  assert.equal(f.totalGames, 300);
  assert.equal(f.mainComp.avgPlacement, 4.2);
});

test('compareFamilies: Ø aufsteigend, Top 4 / Sieg / Pick / Spiele absteigend (Kopf der Item-Seite)', () => {
  const fam = (k, avg, t4, t1, pick, games) => ({ familyKey: k, weightedAvgPlacement: avg, weightedTop4Rate: t4, weightedTop1Rate: t1, familyPickRate: pick, totalGames: games });
  const list = [fam('a', 4.2, 0.5, 0.1, 0.02, 300), fam('b', 3.9, 0.6, 0.2, 0.01, 100), fam('c', 4.5, 0.4, 0.3, 0.03, 900)];
  const order = s => [...list].sort(compareFamilies(s)).map(f => f.familyKey);
  assert.deepEqual(order('avg'), ['b', 'a', 'c']);
  assert.deepEqual(order('top4'), ['b', 'a', 'c']);
  assert.deepEqual(order('win'), ['c', 'b', 'a']);
  assert.deepEqual(order('pick'), ['c', 'a', 'b']);
  assert.deepEqual(order('games'), ['c', 'a', 'b']);
  // Ohne Wert ans Ende (Ø) bzw. wie 0.
  assert.deepEqual([fam('x', null, null, null, null, null), ...list].sort(compareFamilies('avg')).at(-1).familyKey, 'x');
});

// Link-Ziele = canonical der Comp-Seite (compCanonicalKey). familyLinkSlug
// bleibt fuer Publisher/Waechter, ist als Link aber falsch, wenn die Comp eine
// Familie eines anderen Traits enthaelt (Executioner · Ezreal → Elderwood).
test('familyLinkKey/compLinkKey: Gruppen-Schluessel bzw. Katalog-Comp, Zeilen ohne Comp behalten ihren Link', () => {
  assert.equal(familyLinkKey({ familyKey: 'DA_18_Elderwood__DA_18_Kennen' }), 'DA_18_Elderwood__DA_18_Kennen');
  assert.equal(compLinkKey({ compKey: 'DA_18_Elderwood__DA_18_Kennen', slug: 'DA_18_Executioner@4_DA_18_Ezreal' }),
    'DA_18_Elderwood__DA_18_Kennen');
  assert.equal(compLinkKey({ compKey: null, slug: 'DA_18_Executioner@4_DA_18_Ezreal' }), 'DA_18_Executioner@4_DA_18_Ezreal');
  assert.equal(compLinkKey({ slug: 'DA_18_Executioner@4_DA_18_Ezreal' }), 'DA_18_Executioner__DA_18_Ezreal');
  assert.equal(compLinkKey({ clusterKey: 'DA_18_Executioner@4_DA_18_Ezreal' }), 'DA_18_Executioner__DA_18_Ezreal');
});

test('listFamilyTargets: linkKey ist der Familien-Schluessel, slug bleibt fuer den Publisher', () => {
  const k = 'DA_18_Executioner@4_DA_18_Ezreal';
  const rows = Array.from({ length: 3 }, (_, i) => ({
    slug: `${k}#${i}`, clusterKey: `${k}#${i}`, games: 100 + i, avgPlacement: 4, top4Rate: 0.5, winRate: 0.1,
    pickRate: 0.01, typicalUnits: [],
  }));
  const targets = listFamilyTargets(rows, null);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].linkKey, 'DA_18_Executioner__DA_18_Ezreal');
  assert.equal(targets[0].linkKey, targets[0].familyKey);
  assert.match(targets[0].slug, /^DA_18_Executioner@4_DA_18_Ezreal/);
});

// Adress-Kennung der Comp (label, Plan 03.12.2026 Punkt 2): Links nennen das
// label, gruppiert wird weiter nach dem Namen der Comp.
test('Katalog-Comp mit label: Link und Sitemap nennen das label, Gruppe bleibt der Name', () => {
  const comp = 'DA_Pentakill19__DA_Locke19';
  const label = 'DA_Pentakill19__DA_Kayle19';
  assert.equal(familyLinkKey({ familyKey: comp, linkKey: label }), label);
  assert.equal(compLinkKey({ compKey: comp, compLink: label, slug: 'DA_Pentakill19@3_DA_Kayle19' }), label);
  assert.equal(compLinkKey({ compKey: comp, slug: 'DA_Pentakill19@3_DA_Kayle19' }), comp, 'ohne label: Name');
  const rows = [
    { slug: 'DA_Pentakill19@3_DA_Kayle19', games: 900 },
    { slug: 'DA_Pentakill19@3_DA_Locke19', games: 120 },
  ].map(r => ({
    ...r, clusterKey: r.slug, avgPlacement: 4, top4Rate: 0.5, winRate: 0.1, pickRate: 0.01, typicalUnits: [],
    compKey: comp, compLink: label,
  }));
  const targets = listFamilyTargets(rows, null);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].familyKey, comp);
  assert.equal(targets[0].linkKey, label);
  // Ohne label in den Zeilen (Katalog vor 0131): wie bisher der Name.
  const old = listFamilyTargets(rows.map(({ compLink, ...r }) => r), null);
  assert.equal(old[0].linkKey, comp);
});

// --- Companion: Familien-Summen + Δ-Schluessel ergeben dasselbe Δ wie attachPatchDeltas ---
import { compDeltaFamilySums, compDeltaKeysOf } from './tft-comp-families.ts';
import { familyDeltaFromSums } from './tft-patch-delta.ts';

test('Companion-Δ: compDeltaFamilySums + compDeltaKeysOf = attachPatchDeltas (klassisch und Katalog)', () => {
  const rows = [
    [{ k: K1, g: 300, a: 4.0 }, { k: K2, g: 100, a: 3.0 }, { k: K3, g: 250, a: 2.5 }],
    [{ k: K1, g: 200, a: 4.5 }, { k: K2, g: 200, a: 4.0 }, { k: K3, g: 180, a: 4.25 }],
  ];
  const fams = [
    famOf(K1),
    famOf(K1, { memberKeys: [compTraitFamilyKey(K1), compTraitFamilyKey(K3)] }),
    famOf(K3, { partKeys: [compTraitFamilyKey(K3), compTraitFamilyKey(K1)] }),
  ];
  for (const assign of [undefined, 'catalog']) {
    const idx = buildPatchDeltaIndex('comp', { patch: '18.4', prev: '18.3' },
      { hasData: true, currentPatch: '18.4', previousPatch: '18.3', current: rows[0], previous: rows[1], ...(assign ? { assign } : {}) });
    const sums = compDeltaFamilySums(idx);
    for (const f of fams) {
      const web = attachPatchDeltas([f], idx, false)[0].delta;
      const app = familyDeltaFromSums(sums, compDeltaKeysOf(f, idx.assign));
      assert.deepEqual(app, web, `${f.familyKey} ${assign ?? 'classic'}`);
    }
  }
});
