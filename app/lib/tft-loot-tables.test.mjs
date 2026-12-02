import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeLootTables } from './tft-loot-tables.ts';

const read = p => JSON.parse(readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8'));

test('Loot-Tabellen: Format 1 (Set 18) wird ein Abschnitt, Coven bleibt draussen', () => {
  const d = normalizeLootTables(read('public/tft-loot-tables-18.json'));
  assert.equal(d.set, 18);
  assert.equal(d.sections.length, 1);
  assert.equal(d.sections[0].key, 'augments');
  assert.ok(d.sections[0].tables.length > 5);
  assert.equal(d.sources.length, 1);
  assert.ok(!('coven' in d));
});

test('Loot-Tabellen: Format 2 (Set 19) mit vier Reitern und drei Quellen', () => {
  const d = normalizeLootTables(read('public/tft-loot-tables-19.json'));
  assert.deepEqual(d.sections.map(s => s.key), ['augments', 'traits', 'orbs', 'encounters']);
  assert.deepEqual(d.sources.map(s => s.name), ['tftflow', 'tftips', 'lolchess.gg']);
  for (const s of d.sections) for (const t of s.tables) {
    assert.ok(t.api || t.nameKey || t.name, `${t.key} ohne Namen`);
    assert.ok(t.subs.every(sub => sub.rows.length > 0), `${t.key} mit leerem Block`);
  }
});

test('Loot-Tabellen: leere Abschnitte fallen weg, unbekanntes Format scheitert laut', () => {
  const d = normalizeLootTables({ version: 2, set: 19, sources: [], fetchedAt: '', sections: [{ key: 'orbs', tables: [] }] });
  assert.deepEqual(d.sections, []);
  assert.deepEqual(normalizeLootTables({ set: 18, source: { name: 'x', url: 'y' }, fetchedAt: '', tables: [] }).sections, []);
  assert.throws(() => normalizeLootTables({ set: 1 }));
});
