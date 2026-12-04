// Auswahlliste der Einheiten gegen die echten Bundles. Anlass 2026-10-03:
// Akali und Master Yi standen in Builder und Explorer doppelt, weil die
// Alias-Kopien (TFT18_* → DA_18_*_AD) mitgezaehlt wurden.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { activeTierByCount, countTier, tftAugmentLocalised, tftPlayableChampions, traitTierMinUnits, traitTierLabel, traitTierSuffix } from './tft-cdragon.ts';

const bundle = (n) => JSON.parse(fs.readFileSync(new URL(`../../public/tft-assets-${n}.json`, import.meta.url), 'utf8'));

const AUGMENT = {
  name: 'Staff', desc: 'Gain <b>2</b>', icon: null, tier: 1,
  i18n: { en: { name: 'Staff', desc: 'Gain <b>2</b>' }, de: { name: 'Stab', desc: 'Erhalte <b>2</b>' } },
};

test('Augment in der Sprache des Besuchers, Text aufbereitet, Rueckfall auf Englisch', () => {
  assert.deepEqual(tftAugmentLocalised(AUGMENT, 'de'), { name: 'Stab', desc: 'Erhalte 2' });
  assert.deepEqual(tftAugmentLocalised(AUGMENT, 'ko'), { name: 'Staff', desc: 'Gain 2' });
  assert.deepEqual(tftAugmentLocalised({ ...AUGMENT, i18n: undefined }, 'de'), { name: 'Staff', desc: 'Gain 2' });
  assert.deepEqual(tftAugmentLocalised(undefined, 'de'), { name: '', desc: '' });
});

test('Augment: Schalter stellt auf Englisch, der Eintrag selbst bleibt englisch', () => {
  const before = process.env.NEXT_PUBLIC_TFT_LOCAL_NAMES;
  process.env.NEXT_PUBLIC_TFT_LOCAL_NAMES = '0';
  try {
    assert.equal(tftAugmentLocalised(AUGMENT, 'de').name, 'Staff');
  } finally {
    if (before === undefined) delete process.env.NEXT_PUBLIC_TFT_LOCAL_NAMES;
    else process.env.NEXT_PUBLIC_TFT_LOCAL_NAMES = before;
  }
  assert.equal(AUGMENT.name, 'Staff');
});

test('Set 18: keine Alias-Kopie in der Auswahl, Quelle bleibt', () => {
  const ids = tftPlayableChampions(bundle(18)).map((x) => x.id);
  assert.equal(ids.filter((id) => id.startsWith('TFT18_')).length, 0);
  assert.ok(ids.includes('DA_18_Akali_AD'));
  assert.ok(ids.includes('DA_18_MasterYi_AD'));
  assert.equal(new Set(ids).size, ids.length);
});

test('Set 18: die Lux-Formen bleiben einzeln waehlbar', () => {
  // Gleiches Bild, aber eigene Traits — darf NICHT zusammengelegt werden.
  const lux = tftPlayableChampions(bundle(18)).filter((x) => /^Lux\b/.test(x.champion.name));
  assert.equal(lux.length, 10);
});

test('Set 18: Alias-Eintraege bleiben im Bundle (alte Builder-Links)', () => {
  const c = bundle(18).champions;
  assert.equal(c.TFT18_Akali?.aliasOf, 'DA_18_Akali_AD');
  assert.equal(c.TFT18_MasterYi?.aliasOf, 'DA_18_MasterYi_AD');
});

test('Set 17: keine Einheit aus einem fremden Set', () => {
  const ids = tftPlayableChampions(bundle(17)).map((x) => x.id);
  assert.ok(ids.length > 0);
  assert.ok(ids.every((id) => id.startsWith('TFT17_')), ids.filter((id) => !id.startsWith('TFT17_')).join(','));
});

// Trait-Stufe → Unit-Zahl (User 18.10.2026: „7 Riftbeast“ statt „Tier 3“).
// Riots tier_current ist die Stufe; das Bundle kennt die Schwellen je Stufe.
const tierBundle = {
  traits: {
    X_Beast: { name: 'Beast', tiers: [3, 5, 7, 10].map((minUnits) => ({ minUnits, style: 1 })) },
    X_Rival: { name: 'Rival', tiers: [1, 1, 2].map((minUnits) => ({ minUnits, style: 1 })) },
    X_Eclipse: { name: 'Eclipse', tiers: [] },
    // Riots Doppel-Stufen (Set 19, scripts/lib/tft-trait-tiers.mjs).
    X_Heart: { name: 'Heartsteel', tiers: [[1, 1], [3, 3], [5, 3], [7, 5], [7, 6, true]].map(([minUnits, style, quest]) => ({ minUnits, style, ...(quest ? { quest } : {}) })) },
    X_TD: { name: 'True Damage', tiers: [[3, 1, 1], [5, 5, 1], [5, 6, 1, true], [3, 1, 2], [5, 5, 2], [5, 6, 2, true]].map(([minUnits, style, section, quest]) => ({ minUnits, style, section, ...(quest ? { quest } : {}) })) },
    X_KDA: { name: 'K/DA', tiers: [[15, 5], [21, 6, true]].map(([minUnits, style, quest]) => ({ minUnits, style, ...(quest ? { quest } : {}) })) },
  },
};
const tr = (k) => (k === 'tft.trait.side' ? '{s}-Seite' : 'Prismatisch');

test('Trait-Stufe: Position im Bundle ergibt die Unit-Zahl', () => {
  assert.deepEqual([1, 2, 3, 4].map((n) => traitTierMinUnits(tierBundle, 'X_Beast', n)), [3, 5, 7, 10]);
  assert.equal(traitTierLabel('{n} {trait}', tierBundle, 'X_Beast', 3), '7 Beast');
  assert.equal(traitTierLabel('{n} {trait}', tierBundle, 'x_beast', 4), '10 Beast');
});

test('Trait-Stufe: keine geratene Zahl', () => {
  for (const n of [0, -1, 5, 2.5, NaN]) assert.equal(traitTierMinUnits(tierBundle, 'X_Beast', n), null, String(n));
  assert.equal(traitTierMinUnits(null, 'X_Beast', 3), null);
  assert.equal(traitTierMinUnits(tierBundle, 'X_Unbekannt', 1), null);
  assert.equal(traitTierMinUnits(tierBundle, 'X_Eclipse', 1), null);
  // Rival 1/1/2: Stufe 2 waere ein zweites „1 Rival“.
  assert.deepEqual([1, 2, 3].map((n) => traitTierMinUnits(tierBundle, 'X_Rival', n)), [1, null, 2]);
  assert.equal(traitTierLabel('{n} {trait}', tierBundle, 'X_Rival', 2), null);
});

test('Doppel-Stufen: Quest und zweite Seite haben eine Zahl, Beschriftung eindeutig', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => traitTierMinUnits(tierBundle, 'X_Heart', n)), [1, 3, 5, 7, 7]);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => traitTierMinUnits(tierBundle, 'X_TD', n)), [3, 5, 5, 3, 5, 5]);
  assert.equal(traitTierLabel('{n} {trait}', tierBundle, 'X_Heart', 4, 'en', tr), '7 Heartsteel');
  assert.equal(traitTierLabel('{n} {trait}', tierBundle, 'X_Heart', 5, 'en', tr), '7 Heartsteel · Prismatisch');
  assert.equal(traitTierLabel('{n} {trait}', tierBundle, 'X_TD', 4, 'en', tr), '3 True Damage · B-Seite');
  assert.equal(traitTierLabel('{n} {trait}', tierBundle, 'X_TD', 3, 'en', tr), '5 True Damage · A-Seite · Prismatisch');
  assert.equal(traitTierSuffix(tr, tierBundle, 'X_TD', 5, true), ' · B');
  assert.equal(traitTierSuffix(tr, tierBundle, 'X_Beast', 2), '');
  // Ohne Uebersetzer wie bisher (alte Aufrufer).
  assert.equal(traitTierLabel('{n} {trait}', tierBundle, 'X_Heart', 5), '7 Heartsteel');
});

test('Stufe aus Unit-Zahl: nie Quest, nur erste Seite (7 Heartsteel = Gold wie im Spiel)', () => {
  const T = (id) => tierBundle.traits[id].tiers;
  assert.equal(activeTierByCount(T('X_Heart'), 7), 3);
  assert.equal(activeTierByCount(T('X_Heart'), 10), 3);
  assert.equal(activeTierByCount(T('X_Heart'), 0), -1);
  assert.equal(activeTierByCount(T('X_TD'), 5), 1);
  assert.equal(activeTierByCount(T('X_TD'), 3), 0);
  assert.equal(activeTierByCount(T('X_KDA'), 24), 0);
  // Gleicher Style: die spaetere Stufe (Elderwood 7 und 9 Gold) wie vorher.
  assert.equal(activeTierByCount([3, 7, 9].map((minUnits, i) => ({ minUnits, style: i ? 5 : 1 })), 9), 2);
  assert.deepEqual(T('X_Heart').map((_, i) => countTier(T('X_Heart'), i)), [true, true, true, true, false]);
  assert.deepEqual(T('X_TD').map((_, i) => countTier(T('X_TD'), i)), [true, true, false, false, false, false]);
  assert.deepEqual(T('X_KDA').map((_, i) => countTier(T('X_KDA'), i)), [true, true]);
});

test('Trait-Stufe: aktuelles Bundle — Schwellen aufsteigend je Abschnitt, Lookup nach Position', () => {
  const setNumber = JSON.parse(fs.readFileSync(new URL('../../public/tft-set.json', import.meta.url), 'utf8')).setNumber;
  const b = bundle(setNumber);
  for (const [id, tr] of Object.entries(b.traits)) {
    const mins = (tr.tiers || []).map((x) => x.minUnits);
    for (const sec of new Set((tr.tiers || []).map((x) => x.section ?? 1))) {
      const m = (tr.tiers || []).filter((x) => (x.section ?? 1) === sec).map((x) => x.minUnits);
      assert.deepEqual(m, [...m].sort((x, y) => x - y), `${id} Abschnitt ${sec}`);
    }
    // Gleiche Zahl im selben Abschnitt nur als Quest-Stufe.
    (tr.tiers || []).forEach((x, i) => {
      const p = tr.tiers[i - 1];
      if (p && (p.section ?? 1) === (x.section ?? 1) && p.minUnits === x.minUnits) assert.ok(x.quest && !p.quest, `${id} Stufe ${i + 1}`);
    });
    mins.forEach((m, i) => {
      const got = traitTierMinUnits(b, id, i + 1);
      assert.ok(got === null || got === m, `${id} Stufe ${i + 1}`);
    });
  }
});
