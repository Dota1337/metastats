// Trait-Stufen wie im Spiel (tft-trait-tiers.mjs). Rohwerte gemessen 04.12.2026:
// MetaTFT-Lookup (Effekte stabil nach minUnits sortiert, kaputte maxUnits),
// tactics.tools-Zeilen in Riots Reihenfolge, Riot-Spiele 03.12. als Sollwert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STYLE_FROM_METATFT } from './tft-metatft-source.mjs';
import { markQuestTiers, questTraitIds, riotOrderTiers, sectionEnds, withSections } from './tft-trait-tiers.mjs';

// "min-max/style" → MetaTFT-Effekt
const fx = (s) => s.split(' ').map((p) => {
  const [range, st] = p.split('/s');
  const [min, max] = range.split('-').map(Number);
  return { minUnits: min, maxUnits: max, style: Number(st) };
});
const shape = (tiers) => tiers.map((t) => [t.minUnits, t.maxUnits, t.style, t.section ?? 0]);

test('Heartsteel: 7 Gold + 7 Prismatisch wie Riot (Stufe 4 Gold, Stufe 5 Prismatisch)', () => {
  const r = riotOrderTiers(fx('1-2/s1 3-4/s3 5-6/s3 7-6/s4 7-300/s5'), [1, 3, 5, 7, 7], STYLE_FROM_METATFT);
  assert.equal(r.dup, true);
  assert.deepEqual(shape(r.tiers), [[1, 2, 1, 0], [3, 4, 3, 0], [5, 6, 3, 0], [7, null, 5, 0], [7, 300, 6, 0]]);
  assert.deepEqual(r.unknownStyles, []);
});

test('Pentakill: 7 Gold + 7 Prismatisch', () => {
  const r = riotOrderTiers(fx('3-4/s1 5-6/s3 7-6/s4 7-1000/s5'), [3, 5, 7, 7], STYLE_FROM_METATFT);
  assert.deepEqual(shape(r.tiers), [[3, 4, 1, 0], [5, 6, 3, 0], [7, null, 5, 0], [7, 1000, 6, 0]]);
});

test('True Damage: A-Seite 3/5/5 und B-Seite 3/5/5, Farben je Stelle wie Riot', () => {
  const r = riotOrderTiers(fx('3-2/s1 3-4/s1 5-4/s4 5-4/s5 5-4/s4 5-1000/s5'), [3, 5, 5, 3, 5, 5], STYLE_FROM_METATFT);
  assert.deepEqual(r.tiers.map((t) => t.minUnits), [3, 5, 5, 3, 5, 5]);
  assert.deepEqual(r.tiers.map((t) => t.style), [1, 5, 6, 1, 5, 6]);
  assert.deepEqual(r.tiers.map((t) => t.section), [1, 1, 1, 2, 2, 2]);
  assert.deepEqual(sectionEnds({ TD: { tiers: r.tiers } }), { TD: [3, 3, 3, 6, 6, 6] });
});

test('ohne Doppel: alter Weg (dup false); Zeilen passen nicht: tiers null', () => {
  assert.deepEqual(riotOrderTiers(fx('3-4/s1 5-6/s3 7-9/s4 10-1000/s5'), [3, 5, 7, 10], STYLE_FROM_METATFT), { dup: false });
  assert.deepEqual(riotOrderTiers(fx('1-2/s1 7-6/s4 7-300/s5'), [1, 7], STYLE_FROM_METATFT), { dup: true, tiers: null });
  assert.deepEqual(riotOrderTiers(fx('1-2/s1 7-6/s4 7-300/s5'), [], STYLE_FROM_METATFT), { dup: true, tiers: null });
});

test('withSections: nur bei mindestens zwei Abschnitten, alte Sets bitgleich', () => {
  const plain = [{ minUnits: 2 }, { minUnits: 4 }];
  assert.equal(withSections(plain), plain);
  // Set-18-Rival 1/1/2: keine fallende Zahl, also kein Abschnitt.
  const rival = [{ minUnits: 1 }, { minUnits: 1 }, { minUnits: 2 }];
  assert.equal(withSections(rival), rival);
  assert.deepEqual(sectionEnds({ R: { tiers: rival }, P: { tiers: plain } }), {});
});

test('Quest-Stufen: Riot Data Dragon zuerst, sonst Bundle-Text; nur Prismatisch markiert', () => {
  const augments = {
    DA_19_HeartsteelPrismaticTour: { traits: ['HS'], desc: 'egal' },
    DA_19_KDAPrismaticTour: { traits: ['KDA'], desc: 'Prismatic Quest: Reach 21 star levels' },
    DA_19_Zwei: { traits: ['HS', 'KDA'], desc: 'Prismatic Quest' },
    DA_19_Sonst: { traits: ['PK'], desc: 'Gain 2 gold' },
  };
  const dd = { DA_19_HeartsteelPrismaticTour: { description: 'Prismatic Quest: field 7 Heartsteel' } };
  const ids = questTraitIds(augments, dd);
  assert.deepEqual([...ids].sort(), [['HS', 'riot'], ['KDA', 'bundle-text']]);
  // Riot sagt „kein Quest“ → Bundle-Text zaehlt dann nicht.
  assert.equal(questTraitIds({ A: { traits: ['X'], desc: 'Prismatic Quest' } }, { A: { description: 'Gain gold' } }).size, 0);

  const traits = {
    HS: { tiers: [{ minUnits: 7, style: 5 }, { minUnits: 7, style: 6, quest: true }] },
    KDA: { tiers: [{ minUnits: 15, style: 5 }, { minUnits: 21, style: 6 }] },
    PK: { tiers: [{ minUnits: 7, style: 6, quest: true }] },
    TD: { tiers: [{ minUnits: 5, style: 5 }] },
  };
  const r = markQuestTiers(traits, new Map([['HS', 'riot'], ['KDA', 'riot'], ['TD', 'riot']]));
  assert.equal(r.marked, 2);
  assert.deepEqual(r.withoutTier, ['TD']);
  assert.deepEqual(traits.HS.tiers.map((t) => !!t.quest), [false, true]);
  assert.deepEqual(traits.KDA.tiers.map((t) => !!t.quest), [false, true]);
  assert.equal(traits.PK.tiers[0].quest, undefined, 'alte Markierung ohne Quest-Augment faellt weg');
});
