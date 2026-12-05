import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupItemTierRows, itemSortRanks } from './tft-item-tier-core.ts';

const st = (id, games, avg, extra = {}) => ({ id, games, avg, top4: 0.5, win: 0.1, pick: 0.01, ...extra });
const ids = rows => rows.map(r => [r.tier, r.items.map(i => i.id).join(',')]);
const opts = (sort, extra = {}) => ({ stats: r => r, tierOf: r => r.tier, kindOf: r => r.kind ?? 'standard', sort, ...extra });

test('Reihen: S+ … C, „—" unten; ohne Buchstaben erst Traenke, dann nach Spielen', () => {
  const items = [
    { ...st('B1', 500, 4.3), tier: 'B' }, { ...st('S1', 500, 4.0), tier: 'S' },
    { ...st('Few', 10, 2.0), tier: null }, { ...st('DA_Potion', 5, 4.0), tier: null }, { ...st('Mid', 300, 4.9), tier: null },
  ];
  assert.deepEqual(ids(groupItemTierRows(items, opts('avg'))), [['S', 'S1'], ['B', 'B1'], [null, 'DA_Potion,Mid,Few']]);
});

test('Platz vom Server schlaegt gerundete Werte: Gleichstand wie die Seite', () => {
  // Roh 4.1249 vs 4.1251 → gerundet beide 4.12; ohne Platz entschiede die Kennung.
  const raw = [st('Zed', 500, 4.1249), st('Abe', 500, 4.1251)];
  const ranks = itemSortRanks(raw);
  const rounded = raw.map(r => ({ ...r, avg: 4.12, tier: 'S', rank: ranks.get(r.id).avg }));
  assert.deepEqual(ids(groupItemTierRows(rounded, opts('avg'))), [['S', 'Zed,Abe']]);
  const noRank = rounded.map(({ rank: _r, ...r }) => r);
  assert.deepEqual(ids(groupItemTierRows(noRank, opts('avg'))), [['S', 'Abe,Zed']]);
});

test('Trending nach Δ, ohne Δ ans Ende — der Platz gilt dort nicht', () => {
  const items = [{ ...st('A', 500, 4.0), tier: 'S', rank: 0 }, { ...st('B', 500, 4.1), tier: 'S', rank: 1 }, { ...st('C', 500, 4.2), tier: 'S', rank: 2 }];
  const deltaOf = id => ({ A: 0.1, B: -0.2 })[id] ?? null;
  assert.deepEqual(ids(groupItemTierRows(items, opts('velocity', { deltaOf }))), [['S', 'B,A,C']]);
});
