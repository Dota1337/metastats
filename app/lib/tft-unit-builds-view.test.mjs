/**
 * Ableitungen des Build-/Item-Bereichs und der Seitenleiste der Unit-Seite
 * (tft-unit-builds-view.ts) — dieselben Funktionen nutzt die Companion-Huelle.
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isAugmentGranted, starShareLabel, unitBuildSortFor, unitBuildSorter, unitBuildsDerive, unitItemSlots,
  unitStarDistRows, unitStarOptions,
} from './tft-unit-builds-view.ts';
import { scoreBuilds, scoreItems } from './tft-unit-build-score.ts';
import { unitBasicBuilds } from './tft-unit-basic-builds.ts';

// Bundle-Ausschnitt: zwei normale Items (Rezept aus zwei Teilen), ein Artefakt,
// ein Emblem, ein Radiant.
const assets = {
  items: {
    A: { name: 'Item A', composition: ['x', 'y'] },
    B: { name: 'Item B', composition: ['x', 'z'] },
    C: { name: 'Item C', composition: ['y', 'z'] },
    DA_Artifact_Foo: { name: 'Foo' },
    DA_SoulEmblemItem: { name: 'Soul Emblem' },
    ARadiant: { name: 'Radiant A' },
  },
  champions: {},
  traits: {},
};

const row = (key, games, avg, half = 0.1, top4 = 0.5, top1 = 0.12) => ({
  key, sub: null, sub2: null, games, matches: games, avg, top4, top1, half,
  dOut: null, dOutHalf: null, dBase: null, dBaseHalf: null,
});
const resp = (rows, games, avg) => ({ rows, summary: { games, matches: games, avg, top4: 0.5, top1: 0.12, half: 0.01, hist: [] }, query: { patches: ['19.2'] } });

test('unitBuildsDerive (Explorer): Augment-Embleme raus, Builds nur mit n Items, maxItemGames ueber alle Item-Zeilen', () => {
  const items = resp([
    row('A', 900, 4.0), row('B', 800, 4.6), row('C', 600, 4.3), row('DA_Artifact_Foo', 120, 4.1),
    row('DA_SoulEmblemItem', 60, 4.2), row('DA_18_EmblemFloraFatalisAugment', 1500, 3.0), row('ARadiant', 10, 3.5),
  ], 2000, 4.4);
  const builds = resp([
    row('A|B|C', 300, 4.0), row('A|B', 250, 4.5), row('A|C|DA_Artifact_Foo', 90, 3.9), row('A|B|DA_X_Phantom', 80, 3.0),
    row('ThiefsGloves', 70, 4.1),
  ], 1000, 4.4);
  const d = unitBuildsDerive({ basic: null, items, builds, itemCount: 3 }, assets);
  assert.ok(!d.scoredItems.some(s => isAugmentGranted(s.row.key)));
  assert.deepEqual(d.scoredBuilds.map(s => s.row.key).sort(), ['A|B|C', 'A|C|DA_Artifact_Foo', 'ThiefsGloves'].sort());
  // Bezug fuer Builds: meistgespieltes Item INKL. Augment-Zeile (wie die Seite).
  const expected = scoreBuilds([builds.rows[0], builds.rows[2], builds.rows[4]], { games: 1000, avg: 4.4 }, 1500);
  assert.deepEqual(d.scoredBuilds.map(s => [s.row.key, s.score]), expected.map(s => [s.row.key, s.score]));
  assert.deepEqual(d.scoredItems.map(s => s.row.key), scoreItems(items.rows.filter(r => !isAugmentGranted(r.key)), { games: 2000, avg: 4.4 }).map(s => s.row.key));
  assert.deepEqual(d.tabs, ['builds', 'items']);
  assert.deepEqual(d.kinds, ['standard', 'artifact', 'emblem', 'radiant']);
  // Empfehlungen nur mit Stufe und nur normale Items; Artefakte nach Spielen.
  assert.ok(d.recommended.every(s => s.tier && !s.row.key.includes('Artifact')));
  assert.ok(d.topItems.every(s => s.tier && ['A', 'B', 'C'].includes(s.row.key)));
  assert.deepEqual(d.artifacts.map(s => s.row.key), ['DA_Artifact_Foo']);
  assert.deepEqual(d.emblems.map(s => s.row.key), ['DA_SoulEmblemItem']);
});

test('unitBuildsDerive: ohne Zusammenfassung (avg null) keine Zeilen', () => {
  const d = unitBuildsDerive({ basic: null, items: resp([row('A', 5, 4)], 0, null), builds: null, itemCount: 3 }, assets);
  assert.deepEqual(d.scoredItems, []);
  assert.deepEqual(d.scoredBuilds, []);
});

test('unitBuildsDerive (Tages-Statistik): alle Zeilen gelten als bewertet, ohne Builds nur Items', () => {
  const basic = unitBasicBuilds({
    games: 1000, avgPlacement: 4.4, top4Rate: 0.5, top1Rate: 0.1,
    topItems: [{ item: 'A', games: 300, avgPlacement: 4.1, top4Rate: 0.55 }, { item: 'DA_Artifact_Foo', games: 50, avgPlacement: 4, top4Rate: 0.5 }],
    topItemSets: [],
    starGames: { 1: 100, 2: 800 },
  });
  const d = unitBuildsDerive({ basic, items: null, builds: null, itemCount: null }, assets);
  assert.deepEqual(d.tabs, ['items']);
  assert.deepEqual(d.topItems.map(s => s.row.key), ['A']);
  assert.deepEqual(d.artifacts.map(s => s.row.key), ['DA_Artifact_Foo']);
});

test('Sortierung: ohne Explorer Stufe/Place Change/Sieg → Spiele; Gleichstand bleibt in Reihenfolge', () => {
  assert.equal(unitBuildSortFor(true, 'score'), 'games');
  assert.equal(unitBuildSortFor(true, 'pc'), 'games');
  assert.equal(unitBuildSortFor(true, 'top1'), 'games');
  assert.equal(unitBuildSortFor(true, 'avg'), 'avg');
  assert.equal(unitBuildSortFor(false, 'score'), 'score');
  const s = (key, avg, pc) => ({ row: { key, avg, games: 10, top4: 0.5, top1: null, half: 0 }, pc, share: 0, score: 0, tier: null });
  const list = [s('x', 4.2, null), s('y', 4.0, -0.2), s('z', 4.2, 0.1)];
  assert.deepEqual(list.slice().sort(unitBuildSorter('avg')).map(r => r.row.key), ['y', 'x', 'z']);
  assert.deepEqual(list.slice().sort(unitBuildSorter('pc')).map(r => r.row.key), ['y', 'z', 'x']);
});

test('Sterne: 4★ nur mit Spielen der Unit, Verteilung sortiert, Anteil wie die Karte', () => {
  const stars = { rows: [{ key: 'U', sub: 2, games: 50, avg: 4, top4: 0.5 }, { key: 'U', sub: 1, games: 10, avg: 5, top4: 0.3 }, { key: 'V', sub: 4, games: 9, avg: 1, top4: 1 }, { key: 'U', sub: null, games: 60, avg: 4.2, top4: 0.45 }] };
  assert.deepEqual(unitStarOptions(stars, 'U'), [null, 1, 2, 3]);
  assert.deepEqual(unitStarOptions({ rows: [...stars.rows, { key: 'U', sub: 4, games: 1, avg: 1, top4: 1 }] }, 'U'), [null, 1, 2, 3, 4]);
  assert.deepEqual(unitStarDistRows('U', stars, null).map(r => r.sub), [1, 2]);
  assert.deepEqual(unitStarDistRows('U', stars, [{ star: 2, games: 7 }]), [{ sub: 2, games: 7, avg: null, top4: null }]);
  assert.equal(starShareLabel(0.0004), '<0,1%');
  assert.equal(starShareLabel(0.074), '7.4%');
  assert.equal(starShareLabel(0.52), '52%');
});

test('Item-Plaetze: gewaehlter Stern, sonst meiste Spiele (Gleichstand nach Schluessel), je 3 Items', () => {
  const slot = n => ({ total: 100, entries: Array.from({ length: n }, (_, i) => ({ item: `I${i}`, count: 50 - i })) });
  const byTier = { 1: { 0: slot(2) }, 2: { 1: slot(5), 0: slot(4) }, 3: {} };
  const starGames = { 1: 500, 2: 500, 3: 900 };
  // 3★ hat die meisten Spiele, aber keine Plaetze → Karte aus.
  assert.equal(unitItemSlots(byTier, starGames, null), null);
  const two = unitItemSlots(byTier, { 1: 500, 2: 500 }, null);
  assert.equal(two.tier, '1');
  const chosen = unitItemSlots(byTier, starGames, 2);
  assert.deepEqual(chosen.slots.map(s => [s.si, s.entries.length]), [['0', 3], ['1', 3]]);
  // Gewaehlter Stern ohne Eintrag → Standard.
  assert.equal(unitItemSlots(byTier, { 1: 9 }, 4)?.tier, '1');
  assert.equal(unitItemSlots(null, starGames, null), null);
});
