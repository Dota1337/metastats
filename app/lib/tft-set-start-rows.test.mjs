// Listen zum Set-Start: wann sie greifen, welche Eintraege, kein Doppel mit Datenzeilen.
// Kennungen wie im Set-19-Bundle (02.12.2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  bundleFitsSetStart, isSetStartResponse, servedMetaOf, setStartItemIds, setStartTraitIds,
  setStartUnitIds, unitMainOf, withSetStartRows,
} from './tft-set-start-rows.ts';

const assets = {
  set: 19,
  sourceKind: 'metatft',
  champions: {
    DA_19_Ahri: { name: 'Ahri', cost: 4, traits: ['Arcanist'], shop: true },
    DA_Ahri19: { name: 'Ahri', cost: 4, traits: ['Arcanist'], shop: true, aliasOf: 'DA_19_Ahri' },
    DA_AkaliKDA19: { name: 'Akali', cost: 5, traits: ['K/DA'], shop: true, unlock: true },
    DA_Akali_TrueDamage19: { name: 'Akali', cost: 5, traits: ['True Damage'], shop: true, unlock: true },
    DA_Sona19: { name: 'Sona', cost: 7, traits: ['Collab'], shop: true, unlock: true },
    DA_Annie19: { name: 'Annie', cost: 1, traits: ['Pentakill'], shop: true },
    DA_Golem: { name: 'Golem', cost: 1, traits: [], shop: false },
    DA_3StarPyke_InfernalIdol: { name: 'Idol', cost: 1, traits: ['X'], shop: true },
  },
  items: {
    DA_InfinityEdge: { name: 'Infinity Edge', tags: ['Item.Equippable.Item.Craftable'] },
    DA_InfinityEdge_Radiant: { name: 'Radiant Infinity Edge', tags: ['Radiant'] },
    DA_BFSword: { name: 'B.F. Sword', tags: ['component'] },
    DA_Reforger: { name: 'Reforger', tags: ['Item.Equippable.Consumable', 'Consumable'] },
    DA_KDA19_PrismaticQuestItem: { name: 'KDA Prismatic Quest', tags: ['Item.Equippable.Item.Set19.PrismaticQuestItem'] },
    TFT19_Heartsteel19_Selector1: { name: 'Bias Selector #1', tags: ['Item.Equippable.CantBeCombined', 'Item.Equippable.Reusable'] },
    DA_ThiefsGloves: { name: "Thief's Gloves", tags: [] },
    DA_Bard19_UniqueItem: { name: "Bard's Horn", tags: ['Item.Equippable.Item.Set19.BardUnique'] },
  },
  traits: {
    DA_Arcanist19: { name: 'Arcanist', tiers: [{ minUnits: 2 }] },
    DA_Superstar19: { name: 'Superstar', tiers: [{ minUnits: 1 }] },
    DA_MysticInstrument19: { name: 'Mystical Instrument', tiers: [] },
  },
  active: {
    items: ['DA_InfinityEdge', 'DA_InfinityEdge_Radiant', 'DA_BFSword', 'DA_Reforger', 'DA_KDA19_PrismaticQuestItem',
      'TFT19_Heartsteel19_Selector1', 'DA_ThiefsGloves', 'DA_Bard19_UniqueItem', 'DA_Unknown'],
  },
};

const set18Patches = [{ patch: '18.7', set_number: 18, first_day: '2026-11-17', last_day: '2026-11-30', total_matches: 1 }];

test('Set-Start nur bei fehlerfreier Antwort ohne Patch und ohne Patch des Sets', () => {
  const ok = servedMetaOf({ hasData: false, filters: { set: 19, patchFilter: null } }, true);
  assert.equal(isSetStartResponse(ok, set18Patches), true);
  // Patch des Sets steht in der Liste → Phase vorbei
  assert.equal(isSetStartResponse(ok, [...set18Patches, { ...set18Patches[0], patch: '19.1', set_number: 19 }]), false);
  // Ausfall: Fehler-Feld, HTTP 502, Abbruch
  assert.equal(isSetStartResponse(servedMetaOf({ hasData: false, error: 'timeout', filters: { set: 19 } }, false), set18Patches), false);
  assert.equal(isSetStartResponse(servedMetaOf({ hasData: false, filters: { set: 19 } }, false), set18Patches), false);
  assert.equal(isSetStartResponse(null, set18Patches), false);
  // Alt-Patch gewaehlt
  assert.equal(isSetStartResponse(servedMetaOf({ filters: { set: 19, patchFilter: '18.7' } }, true), set18Patches), false);
  // Set unbekannt
  assert.equal(isSetStartResponse(servedMetaOf({ filters: {} }, true), set18Patches), false);
});

test('Bundle muss zum Set der Antwort passen und aus MetaTFT stammen', () => {
  const served = servedMetaOf({ filters: { set: 19 } }, true);
  assert.equal(bundleFitsSetStart(assets, served), true);
  assert.equal(bundleFitsSetStart({ ...assets, set: 18 }, served), false);
  assert.equal(bundleFitsSetStart({ ...assets, sourceKind: 'cdragon' }, served), false);
  assert.equal(bundleFitsSetStart(null, served), false);
});

test('Units: Laden ohne Kopien, Brett-Objekte und Ausschluesse, nach Kosten und Name', () => {
  assert.deepEqual(setStartUnitIds(assets), ['DA_Annie19', 'DA_19_Ahri', 'DA_Akali_TrueDamage19', 'DA_AkaliKDA19', 'DA_Sona19']);
});

test('Items: gelistet, ohne Komponente, Verbrauch, Prisma-Aufgabe, Auswahl, Thief\'s Gloves, Unbekanntes', () => {
  assert.deepEqual(setStartItemIds(assets), ['DA_InfinityEdge', 'DA_InfinityEdge_Radiant', 'DA_Bard19_UniqueItem']);
});

test('Synergien: nur mit Stufen, nach Name', () => {
  assert.deepEqual(setStartTraitIds(assets), ['DA_Arcanist19', 'DA_Superstar19']);
});

test('Datenzeilen zuerst, Kopie deckt Haupt-Kennung, ohne Gross/Klein', () => {
  const rows = [{ characterId: 'da_ahri19', games: 40 }, { characterId: 'DA_Annie19', games: 12 }];
  const out = withSetStartRows(rows, setStartUnitIds(assets), r => r.characterId, id => ({ characterId: id, games: 0 }), unitMainOf(assets));
  assert.deepEqual(out.map(r => r.characterId), ['da_ahri19', 'DA_Annie19', 'DA_Akali_TrueDamage19', 'DA_AkaliKDA19', 'DA_Sona19']);
  assert.equal(out[0], rows[0]);
});

// Echtes Bundle, solange es im Repo liegt (Werte vom 02.12.2026, gegen tactics.tools data19 geprueft).
const real19 = new URL('../../public/tft-assets-19.json', import.meta.url);
test('Set-19-Bundle: 94 Units, 49 Synergien, Items ohne Verbrauch', { skip: !existsSync(real19) }, () => {
  const a = JSON.parse(readFileSync(real19, 'utf8'));
  if (a.sourceKind !== 'metatft') return; // spaeter aus CDragon gebaut: Regeln greifen dort nicht
  const units = setStartUnitIds(a);
  assert.equal(new Set(units).size, units.length);
  assert.ok(units.includes('DA_19_Ahri') && !units.includes('DA_Ahri19'));
  assert.ok(units.includes('DA_AkaliKDA19') && units.includes('DA_Akali_TrueDamage19'));
  assert.ok(units.length >= 80, `nur ${units.length} Units`);
  const traits = setStartTraitIds(a);
  assert.ok(!traits.includes('DA_MysticInstrument19') && traits.length >= 40);
  const items = setStartItemIds(a);
  assert.ok(items.length >= 100, `nur ${items.length} Items`);
  assert.ok(!items.some(id => (a.items[id].tags || []).includes('Consumable')));
  assert.ok(!items.some(id => /thiefsgloves/i.test(id)));
});
