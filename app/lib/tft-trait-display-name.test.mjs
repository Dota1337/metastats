// Anzeigename eines Traits (app/lib/tft-cdragon.ts tftTraitDisplayName):
// Riots interne apiName-Suffixe duerfen nicht als Variante erscheinen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tftTraitDisplayName } from './tft-cdragon.ts';

const load = (n) => JSON.parse(readFileSync(new URL(`../../public/tft-assets-${n}.json`, import.meta.url), 'utf8'));
const B19 = load(19);
const B17 = load(17);

test('Set 19: Champion-eigene Traits ohne internen Suffix', () => {
  assert.equal(tftTraitDisplayName(B19, 'DA_Akali_TrueDamage19_UniqueTrait'), 'Freestyle');
  assert.equal(tftTraitDisplayName(B19, 'DA_Seraphine19_IndieTrait'), 'Indie');
  assert.equal(tftTraitDisplayName(B19, 'DA_Seraphine19_RisingStarTrait'), 'Rising Star');
  assert.equal(tftTraitDisplayName(B19, 'DA_Seraphine19_SuperstarTrait'), 'Superstar');
});

test('Set 17: Stargazer-Varianten bleiben (aus dem Beschreibungstext)', () => {
  assert.equal(tftTraitDisplayName(B17, 'TFT17_Stargazer_Wolf'), 'Stargazer · Boar');
  assert.equal(tftTraitDisplayName(B17, 'TFT17_Stargazer_Shield'), 'Stargazer · Altar');
});

test('Set 17: God-Blessed ohne internen Suffix', () => {
  const id = Object.keys(B17.traits).find(k => /EmpoweredHexTrait/.test(k));
  assert.ok(id, 'Trait im Bundle');
  assert.equal(tftTraitDisplayName(B17, id), B17.traits[id].name);
});

test('echte Familie ohne Beschreibungs-Variante behaelt den apiName-Suffix', () => {
  const bundle = { traits: {
    TFT99_Family_Alpha: { name: 'Family', desc: '' },
    TFT99_Family_Beta: { name: 'Family', desc: '' },
  } };
  assert.equal(tftTraitDisplayName(bundle, 'TFT99_Family_Alpha'), 'Family · Alpha');
});

test('Trait fehlt im Bundle: alte Regel (Suffix aus dem apiName)', () => {
  assert.match(tftTraitDisplayName({ traits: {} }, 'TFT99_Family_Gamma'), / · Gamma$/);
});
