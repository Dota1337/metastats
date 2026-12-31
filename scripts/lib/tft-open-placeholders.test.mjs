// Rohtexte und Werte aus CommunityDragon (cdragon/tft/en_us.json, 31.12.2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dropOpenPlaceholders } from './tft-open-placeholders.mjs';
import { resolveDescPlaceholders, unresolvedVars } from '../fetch-tft-assets.mjs';

test('offene Verweise fallen weg, Schluesselwoerter und Leeres bleiben', () => {
  assert.equal(dropOpenPlaceholders('a{Augment.Variant.X}b'), 'a b');
  assert.equal(dropOpenPlaceholders('enters {{TFT17_SpaceGroove_TheGroove}} for'), 'enters {{TFT17_SpaceGroove_TheGroove}} for');
  assert.equal(dropOpenPlaceholders(''), '');
  assert.equal(dropOpenPlaceholders(undefined), undefined);
});

test('Datenlauf: Verweis ohne Wert verschwindet vor der Leerzeichen-Regel', () => {
  assert.equal(
    resolveDescPlaceholders('Roll 3 dice. Gain rewards based on their total.{Augment.Variant.MagicRoll.Reward}', { EggTurns: 3 }),
    'Roll 3 dice. Gain rewards based on their total.',
  );
  assert.equal(
    resolveDescPlaceholders("Allies with that trait gain @AttackspeedMinusOne*100@% Attack Speed.{Augment.Variant.WeStickTogether.Tooltip} {Augment.Variant.WeStickTogether.Trait}Into The Arcane Tactician's Crown, 2025", { AttackspeedMinusOne: 0.25 }),
    "Allies with that trait gain 25% Attack Speed. Into The Arcane Tactician's Crown, 2025",
  );
  assert.equal(
    resolveDescPlaceholders('the holder enters {{TFT17_SpaceGroove_TheGroove}} for @GrooveDuration@ seconds.', { GrooveDuration: 2.5 }),
    'the holder enters {{TFT17_SpaceGroove_TheGroove}} for 2.5 seconds.',
  );
});

test('Datenlauf: Plus-Stufen lesen ihren eigenen Wert', () => {
  assert.equal(
    resolveDescPlaceholders('Gain @NumGold+@ gold and @InstantXP+@ XP now.', { 'InstantXP+': 10, NumGold: 3, 'NumGold+': 4 }),
    'Gain 4 gold and 10 XP now.',
  );
  assert.equal(resolveDescPlaceholders('Gain @Unbekannt+@ gold', {}), 'Gain gold', 'ohne Wert keine erfundene Zahl');
});

test('Datenlauf: Prozente behalten ihre Nachkommastelle', () => {
  assert.equal(resolveDescPlaceholders('@A*100@% and @B*100@% and @C*100@%', { A: 0.015, B: 0.004, C: 0.035 }), '1.5% and 0.4% and 3.5%');
  assert.equal(resolveDescPlaceholders('@A*100@%', { A: 0.07 }), '7%', 'Rechenrest 7.000000000000001 faellt weg');
});

test('Datenlauf: fehlende Werte werden benannt', () => {
  assert.deepEqual(unresolvedVars('Gain @NumGold+@ gold, @A*100@% and @Weg@ and @Weg@', { 'numgold+': 4, A: 0.1 }), ['Weg']);
  assert.deepEqual(unresolvedVars('ohne Platzhalter', undefined), []);
});
