// Zaehlregel POOL_RULE_V2 (tft-shop-pool.ts): Set 18 zaehlt wie vorher, in Set 19
// fallen Kopien (aliasOf), Brett-Objekte (shop: false) und Unlock-Units weg.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { deriveUniqueChampsPerCost } from './tft-shop-pool.ts';

const read = (p) => JSON.parse(fs.readFileSync(new URL(p, import.meta.url), 'utf8'));

test('Set 18 (CommunityDragon, ohne neue Felder): unveraendert 14/13/14/14/10 (gemessen 30.11.2026, alte und neue Regel gleich)', () => {
  assert.deepEqual(deriveUniqueChampsPerCost(read('../../public/tft-assets-18.json').champions), { 1: 14, 2: 13, 3: 14, 4: 14, 5: 10 });
});

test('Set-19-Felder: Kopie, Nicht-Laden und Unlock zaehlen nicht', () => {
  const u = (cost, icon, more = {}) => ({ cost, traits: ['T'], icon, ...more });
  const champs = {
    DA_A19: u(1, 'a.png'),
    TFT19_A: u(1, 'a2.png', { aliasOf: 'DA_A19' }),
    DA_B19: u(2, 'b.png'),
    DA_Rakan19: u(5, 'r.png', { unlock: true }),
    DA_Idol19: u(1, 'i.png', { shop: false }),
    DA_C19: u(5, 'c.png', { shop: true }),
    DA_Sona19: u(7, 's.png', { unlock: true }),
  };
  assert.deepEqual(deriveUniqueChampsPerCost(champs), { 1: 1, 2: 1, 3: 0, 4: 0, 5: 1 });
});
