import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLinkIndex, kindOfCategory, linkSections, resolveEntity } from './tft-patch-note-links.mjs';

// Ausschnitt mit den Faellen aus dem echten Set-19-Bundle (gemessen 16.12.2026).
const bundle = {
  champions: {
    DA_19_Ahri: { name: 'Ahri', traits: ['K/DA'] },
    DA_Ahri19: { name: 'Ahri', traits: ['K/DA'], aliasOf: 'DA_19_Ahri' },
    DA_AkaliKDA19: { name: 'Akali', traits: ['K/DA'] },
    DA_Akali_TrueDamage19: { name: 'Akali', traits: ['True Damage', 'Freestyle'] },
    DA_Shyvana19: { name: 'Shyvana', traits: [] },
    DA_Shyvana19_Dragon: { name: 'Shyvana', traits: [] },
    DA_Lillia19: { name: 'Lillia', traits: [] },
  },
  traits: { DA_IonicSpark19: { name: 'Ionic Spark' }, DA_Seraphine19_SuperstarTrait: { name: 'Superstar' } },
  items: { DA_IonicSpark: { name: 'Ionic Spark' }, TFT13_Old: { name: 'Lillia' } },
  augments: { DA_ItsMeBaby: { name: "It's Me, Baby" }, DA_Inactive: { name: 'Gone' } },
  active: { items: ['DA_IonicSpark'], augments: ['DA_ItsMeBaby'] },
};
const idx = buildLinkIndex(bundle);

test('Art aus der Ueberschrift, der hinterste eindeutige Teil zaehlt', () => {
  assert.equal(kindOfCategory('LARGE CHANGES · TRAITS'), 'trait');
  assert.equal(kindOfCategory('LARGE CHANGES · CHAMPIONS: TIER 1'), 'unit');
  assert.equal(kindOfCategory('SMALL CHANGES · Crest & Crown Augments'), 'augment');
  assert.equal(kindOfCategory('LARGE CHANGES · RADIANT ITEMS'), 'item');
  assert.equal(kindOfCategory('MID-PATCH UPDATES · DECEMBER 8TH · 5-COST + UNITS'), 'unit');
  assert.equal(kindOfCategory('SYSTEM CHANGES · Opening Encounters'), null);
  assert.equal(kindOfCategory('BUG FIXES'), null);
});

test('eindeutiger Name wird verlinkt, Doppelkennung (aliasOf) zaehlt nicht', () => {
  assert.deepEqual(resolveEntity('Ahri', 'unit', idx), { apiName: 'DA_19_Ahri', kind: 'unit' });
  assert.deepEqual(resolveEntity('Lillia', 'unit', idx), { apiName: 'DA_Lillia19', kind: 'unit' });
});

test('mehrdeutig ohne Hinweis → kein Link; Klammer-Zusatz waehlt ueber den Trait', () => {
  assert.equal(resolveEntity('Akali', 'unit', idx), null);
  assert.deepEqual(resolveEntity('Akali (K/DA)', 'unit', idx), { apiName: 'DA_AkaliKDA19', kind: 'unit' });
  assert.deepEqual(resolveEntity('Akali (True Damage)', 'unit', idx), { apiName: 'DA_Akali_TrueDamage19', kind: 'unit' });
});

test('Kennung mit Zusatz (DA_Shyvana19_Dragon) meint dieselbe Unit — die kuerzere gilt', () => {
  assert.deepEqual(resolveEntity('Shyvana', 'unit', idx), { apiName: 'DA_Shyvana19', kind: 'unit' });
});

test('nur in der Art des Abschnitts; ohne Art kein Link', () => {
  assert.deepEqual(resolveEntity('Ionic Spark', 'trait', idx), { apiName: 'DA_IonicSpark19', kind: 'trait' });
  assert.deepEqual(resolveEntity('Ionic Spark', 'item', idx), { apiName: 'DA_IonicSpark', kind: 'item' });
  assert.equal(resolveEntity('Superstar', null, idx), null);
  assert.equal(resolveEntity('Lillia', 'item', idx), null, 'Items nur aus active.items');
});

test('Satzzeichen zaehlen nicht, inaktive Augments nicht', () => {
  assert.deepEqual(resolveEntity("It's Me Baby", 'augment', idx), { apiName: 'DA_ItsMeBaby', kind: 'augment' });
  assert.equal(resolveEntity('Gone', 'augment', idx), null);
});

test('linkSections: apiName null ohne Treffer, kind nur bei Treffer', () => {
  const [sec] = linkSections([{ category: 'LARGE CHANGES · CHAMPIONS: TIER 5+', entries: [
    { displayName: 'Akali', change: 'x' }, { displayName: 'Lillia', change: 'y' }, { displayName: '', change: 'Fixed a bug' },
  ] }], idx);
  assert.deepEqual(sec.entries, [
    { apiName: null, displayName: 'Akali', change: 'x' },
    { apiName: 'DA_Lillia19', kind: 'unit', displayName: 'Lillia', change: 'y' },
    { apiName: null, displayName: '', change: 'Fixed a bug' },
  ]);
});
