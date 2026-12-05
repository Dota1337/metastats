import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atlasRows } from './tft-atlas-core.ts';

const it = (k, cost, tier) => ({ k, cost, tier });
const rows = (items, group) => atlasRows(items, group, x => x.cost, x => x.tier)
  .map(r => [r.kind === 'cost' ? r.cost : r.tier, r.items.map(x => x.k).join('')]);

test('Kosten: 5 oben, nur belegte Reihen, Reihenfolge der Eingabe bleibt', () => {
  const items = [it('a', 1, 'S'), it('b', 5, 'A'), it('c', 1, null), it('d', 4, 'S+')];
  assert.deepEqual(rows(items, 'cost'), [[5, 'b'], [4, 'd'], [1, 'ac']]);
});

test('Kosten 7: nicht in der Kosten-Ansicht, aber in der Tier-Ansicht (wie die Seite)', () => {
  const items = [it('a', 7, 'S'), it('b', 3, 'S')];
  assert.deepEqual(rows(items, 'cost'), [[3, 'b']]);
  assert.deepEqual(rows(items, 'tier'), [['S', 'ab']]);
});

test('Tier: S+ … C, „—" (null) ganz unten, nur belegt', () => {
  const items = [it('a', 1, null), it('b', 2, 'C'), it('c', 3, 'S+'), it('d', 4, 'C')];
  assert.deepEqual(rows(items, 'tier'), [['S+', 'c'], ['C', 'bd'], [null, 'a']]);
});
