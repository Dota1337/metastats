import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { heroAugmentIdOf, heroAugmentIdsFor, heroBadgeAugment } from './tft-hero-augments.ts';
import { tftAssetsForLang } from './tft-cdragon.ts';

const b19 = JSON.parse(readFileSync(new URL('../../public/tft-assets-19.json', import.meta.url), 'utf8'));
const b18 = JSON.parse(readFileSync(new URL('../../public/tft-assets-18.json', import.meta.url), 'utf8'));

const IE = 'DA_InfinityEdge', JG = 'DA_JeweledGauntlet', GR = 'DA_GuinsoosRageblade';
const WAR = 'DA_WarmogsArmor', GAR = 'DA_GargoyleStoneplate', HOJ = 'DA_HandOfJustice';
const annie = (over = {}) => ({ characterId: 'DA_Annie19', gamesWithUnit: 1921, count: 1921, carryItemGamesAll: 1921, ...over });

test('Helden-Augmente im Set-19-Bundle: genau die 7 Helden, alle mit eigenem Bild', () => {
  const heroes = Object.keys(b19.champions).filter(cid => heroAugmentIdOf(b19, cid));
  assert.deepEqual(heroes.sort(), ['DA_Annie19', 'DA_Elise19', 'DA_Kennen19', 'DA_Lillia19', 'DA_Olaf19', 'DA_Renekton19', 'DA_Sett19']);
  for (const cid of heroes) assert.match(b19.augments[heroAugmentIdOf(b19, cid)].icon, /^\/tft-extra\/augments\/19\//);
  // Tibbers und Set 18: kein Augment → kein Abzeichen statt Raten.
  assert.equal(heroAugmentIdOf(b19, 'DA_Tibbers19'), null);
  assert.equal(Object.keys(b18.champions).filter(cid => heroAugmentIdOf(b18, cid)).length, 0);
  assert.deepEqual(heroAugmentIdsFor(b19, ['DA_Annie19', 'DA_Jinx19', 'DA_Annie19']), ['DA_Annie19_HeroAugment']);
});

test('Abzeichen: 3 gezeigte Items, davon >=2 Carry-Items, Unit traegt meist Carry-Items', () => {
  assert.equal(heroBadgeAugment(b19, annie(), [IE, JG, GR]), 'DA_Annie19_HeroAugment');
  // HoJ zaehlt als Carry-Item (roleItemSets), ein Tank-Item darf dabei sein.
  assert.equal(heroBadgeAugment(b19, annie(), [HOJ, JG, WAR]), 'DA_Annie19_HeroAugment');
  // Nur 2 gezeigte Items (wie MetaTFT: genau 3).
  assert.equal(heroBadgeAugment(b19, annie(), [IE, JG]), null);
  // Tank-Build: nur 1 Carry-Item.
  assert.equal(heroBadgeAugment(b19, annie(), [IE, WAR, GAR]), null);
  // Minderheit: 42 % der Bretter mit Carry-Item (Ionic Spark@2 Miss Fortune, 06.12.2026).
  assert.equal(heroBadgeAugment(b19, annie({ carryItemGamesAll: 1861, gamesWithUnit: 4432 }), [IE, JG, GR]), null);
  assert.equal(heroBadgeAugment(b19, annie({ carryItemGamesAll: 2216, gamesWithUnit: 4432 }), [IE, JG, GR]), 'DA_Annie19_HeroAugment');
  // Alte Zeilen ohne carryItemGamesAll: kein Abzeichen.
  assert.equal(heroBadgeAugment(b19, annie({ carryItemGamesAll: undefined }), [IE, JG, GR]), null);
  // Ohne gamesWithUnit zaehlt count (Stufen-Bretter alter Stände).
  assert.equal(heroBadgeAugment(b19, { characterId: 'DA_Annie19', count: 10, carryItemGamesAll: 9 }, [IE, JG, GR]), 'DA_Annie19_HeroAugment');
  // Keine Helden-Unit, kein Bundle, keine Unit.
  assert.equal(heroBadgeAugment(b19, { ...annie(), characterId: 'DA_Jinx19' }, [IE, JG, GR]), null);
  assert.equal(heroBadgeAugment(null, annie(), [IE, JG, GR]), null);
  assert.equal(heroBadgeAugment(b19, null, [IE, JG, GR]), null);
});

test('Startdaten-Sprache: Helden-Augment nur in Seitensprache + Englisch', () => {
  const sub = { ...b19, augments: { DA_Annie19_HeroAugment: b19.augments.DA_Annie19_HeroAugment } };
  const de = tftAssetsForLang(sub, 'de').augments.DA_Annie19_HeroAugment;
  assert.deepEqual(Object.keys(de.i18n).sort(), ['de', 'en']);
  assert.equal(de.icon, b19.augments.DA_Annie19_HeroAugment.icon);
  // Original bleibt.
  assert.ok(Object.keys(b19.augments.DA_Annie19_HeroAugment.i18n).length >= 6);
});
