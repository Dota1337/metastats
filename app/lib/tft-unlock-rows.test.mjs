// Zeilen der Unlock-Seite: Formen zusammenzaehlen, Akali-Zwillinge trennen.
// Kennungen wie im Set-19-Bundle (Generalprobe 01.12.2026), Zahlen nur zum Rechnen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unlockLabels, unlockRowsOf } from './tft-unlock-rows.ts';

const info = { level: null, texts: { en: ['x'] }, keys: [] };
const assets = {
  champions: {
    DA_Sona19: { name: 'Sona', cost: 7, traits: ['Collab'], unlock: true, unlockInfo: { ...info, level: 10 } },
    DA_Sona19_KDA: { name: 'Sona', cost: 7, traits: ['K/DA'], unlock: true, aliasOf: 'DA_Sona19' },
    DA_Sona19_Pentakill: { name: 'Sona', cost: 7, traits: ['Pentakill'], unlock: true, aliasOf: 'DA_Sona19' },
    DA_AkaliKDA19: { name: 'Akali', cost: 5, traits: ['K/DA', 'Slayer'], unlock: true, unlockInfo: info },
    DA_Akali_TrueDamage19: { name: 'Akali', cost: 5, traits: ['True Damage', 'Slayer'], unlock: true, unlockInfo: info },
    DA_Akali_TrueDamage19_3StarCopy: { name: 'Akali', cost: 5, traits: ['True Damage'], unlock: true, aliasOf: 'DA_Akali_TrueDamage19' },
    DA_Seraphine19_Indie: { name: 'Seraphine', cost: 2, traits: [], unlock: true, unlockInfo: info },
    DA_Thresh19: { name: 'Thresh', cost: 4, traits: [], unlock: true },            // ohne Bedingung: keine Zeile
    DA_Ahri19: { name: 'Ahri', cost: 3, traits: [] },                               // keine Unlock-Unit
  },
};

test('Formen zaehlen zur Haupt-Kennung, gewichtet nach Spielen, Gross/Klein egal', () => {
  const rows = unlockRowsOf(assets, [
    { characterId: 'DA_Sona19_KDA', games: 300, avgPlacement: 4, top4Rate: 0.5, pickRate: 0.01 },
    { characterId: 'da_sona19_pentakill', games: 100, avgPlacement: 2, top4Rate: 0.9, pickRate: 0.005 },
    { characterId: 'DA_Akali_TrueDamage19_3StarCopy', games: 10, avgPlacement: 1, top4Rate: 1, pickRate: null },
    { characterId: 'DA_Ahri19', games: 999, avgPlacement: 4.5, top4Rate: 0.4, pickRate: 0.3 },
  ]);
  const by = Object.fromEntries(rows.map(r => [r.id, r]));
  assert.deepEqual(Object.keys(by).sort(), ['DA_AkaliKDA19', 'DA_Akali_TrueDamage19', 'DA_Seraphine19_Indie', 'DA_Sona19']);
  assert.equal(by.DA_Sona19.games, 400);
  assert.equal(by.DA_Sona19.avgPlacement, 3.5);
  assert.equal(by.DA_Sona19.top4Rate.toFixed(3), '0.600');
  assert.equal(by.DA_Sona19.pickRate.toFixed(3), '0.015');
  assert.equal(by.DA_Akali_TrueDamage19.games, 10);
  assert.equal(by.DA_Akali_TrueDamage19.pickRate, null);
  // Ohne Spiele: Werte fehlen, die Zeile bleibt (Bedingung zum Set-Start).
  assert.deepEqual([by.DA_AkaliKDA19.games, by.DA_AkaliKDA19.avgPlacement, by.DA_AkaliKDA19.pickRate], [0, null, null]);
  assert.equal(unlockRowsOf(null, []).length, 0);
});

test('gleicher Name zweimal: eigene Synergie dazu, sonst nur der Name', () => {
  const rows = unlockRowsOf(assets, []);
  const labels = unlockLabels(rows, r => r.ch.name, tr => tr.toUpperCase());
  assert.equal(labels.get('DA_AkaliKDA19'), 'Akali (K/DA)');
  assert.equal(labels.get('DA_Akali_TrueDamage19'), 'Akali (TRUE DAMAGE)');
  assert.equal(labels.get('DA_Sona19'), 'Sona');
});
