import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CompanionItemListRow, CompanionLookups, CompanionLootRow, CompanionUnitBuildsTable } from '../../../../app/lib/companion-types.ts';
import {
  buildSort, buildTableRows, buildsSig, compDelta, deltaPath, deltaSig, filterItems, filterUnits, fmtSigned, holderView, isFresh, lootBlocks,
  lootColumnCut, lootLeft, placeShares, retryAfterMs, rowDelta, statsSig, unitBuildsPath, unitCostOptions, unitDetailPath, unitLabel,
  unitListPath, unitTraitOptions,
} from './stats-view.ts';

const F = { bucket: 'all', days: 3, region: 'all' };

const lk = {
  v: 2, set: 19, shopOdds: {}, bagSize: {},
  champions: {
    A: { name: 'Akali', cost: 3, icon: null, traits: ['KDA', 'TD'] },
    B: { name: 'Akali', cost: 3, icon: null, traits: ['TD'] },
    R: { name: 'Rakan', cost: 7, icon: null, traits: ['Choreo'] },
    J: { name: 'Jinx', cost: 4, icon: null, traits: ['Choose Trait', 'K/DA'] }, // live: englische Namen
  },
  items: { I1: { name: 'Infinity Edge', icon: null }, I2: { name: 'Blue Buff', icon: null } },
  traits: { KDA: { name: 'K/DA', icon: null }, TD: { name: 'True Damage', icon: null }, Choreo: { name: 'Choreographer', icon: null }, Choose: { name: 'Choose Trait', icon: null } },
} as unknown as CompanionLookups;

test('Adressen: feste Reihenfolge, Patch nie in der Adresse, Builds mit 0 = alle', () => {
  assert.equal(unitListPath(F), '/api/companion/v1/units?list=2&bucket=all&days=3&region=all');
  assert.equal(unitDetailPath('DA_Jinx19', F, 'de'), '/api/companion/v1/units?list=2&bucket=all&days=3&region=all&id=DA_Jinx19&lang=de');
  assert.equal(unitBuildsPath('DA_Jinx19', F, null, 3), '/api/companion/v1/units?list=2&part=builds&id=DA_Jinx19&star=0&n=3&bucket=all&region=all&days=3');
  assert.equal(unitBuildsPath('X', F, 2, null), '/api/companion/v1/units?list=2&part=builds&id=X&star=2&n=0&bucket=all&region=all&days=3');
  assert.equal(deltaPath('item', { ...F, days: 7 }), '/api/companion/v1/delta?entity=item&bucket=all&region=all');
  assert.equal(deltaPath('comp', F), '/api/companion/v1/delta?entity=comp&bucket=all&region=all&tiles=days');
  assert.equal(deltaSig('item', F), 'all|all');
  assert.notEqual(deltaSig('comp', F), 'all|all');
  assert.notEqual(buildsSig('X', F, null, 3), buildsSig('X', F, null, null));
  assert.equal(statsSig(F), 'all|3|all');
});

test('Frische und Retry-After', () => {
  assert.equal(isFresh({ sig: 'a', fetchedAt: 1000 }, 'a', 500, 1400), true);
  assert.equal(isFresh({ sig: 'a', fetchedAt: 1000 }, 'b', 500, 1400), false);
  assert.equal(isFresh({ sig: 'a', fetchedAt: 1000 }, 'a', 500, 1600), false);
  assert.equal(retryAfterMs('5', 10_000), 5000);
  assert.equal(retryAfterMs(null, 10_000), 10_000);
  assert.equal(retryAfterMs('0', 10_000), 2000);
  assert.equal(retryAfterMs('9999', 10_000), 120_000);
  assert.equal(retryAfterMs(new Date(60_000).toUTCString(), 1, 30_000), 30_000);
});

test('Units: Kosten 1–5 plus vorhandene (7), Trait-Auswahl ohne „Choose Trait“, Zwillingsname', () => {
  const rows = [{ id: 'A' }, { id: 'R' }, { id: 'J' }];
  assert.deepEqual(unitCostOptions(rows, lk), [1, 2, 3, 4, 5, 7]);
  assert.deepEqual(unitTraitOptions(rows, lk, 'en').map(o => o.value), ['Choreo', 'KDA', 'TD']);
  assert.equal(unitLabel('A', 'K/DA', lk), 'Akali (K/DA)');
  assert.equal(unitLabel('DA_Zeri19', undefined, null), 'Zeri');
});

test('Units: Filter behalten die Reihenfolge des Servers', () => {
  const rows = [{ id: 'J' }, { id: 'A', twin: 'K/DA' }, { id: 'B', twin: 'True Damage' }, { id: 'R' }];
  assert.deepEqual(filterUnits(rows, { cost: 3, trait: null, query: '' }, lk).map(r => r.id), ['A', 'B']);
  assert.deepEqual(filterUnits(rows, { cost: 0, trait: 'KDA', query: '' }, lk).map(r => r.id), ['J', 'A']);
  assert.deepEqual(filterUnits(rows, { cost: 0, trait: null, query: 'true dam' }, lk).map(r => r.id), ['B']);
  assert.deepEqual(filterUnits(rows, { cost: 0, trait: null, query: 'rak' }, lk).map(r => r.id), ['R']);
  assert.deepEqual(filterUnits(rows, { cost: 0, trait: null, query: 'j' }, lk).map(r => r.id), ['J']);
});

test('Δ: ohne Paar nichts, NEU, unter 150 Spielen leer, Comps aus Summen', () => {
  assert.equal(rowDelta({ pair: null }, 'A'), null);
  const side = { pair: { patch: '19.2', prev: '19.1' }, rows: { A: [-0.12, 0] as [number, 0], N: [null, 1] as [null, 1], L: [null, 0] as [null, 0] } };
  assert.deepEqual(rowDelta(side, 'A'), { kind: 'value', d: -0.12 });
  assert.deepEqual(rowDelta(side, 'N'), { kind: 'new' });
  assert.deepEqual(rowDelta(side, 'L'), { kind: 'none' });
  assert.deepEqual(rowDelta(side, 'X'), { kind: 'none' });
  const sums = { pair: { patch: '19.2', prev: '19.1' }, assign: 'classic' as const, sums: { a: [100, 400, 200, 900] as [number, number, number, number], b: [100, 400, 0, 0] as [number, number, number, number] } };
  assert.equal(compDelta(sums, { key: 'a' }), null); // 100 Spiele jetzt: zu wenig
  assert.equal(compDelta(sums, { key: 'a', dk: ['a', 'b'] }), 4 - 4.5);
  assert.equal(compDelta({ ...sums, assign: 'catalog' }, { key: 'a', dk: ['a', 'b'] }), null);
  assert.equal(compDelta({ pair: null, sums: sums.sums }, { key: 'a', dk: ['a', 'b'] }), null);
});

test('fmtSigned: echtes Minus, Null-Text', () => {
  assert.equal(fmtSigned(-0.254), '−0.25');
  assert.equal(fmtSigned(0.1), '+0.10');
  assert.equal(fmtSigned(0.001), '0.00');
  assert.equal(fmtSigned(-0.004, '±0.00'), '±0.00');
});

const item = (id: string, p: Partial<CompanionItemListRow> = {}): CompanionItemListRow => ({
  id, games: 1000, avg: 4, top4: 0.5, win: 0.12, pick: 0.01, kind: 'standard', tier: 'A', holders: [], ord: { avg: 0, top4: 0, win: 0, pick: 0, games: 0 }, ...p,
});

test('Items: Arten (leer oder alle fuenf = alle), Suche nach Name und Kennung', () => {
  const rows = [item('I1'), item('I2', { kind: 'radiant' }), item('X_Emblem', { kind: 'emblem' })];
  assert.equal(filterItems(rows, [], '', lk).length, 3);
  assert.equal(filterItems(rows, ['standard', 'radiant', 'artifact', 'emblem', 'potion'], '', lk).length, 3);
  assert.deepEqual(filterItems(rows, ['radiant', 'emblem'], '', lk).map(r => r.id), ['I2', 'X_Emblem']);
  assert.deepEqual(filterItems(rows, [], 'blue', lk).map(r => r.id), ['I2']);
  assert.deepEqual(filterItems(rows, [], 'emblem', lk).map(r => r.id), ['X_Emblem']);
});

test('Items: Traeger-Umschalter nur mit holdersCommon, hoechstens 10', () => {
  const holders = Array.from({ length: 12 }, (_, i) => [`U${i}`, 4, i === 0 ? -0.5 : null] as [string, number, number | null]);
  const a = holderView(item('I1', { holders }), 'common');
  assert.deepEqual([a.toggle, a.view, a.list.length, a.best], [false, 'delta', 10, true]);
  const b = holderView(item('I1', { holders: [['U', 4, null]], holdersCommon: [['V', 4, null]] }), 'common');
  assert.deepEqual([b.toggle, b.view, b.list[0][0], b.best], [true, 'common', 'V', false]);
  assert.deepEqual(placeShares(0.2, 0.6)?.map(x => Number(x.toFixed(2))), [0.2, 0.4, 0.4]);
  assert.equal(placeShares(null, 0.5), null);
});

test('Builds: Reihenfolge des Servers je Sortierung, Item- und Art-Filter, Standard-Sortierung', () => {
  const row = (items: string[], kind?: 'standard' | 'artifact') => ({ items, games: 100, avg: 4, top4: 0.5, top1: 0.1, pc: 0, share: 0.1, tier: null, ...(kind ? { kind } : {}) });
  const table = {
    basic: false, tabs: ['builds', 'items'], sorts: ['score', 'avg', 'games'],
    summary: { builds: { games: 1, avg: 4, top4: 0.5, top1: 0.1 }, items: { games: 1, avg: 4, top4: 0.5, top1: 0.1 } },
    builds: [row(['a', 'b']), row(['c']), row(['a'])],
    items: [row(['a'], 'standard'), row(['z'], 'artifact')],
    order: { builds: { score: [2, 0, 1], avg: [1, 2, 0] }, items: { score: [1, 0] } },
    kinds: ['standard', 'artifact'], recommended: [], topItems: [], artifacts: [], emblems: [],
  } as unknown as CompanionUnitBuildsTable;
  assert.equal(buildSort(table, 'pc'), 'score');
  assert.equal(buildSort(table, 'avg'), 'avg');
  assert.deepEqual(buildTableRows(table, 'builds', 'score', { kind: 'all', withItem: null }), [2, 0, 1]);
  assert.deepEqual(buildTableRows(table, 'builds', 'avg', { kind: 'all', withItem: 'a' }), [2, 0]);
  assert.deepEqual(buildTableRows(table, 'builds', 'games', { kind: 'all', withItem: null }), [0, 1, 2]);
  assert.deepEqual(buildTableRows(table, 'items', 'score', { kind: 'artifact', withItem: null }), [1]);
});

test('Loot: einzelner langer Block teilt an der Bedingung nahe der Mitte, zwei Spalten ab vier Bloecken', () => {
  const r = (cond: string | null): CompanionLootRow => ({ cond, chance: 10, label: '', tiles: [] });
  const rows = [r('a'), r('a'), r('b'), r('b'), r('b'), r('c'), r('c'), r('d'), r('d'), r('d'), r('d')];
  const blocks = lootBlocks([{ label: 'L', rows }]);
  assert.deepEqual(blocks.map(b => [b.label, b.rows.length]), [['L', 5], [null, 6]]);
  assert.equal(lootBlocks([{ label: null, rows: rows.slice(0, 10) }]).length, 1);
  const four = [5, 1, 1, 5].map(n => ({ label: null, rows: Array.from({ length: n }, () => r(null)) }));
  assert.equal(lootColumnCut(four), 2);
  assert.equal(lootLeft([r(null), r('x')]), 'cond');
  assert.equal(lootLeft([{ cond: null, chance: null, label: '', tiles: [] }]), null);
});

test('Namen in der App-Sprache: label vor name, Filter/Logik weiter am englischen Namen', () => {
  const lk = {
    champions: { A: { name: 'Akali', label: 'Akali', cost: 4, icon: null, traits: ['K/DA'] }, G: { name: 'Garen', label: '가렌', cost: 1, icon: null, traits: ['K/DA'] } },
    items: {},
    traits: { KDA: { name: 'K/DA', label: 'K/DA-DE', icon: null } },
  } as unknown as CompanionLookups;
  assert.equal(unitLabel('G', undefined, lk), '가렌');
  assert.deepEqual(unitTraitOptions([{ id: 'A' }, { id: 'G' }], lk, 'de'), [{ value: 'KDA', label: 'K/DA-DE' }]);
});
