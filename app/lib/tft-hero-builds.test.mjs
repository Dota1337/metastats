/**
 * Helden-Builds je Brett (User 06.12.2026): Listen je Held, Regel wie MetaTFT.
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { HERO_BUILD_ITEMS, baseItemId, heroBuildItemsFor, heroIdsFor, heroOfBoard } from './tft-hero-builds.mjs';

const load = n => JSON.parse(readFileSync(new URL(`../../public/tft-assets-${n}.json`, import.meta.url), 'utf8'));

test('Set 19: jeder Held aus dem Bundle hat eine Liste, jedes Listen-Item gibt es', () => {
  const a = load(19);
  // Bundle: Augment `<Unit>_HeroAugment` → Held. Kennungen nicht zusammensetzen.
  const bundleHeroes = Object.keys(a.augments).map(k => /^(.+)_HeroAugment$/.exec(k)?.[1]).filter(Boolean).sort();
  assert.deepEqual(heroIdsFor(19), bundleHeroes);
  for (const [hero, list] of Object.entries(HERO_BUILD_ITEMS[19])) {
    assert.ok(a.champions[hero], `${hero} fehlt im Bundle`);
    assert.ok(list.length >= 10, `${hero}: nur ${list.length} Items`);
    for (const it of list) assert.ok(a.items[it], `${hero}: ${it} fehlt im Bundle`);
  }
  assert.equal(heroBuildItemsFor(18).size, 0);
  assert.deepEqual(heroIdsFor(null), []);
});

test('heroOfBoard: zwei Listen-Items, Radiant zaehlt, Diebeshandschuhe nie, Gleichstand fest', () => {
  const L = heroBuildItemsFor(19);
  const u = (id, ...items) => ({ character_id: id, itemNames: items });
  assert.equal(heroOfBoard([u('DA_Annie19', 'DA_JeweledGauntlet', 'DA_BlueBuff')], L), 'DA_Annie19');
  assert.equal(heroOfBoard([u('DA_Annie19', 'DA_JeweledGauntlet', 'DA_SteraksGage')], L), null, 'nur ein Listen-Item');
  assert.equal(heroOfBoard([u('DA_Annie19', 'DA_JeweledGauntlet', 'DA_GiantSlayer_Radiant')], L), 'DA_Annie19');
  assert.equal(heroOfBoard([u('DA_Annie19', 'DA_ThiefsGloves', 'DA_JeweledGauntlet', 'DA_BlueBuff')], L), null);
  assert.equal(heroOfBoard([u('DA_Gwen19', 'DA_JeweledGauntlet', 'DA_BlueBuff')], L), null, 'kein Held');
  // Zwei Kopien: die mit Build zaehlt.
  assert.equal(heroOfBoard([u('DA_Sett19'), u('DA_Sett19', 'DA_InfinityEdge', 'DA_Deathblade')], L), 'DA_Sett19');
  // Zwei Helden: mehr Listen-Items gewinnt, Gleichstand die kleinere Kennung.
  assert.equal(heroOfBoard([u('DA_Sett19', 'DA_InfinityEdge', 'DA_Deathblade', 'DA_LastWhisper'), u('DA_Annie19', 'DA_JeweledGauntlet', 'DA_BlueBuff')], L), 'DA_Sett19');
  assert.equal(heroOfBoard([u('DA_Sett19', 'DA_InfinityEdge', 'DA_Deathblade'), u('DA_Annie19', 'DA_JeweledGauntlet', 'DA_BlueBuff')], L), 'DA_Annie19');
  assert.equal(heroOfBoard([u('DA_Annie19', 'DA_JeweledGauntlet', 'DA_BlueBuff')], new Map()), null);
  assert.equal(baseItemId('DA_GuinsoosRagebladeRadiant'), 'DA_GuinsoosRageblade');
});
