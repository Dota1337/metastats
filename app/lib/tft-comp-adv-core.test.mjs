/**
 * Reiner Kern der Comp-Filter (tft-comp-adv-core.ts): Die Overwolf-App bindet
 * die Datei ein, deshalb darf sie nichts importieren — sonst bricht eine
 * Aenderung der Seite still den Bau der App.
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ADV_DEFAULT, passesAdvanced, topKeysByGames, TOP_FAMILY_LIMIT } from './tft-comp-adv-core.ts';

test('Kern ist importfrei', () => {
  const src = readFileSync(new URL('./tft-comp-adv-core.ts', import.meta.url), 'utf8');
  assert.equal(/^\s*import\s/m.test(src), false);
});

test('Schnitt: 40 meistgespielte, Gleichstand nach Schluessel, unter 41 kein Schnitt', () => {
  const items = Array.from({ length: 42 }, (_, i) => ({ key: `k${String(i).padStart(2, '0')}`, games: 100 }));
  const top = topKeysByGames(items);
  assert.equal(top.size, TOP_FAMILY_LIMIT);
  assert.equal(top.has('k40'), false);
  assert.equal(top.has('k39'), true);
  assert.equal(topKeysByGames(items.slice(0, 40)), null);
});

test('Erweitert: angezeigter Wert zaehlt, fehlende Kosten fallen bei Kosten-Filter heraus', () => {
  const c = { avg: 4.254, top4: 0.5, top1: 0.12, pick: 0.04, games: 500, cost: 2 };
  assert.equal(passesAdvanced(c, { ...ADV_DEFAULT, avgPlaceMax: 4.25 }), true);
  assert.equal(passesAdvanced(c, { ...ADV_DEFAULT, costGroup: 'reroll' }), true);
  assert.equal(passesAdvanced({ ...c, cost: null }, { ...ADV_DEFAULT, costGroup: 'reroll' }), false);
  assert.equal(passesAdvanced({ ...c, pick: null }, { ...ADV_DEFAULT, pickMaxPct: 1 }), true);
});
