import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTrendFile, trendDayInfo, trendGroupMembers, addDays } from './comp-trend-files.mjs';
import {
  buildDayDelta, catalogSwitches, comparableDays, dayArrowsOn, dayDeltaOf, dayTotals, sameCompAcross, shownDayDelta, sortByDayDelta, sumByComp,
} from './tft-comp-day-delta.ts';

const E = '2026-12-20';
const days = Array.from({ length: 8 }, (_, n) => addDays(E, -n));
const asc = [...days].reverse();
const info = (over = {}) => days.map((_, n) => (n in over ? over[n] : { s: 19, k: 'catalog2', c: '76', r: 'euw1,kr' }));
const res = (row) => ({ hasData: true, days, comps: { x: row } });
const g = (games, avg) => [games, games * avg];

test('jedes Fenster vergleicht E mit genau dem Tag E-N', () => {
  const row = days.map((_, n) => g(10_000, 4 + n / 10));
  for (let n = 1; n <= 7; n++) {
    const d = dayDeltaOf(res(row), 'x', n);
    assert.equal(d.dayPrev, addDays(E, -n));
    assert.equal(d.deltaAvgPlace.toFixed(2), (-n / 10).toFixed(2));
  }
});

test('unter 150 Spielen auf einer Seite kein Wert, gesperrter Tag und fremde Comp null', () => {
  const row = [g(5000, 4), g(149, 5), g(150, 5), null, ...Array(4).fill(g(5000, 4))];
  assert.equal(dayDeltaOf(res(row), 'x', 1).deltaAvgPlace, null);
  assert.equal(dayDeltaOf(res(row), 'x', 2).deltaAvgPlace, -1);
  assert.equal(dayDeltaOf(res(row), 'x', 3), null);
  assert.equal(dayDeltaOf(res(row), 'constructor', 1), null);
  assert.equal(dayDeltaOf({ hasData: false }, 'x', 1), null);
});

test('deutlich erst ueber dem Zufall, auch bei sehr vielen Spielen', () => {
  const strong = (d, n) => dayDeltaOf(res([g(n, 4), g(n, 4 + d)]), 'x', 1).strong;
  assert.equal(strong(0.05, 60_000), false);
  assert.equal(strong(0.12, 60_000), true);
  assert.equal(strong(0.2, 300), false);
});

test('nur gleich gezaehlte Tage: Set, Zaehlart, Regionen, Luecke, klassisch', () => {
  const ok = comparableDays(info({
    2: null, 3: { s: 18, k: 'catalog2', c: '1', r: 'euw1,kr' }, 4: { s: 19, k: 'mixed', c: '76', r: 'euw1,kr' },
    5: { s: 19, k: 'catalog2', c: '76', r: 'euw1' }, 6: { s: 19, k: 'classic', c: '', r: 'euw1,kr' },
  }));
  assert.deepEqual(ok, [true, true, false, false, false, false, false, true]);
  assert.ok(comparableDays(days.map(() => ({ s: 19, k: 'classic', c: '', r: 'kr' }))).every((x) => !x));
});

test('Katalogwechsel: auch ueber eine Tagesluecke hinweg erkannt', () => {
  const old = { s: 19, k: 'catalog2', c: '75', r: 'euw1,kr' };
  assert.deepEqual(catalogSwitches(info()), []);
  assert.deepEqual(catalogSwitches(info({ 3: old, 4: old, 5: old, 6: old, 7: old })), [{ older: 3, newer: 2 }]);
  assert.deepEqual(catalogSwitches(info({ 3: null, 4: old, 5: old, 6: old, 7: old })), [{ older: 4, newer: 2 }]);
});

test('ueber den Wechsel nur Comps, die dieselben blieben', () => {
  const cat = (o) => new Map(Object.entries(o).map(([k, core]) => [k, { core }]));
  const oldCat = cat({ same: ['a', 'b', 'c'], core: ['a', 'b'], jump: ['a', 'b'], few: ['a'] });
  const newCat = cat({ same: ['a', 'b', 'd'], core: ['x', 'y'], jump: ['a', 'b'], few: ['a'], neu: ['a'] });
  const row = (now, old) => [[now, 0], [old, 0]];
  const sums = new Map([['same', row(1000, 1100)], ['core', row(1000, 1000)], ['jump', row(500, 1000)], ['few', row(100, 100)], ['neu', row(1000, 1000)]]);
  const sw = { older: 1, newer: 0 };
  const same = (k) => sameCompAcross(k, sw, oldCat, newCat, sums, [10_000, 10_000]);
  assert.deepEqual(['same', 'core', 'jump', 'few', 'neu', 'weg'].map(same), [true, false, false, false, false, false]);
  const out = buildDayDelta({
    days, info: info(), switches: [{ older: 3, same: (k) => k === 'a' }],
    sums: new Map([['a', days.map(() => [500, 2000])], ['b', days.map(() => [500, 2000])], ['klein', days.map(() => [10, 40])]]),
  });
  assert.ok(out.a.every(Boolean));
  assert.deepEqual(out.b.map(Boolean), [true, true, true, false, false, false, false, false]);
  assert.equal(out.klein, undefined);
});

test('Datei der Box: dayInfo je Gruppe, Summen je Comp', () => {
  const meta = asc.flatMap((day) => ['euw1', 'kr'].map((region) => ({ region, day, set_number: 19, catalog_id: '76', rules_version: 2 })));
  const rowsByDay = new Map(asc.map((d) => [d, [['euw1', 'gold', 'a@1_x', 10, 40, 5, 1], ['euw1', 'gold', 'a@2_x', 5, 25, 2, 0], ['kr', 'gold', 'b@1_y', 7, 21, 6, 2]]]));
  const file = buildTrendFile({ region: 'euw1', bucket: 'gold', endDay: E, days: asc, rowsByDay, metaRows: meta });
  assert.deepEqual(file.dayInfo[7], { s: 19, k: 'catalog2', c: '76', r: 'euw1' });
  const sums = sumByComp(file, days, (k) => (k.startsWith('a') ? 'A' : null));
  assert.deepEqual(sums.get('A')[0], [15, 65]);
  assert.deepEqual(dayTotals(sums, 8), Array(8).fill(15));
  assert.equal('dayInfo' in buildTrendFile({ region: 'euw1', bucket: 'gold', endDay: E, days: asc, rowsByDay }), false);
  const mixed = trendDayInfo([{ region: 'kr', day: E, set_number: 19, catalog_id: null }, { region: 'euw1', day: E, set_number: 19, catalog_id: '5', rules_version: 1 }], [E, 'x'], trendGroupMembers('all', 'all').regions);
  assert.deepEqual(mixed, [{ s: 19, k: 'mixed', c: '5', r: 'euw1,kr' }, null]);
});

test('Uebersicht: Trending sortiert nach Tages-Pfeil, ohne Vergleich ans Ende nach Ø', () => {
  const d = (deltaAvgPlace) => ({ deltaAvgPlace });
  const items = [['a', null, 4.1], ['b', d(0.1), 4.5], ['c', d(-0.2), 4.9], ['e', null, 3.9], ['f', d(null), 4.0]];
  const order = (list) => sortByDayDelta(list, (x) => x[1], (x) => x[2]).map((x) => x[0]).join('');
  assert.equal(order(items), 'cbefa');
  assert.equal(order(items.map(([k, , a]) => [k, null, a])), 'efabc');
});

test('Pfeil aus den angezeigten Werten, nur beim laufenden Patch', () => {
  const d = (now, prev) => ({ deltaAvgPlace: now - prev, avgPlaceNow: now, avgPlacePrev: prev });
  assert.equal(shownDayDelta(d(4.2549, 4.2451)), 0);
  assert.equal(shownDayDelta(d(4.2, 4.27)), -0.07);
  assert.equal(shownDayDelta(null), null);
  const patches = [{ patch: '19.2b' }, { patch: '19.2' }];
  assert.equal(dayArrowsOn('current', patches), true);
  assert.equal(dayArrowsOn('19.2b', patches), true);
  assert.equal(dayArrowsOn('19.2', patches), false);
  assert.equal(dayArrowsOn('19.2', []), false);
});
