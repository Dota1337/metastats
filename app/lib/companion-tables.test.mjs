import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { companionTables, tablesT } from './companion-tables.ts';
import { normalizeLootTables } from './tft-loot-tables.ts';
import { lootTableNames } from './tft-loot-names.ts';
import { CURRENT_SET } from './current-set.ts';
import { LANGS } from './lang-path.ts';

const loot = normalizeLootTables(JSON.parse(readFileSync(`public/tft-loot-tables-${CURRENT_SET}.json`, 'utf8')));
const assets = JSON.parse(readFileSync('public/tft-assets.json', 'utf8'));
const names = lootTableNames(loot, assets);

function texts(out) {
  const all = [];
  const tile = x => { all.push(x.text); (x.tiles ?? []).forEach(tile); };
  for (const s of out.sections) {
    all.push(s.label);
    for (const tb of s.tables) {
      all.push(tb.name, ...tb.badges);
      for (const sub of tb.subs) {
        if (sub.label) all.push(sub.label);
        // Zeilen ohne Belohnung (Upgraded Roll: nur Chance je Ergebnis) haben keine Beschriftung, wie auf der Seite.
        for (const r of sub.rows) { if (r.cond) all.push(r.cond); if (r.tiles.length) all.push(r.label); r.tiles.forEach(tile); }
      }
    }
  }
  return all;
}

test('alle 6 Sprachen: kein fehlender Schluessel, kein undefined/NaN, Bilder absolut, kein Augment-Reiter', () => {
  for (const lang of LANGS) {
    const out = companionTables(loot, names, lang);
    assert.ok(out.sections.length >= 3, lang);
    assert.ok(!out.sections.some(s => s.key === 'augments'));
    const all = texts(out);
    assert.ok(all.length > 300, `${lang}: ${all.length}`);
    for (const s of all) {
      assert.equal(typeof s, 'string');
      assert.ok(s.length > 0, `${lang}: leerer Text`);
      assert.ok(!/tft\.tables\.|undefined|NaN|\{\w+\}/.test(s), `${lang}: ${s}`);
    }
    const icons = JSON.stringify(out).match(/"icon":"[^"]*"/g) ?? [];
    assert.ok(icons.length > 50);
    for (const i of icons) assert.match(i, /"icon":"https:\/\//);
  }
});

test('Zeilen und Kacheln wie die Seite: gleiche Anzahl Zeilen, Kacheln nur fuer Belohnungen mit Bild', () => {
  const out = companionTables(loot, names, 'de');
  const src = loot.sections.filter(s => s.key !== 'augments');
  assert.equal(out.sections.length, src.length);
  src.forEach((s, i) => {
    assert.equal(out.sections[i].tables.length, s.tables.length);
    s.tables.forEach((tb, j) => {
      const o = out.sections[i].tables[j];
      assert.equal(o.subs.length, tb.subs.length);
      tb.subs.forEach((sub, k) => assert.equal(o.subs[k].rows.length, sub.rows.length));
    });
  });
});

test('Sprache faellt auf Englisch, dann auf den Schluessel zurueck', () => {
  assert.equal(tablesT('de')('tft.tables.title'), 'Loot-Tabellen');
  assert.equal(tablesT('fr')('tft.tables.nope'), 'tft.tables.nope');
});
