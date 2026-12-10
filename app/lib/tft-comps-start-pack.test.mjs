// Tests fuer die schlanken, gepackten Startdaten der Comps-Liste
// (tft-comps-start-pack.ts).
//
// Warum: Die Standardansicht laedt nach den Startdaten nichts mehr nach — was
// die Kuerzung wegnimmt, fehlt dort fuer immer. Darum rechnet der Test die
// Anzeige der Liste (Familien, Namen, gezeigte Items, Reihenfolge, Core-Rahmen,
// 2×/3★, Tier, Beschreibung) und der Uebersicht (Auswahl ohne Doppelungen,
// Kosten) einmal aus vollen und einmal aus schlanken Zeilen, mit denselben
// Funktionen wie CompRow/CompFamilyRow/AtlasClient, und verlangt Gleichheit.
//
// Daten: scripts/fixtures/tft-comps-start.json.gz — die echten Startdaten der
// Live-Seite /tft/comps vom 10.12.2026 (187 Zeilen, Set 19) mit ihrem
// Asset-Ausschnitt. Neu ziehen bei Schema-Aenderungen der Zeilen.
//
// Lauf: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { packCompRows, packCompsStart, startCompRow, unpackCompRows, unpackCompsStart } from './tft-comps-start-pack.ts';
import {
  buildCompFamilies, currentSetFamilies, dedupeByCarry, familyCost, familyHeroBadges, topFamilyKeys, visibleFamilies,
} from './tft-comp-families.ts';
import {
  componentCheckFromItems, computeRoles, forcedCoreIds, namedCarries, shownItems, sortUnitsByImportance,
} from './tft-comp-roles.ts';
import { isThreeStarUnit, parseClusterKey } from './tft-cluster.ts';
import { familyTierLetter, tierLetterOf } from './tft-tier-letter.ts';
import { descriptorTag } from './tft-comp-descriptor.ts';
import { guideStyleFromUnits } from './tft-comp-guides.ts';

const FIXTURE = JSON.parse(gunzipSync(readFileSync(new URL('../../scripts/fixtures/tft-comps-start.json.gz', import.meta.url))).toString('utf8'));
const ROWS = FIXTURE.rows;
const ASSETS = FIXTURE.assets;
const isComp = componentCheckFromItems(ASSETS.items);
const slim = rows => rows.map(r => startCompRow(r, isComp));

// Asset-Ausschnitt wie compsStart: Items nur aus topItems und Augments der Zeilen.
function assetsFor(rows) {
  const ids = new Set();
  for (const r of rows) {
    for (const u of r.typicalUnits || []) for (const it of u.topItems || []) ids.add(it.apiName);
    for (const a of r.typicalAugments || []) ids.add(a.apiName);
  }
  return { ...ASSETS, items: Object.fromEntries(Object.entries(ASSETS.items).filter(([id]) => ids.has(id))) };
}

const SORTS = ['avg', 'top4', 'win', 'pick', 'games'];

// Erste Abweichung als Pfad (statt seitenlanger Ausgabe von deepEqual), null = gleich.
function firstDiff(a, b, path = '') {
  if (Object.is(a, b)) return null;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    return `${path || '/'}: ${JSON.stringify(a)?.slice(0, 120)} ≠ ${JSON.stringify(b)?.slice(0, 120)}`;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const d = firstDiff(a[k], b[k], `${path}/${k}`);
    if (d) return d;
  }
  return null;
}

// Eine Zeile so, wie CompRow sie zeichnet.
function rowView(c, roles, assets) {
  const isComponent = componentCheckFromItems(assets.items);
  const parts = parseClusterKey(c.clusterKey);
  const named = namedCarries(roles, parts?.carry);
  const all = [...(c.typicalUnits || [])].map(u => ({ ...u, _c: Number(u.count) || 0, _carry: typeof u.carryItemGames === 'number' ? u.carryItemGames : 0 }));
  const top = all.sort((a, b) => b._c - a._c).slice(0, 9);
  const order = sortUnitsByImportance(top, roles, named, {
    set: assets.set, isComponent,
    costOf: id => assets.champions[id]?.cost ?? 1,
    nameOf: id => (assets.champions[id]?.name || id).toLowerCase(),
  });
  const carry = named[0] ? assets.champions[named[0]] : null;
  const primary = order.find(u => u.characterId === named[0]);
  const carryItemRate = primary && primary._c >= 5 ? primary._carry / primary._c : 0;
  return {
    named,
    tier: tierLetterOf({ avgPlacement: c.avgPlacement, games: c.games }, 'comps'),
    stats: [c.games, c.avgPlacement, c.top4Rate, c.top1Rate, c.pickRate, c.winShare, c.top4Share, c.avgLevel],
    order: order.map(u => u.characterId),
    items: order.map(u => shownItems(u, roles, isComponent, 3).map(i => i.apiName)),
    double: order.map(u => (u.multiplicity ?? 1) >= 1.5),
    star3: order.map(u => isThreeStarUnit(u)),
    forcedCore: forcedCoreIds(order, roles, named, isComponent),
    coreFlex: c.coreFlex ?? null,
    guide: parts ? guideStyleFromUnits(parts.carry, c.typicalUnits) : null,
    descriptor: descriptorTag({ avgLevel: c.avgLevel, top1Rate: c.top1Rate, top4Rate: c.top4Rate, carryCost: carry?.cost, carryItemRate, carryStar: parts?.carryStar }),
  };
}

function display(rows, assets) {
  const isComponent = componentCheckFromItems(assets.items);
  const out = {};
  for (const sort of SORTS) {
    const setFamilies = currentSetFamilies(buildCompFamilies(rows, sort, assets), assets);
    const shown = visibleFamilies(setFamilies, topFamilyKeys(setFamilies), '', assets);
    out[sort] = shown.map(f => ({
      key: f.familyKey, link: f.linkKey ?? null, carries: f.carries, tanks: f.tanks, itemCarriers: f.itemCarriers ?? null,
      sums: [f.totalGames, f.familyPickRate, f.weightedAvgPlacement, f.weightedTop4Rate, f.weightedTop1Rate],
      tier: familyTierLetter(f), cost: familyCost(f, assets), suffix: f.nameSuffix ?? null, emblems: f.emblems ?? null,
      hero: familyHeroBadges(f, assets),
      main: rowView(f.mainComp, { carries: f.carries, tanks: f.tanks, itemCarriers: f.itemCarriers }, assets),
      subs: f.variants.filter(v => v.clusterKey !== f.mainComp.clusterKey)
        .map(v => [v.clusterKey, rowView(v, computeRoles(v.typicalUnits, v.games, { set: assets.set, isComponent, keyCarry: parseClusterKey(v.clusterKey)?.carry }), assets)]),
    }));
    // Uebersicht (AtlasClient): gezeigte Familien ohne Doppelungen.
    out[sort + ':atlas'] = dedupeByCarry(shown).map(f => [f.familyKey, familyCost(f, assets), familyTierLetter(f)]);
  }
  return out;
}

test('Testdaten: echte Startdaten mit allem, was gekuerzt wird', () => {
  assert.ok(ROWS.length >= 100, `Zeilen ${ROWS.length}`);
  const units = ROWS.flatMap(r => r.typicalUnits);
  assert.ok(units.every(u => 'sumPlacement' in u && 'gamesWithOutcome' in u), 'Unit-Felder fehlen in den Testdaten');
  assert.ok(units.some(u => (u.topItems || []).some(it => isComp(it.apiName))), 'keine Komponenten in topItems');
  assert.ok(ROWS.every(r => 'carryItems' in r), 'carryItems fehlt in den Testdaten');
  assert.ok(units.some(u => u.multiplicity === undefined) && units.some(u => u.multiplicity !== undefined), 'multiplicity mal da, mal nicht');
  assert.ok(ROWS.some(r => Array.isArray(r.restUnits) && r.restUnits.length > 0), 'restUnits fehlt');
});

test('startCompRow: nimmt genau die ungelesenen Felder weg, sonst nichts', () => {
  const [r] = ROWS;
  const s = startCompRow(r, isComp);
  assert.equal('carryItems' in s, false);
  for (const u of s.typicalUnits) {
    for (const k of ['sumPlacement', 'games', 'gamesWithOutcome', 'top1', 'top4']) assert.equal(k in u, false, k);
    assert.ok((u.topItems || []).every(it => !isComp(it.apiName)));
  }
  const orig = r.typicalUnits[0];
  for (const k of ['characterId', 'count', 'carryItemGames', 'gamesWithUnit', 'star3Games', 'carryItemGamesAll', 'tankItemGames']) {
    assert.deepEqual(s.typicalUnits[0][k], orig[k], k);
  }
  const all = slim(ROWS).flatMap(x => x.typicalUnits);
  const orig2 = ROWS.flatMap(x => x.typicalUnits);
  assert.deepEqual(all.map(u => u.multiplicity), orig2.map(u => u.multiplicity), 'multiplicity bleibt');
  assert.deepEqual(s.restUnits, r.restUnits);
  assert.equal(s.slug, r.slug);
  // Eingabe bleibt unveraendert (Speicher-Eintrag des Servers).
  assert.ok('carryItems' in r && 'sumPlacement' in r.typicalUnits[0]);
});

test('Anzeige aus schlanken Zeilen = Anzeige aus vollen Zeilen (Liste + Uebersicht, 5 Sortierungen)', () => {
  const full = display(ROWS, ASSETS);
  const lean = slim(ROWS);
  assert.ok(full.avg.length >= 20, `gezeigte Familien ${full.avg.length}`);
  // Erst mit dem Ausschnitt der Seite (Server-HTML), dann mit dem vollen Bundle (nach dem Nachladen).
  assert.equal(firstDiff(display(lean, assetsFor(lean)), full), null);
  assert.equal(firstDiff(display(lean, ASSETS), full), null);
});

test('Gegenprobe: der Vergleich erkennt eine Kuerzung, die etwas Sichtbares wegnimmt', () => {
  const full = display(ROWS, ASSETS);
  const without = field => ROWS.map(r => ({ ...r, typicalUnits: r.typicalUnits.map(u => { const c = { ...u }; delete c[field]; return c; }) }));
  for (const f of ['star3Games', 'carryItemGames', 'carryItemGamesAll', 'tankItemGames', 'gamesWithUnit']) {
    assert.notEqual(firstDiff(display(without(f), ASSETS), full), null, `${f} wegnehmen muesste auffallen`);
  }
  // multiplicity: im Stand vom 10.12. liegt keine Unit bei 2× (max 1,45), Wegnehmen
  // faellt hier also nicht auf — dass der Vergleich das Feld liest, zeigt 2× fuer alle.
  const doubled = ROWS.map(r => ({ ...r, typicalUnits: r.typicalUnits.map(u => ({ ...u, multiplicity: 2 })) }));
  assert.notEqual(firstDiff(display(doubled, ASSETS), full), null, 'multiplicity muesste auffallen');
  const shortItems = ROWS.map(r => ({ ...r, typicalUnits: r.typicalUnits.map(u => ({ ...u, topItems: (u.topItems || []).slice(0, 2) })) }));
  assert.notEqual(firstDiff(display(shortItems, ASSETS), full), null, 'topItems kuerzen muesste auffallen');
});

test('Einpacken → Auspacken ergibt genau die schlanken Zeilen (auch Feld-Reihenfolge)', () => {
  const lean = slim(ROWS);
  const packed = packCompRows(lean);
  assert.ok(packed, 'echte Zeilen muessen packbar sein');
  const back = unpackCompRows(JSON.parse(JSON.stringify(packed)));
  assert.equal(firstDiff(back, lean), null);
  assert.equal(JSON.stringify(back), JSON.stringify(lean), 'Feld-Reihenfolge');
  // Lohnt sich: gepackt hoechstens 35 % der vollen Zeilen (gemessen 10.12.: 23 %).
  const ratio = JSON.stringify(packed).length / JSON.stringify(ROWS).length;
  assert.ok(ratio < 0.35, `Verhaeltnis ${ratio.toFixed(3)}`);
});

test('Packen lehnt ab, was es nicht verlustfrei kann (dann ungepackt senden)', () => {
  const lean = slim(ROWS.slice(0, 3));
  const withUnit = patch => lean.map((r, i) => i === 1 ? { ...r, typicalUnits: r.typicalUnits.map((u, j) => j === 0 ? patch({ ...u }) : u) } : r);
  assert.equal(packCompRows(withUnit(u => ({ ...u, neuesFeld: 1 }))), null, 'unbekanntes Unit-Feld');
  assert.equal(packCompRows(withUnit(u => ({ ...u, count: null }))), null, 'null statt Zahl');
  assert.equal(packCompRows(withUnit(u => ({ ...u, count: '5' }))), null, 'Text statt Zahl');
  assert.equal(packCompRows(withUnit(u => ({ ...u, topItems: [{ apiName: 'X', count: 1, extra: true }] }))), null, 'Item mit Zusatzfeld');
  assert.equal(packCompRows(lean.map((r, i) => i === 2 ? { ...r, restUnits: [['X', 'y']] } : r)), null, 'restUnits kaputt');
  assert.equal(packCompRows(lean.map((r, i) => i === 2 ? { ...r, restUnits: null } : r)), null, 'restUnits null');
  // Ohne topItems / ohne restUnits: bleibt so.
  const bare = lean.map(r => { const c = { ...r, typicalUnits: r.typicalUnits.map(u => { const v = { ...u }; delete v.topItems; return v; }) }; delete c.restUnits; return c; });
  assert.deepStrictEqual(unpackCompRows(packCompRows(bare)), bare);
});

test('packCompsStart / unpackCompsStart: Startdaten-Huelle, Rueckfall und kein Startdaten', () => {
  const lean = slim(ROWS);
  const data = { payload: { hasData: true, patches: [{ patch: '19.1' }], minGames: 100, filters: { days: 1 }, rows: lean }, assets: ASSETS, partial: true, version: 'v1' };
  const packed = packCompsStart(data);
  assert.equal('rows' in packed.payload, false);
  assert.ok(packed.payload.packed);
  assert.equal(packCompsStart(data).payload.packed, packed.payload.packed, 'gleiches Zeilen-Feld → einmal gepackt');
  assert.equal(firstDiff(unpackCompsStart(JSON.parse(JSON.stringify(packed))), data), null);
  assert.equal(packCompsStart(null), null);
  assert.equal(unpackCompsStart(null), null);
  // Nicht packbar → unveraendert durch beide Richtungen.
  const odd = { ...data, payload: { ...data.payload, rows: lean.map((r, i) => i === 0 ? { ...r, typicalUnits: [{ ...r.typicalUnits[0], neu: 1 }] } : r) } };
  const warn = console.warn; let warned = 0; console.warn = () => { warned++; };
  try { assert.equal(packCompsStart(odd), odd); } finally { console.warn = warn; }
  assert.equal(warned, 1);
  assert.equal(unpackCompsStart(odd), odd);
});
