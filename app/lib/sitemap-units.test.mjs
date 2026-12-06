/**
 * Units der Sitemap (sitemap-units.ts).
 *
 * Warum: am 04.12.2026 fehlte nach einem 502 im Publisher die Units-Liste der
 * Standardansicht (3 Tage) — die Sitemap stand einen Tag ohne Unit-Seiten da.
 * Jetzt springt dieselbe Liste ueber 7, dann 1 Tag ein, mit derselben
 * 100-Spiele-Grenze, und der Ersatz wird nicht 6 Stunden gemerkt.
 *
 * Lauf: npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_UNIT_GAMES, UNIT_SITEMAP_DAYS, loadUnitRows, unitSitemapIds } from './sitemap-units.ts';
import { PRIMARY_DAYS, SNAPSHOT_MATRIX } from './snapshot-matrix.ts';
import { TFT_DEFAULT_BUCKET } from './tft-tier-bucket.ts';

const champions = { TFT19_Ahri: {}, TFT19_Jinx: {}, TFT19_Summon: {} };

test('Grenze: 100 Spiele, nur Units aus dem Bundle', () => {
  assert.equal(MIN_UNIT_GAMES, 100);
  const units = [
    { characterId: 'TFT19_Ahri', games: 100 },
    { characterId: 'TFT19_Jinx', games: 99 },
    { characterId: 'TFT19_Summon', games: 5000 },
    { characterId: 'TFT18_Alt', games: 9000 },
    { characterId: undefined, games: 500 },
    { characterId: 'TFT19_Ahri' },
  ];
  assert.deepEqual(unitSitemapIds(units, champions), ['TFT19_Ahri', 'TFT19_Summon']);
  assert.deepEqual(unitSitemapIds(units, {}), []);
});

test('Standardansicht vorhanden: nur 3 Tage gelesen, darf gemerkt werden', async () => {
  const asked = [];
  const r = await loadUnitRows(async (days) => { asked.push(days); return { units: [{ characterId: 'TFT19_Ahri', games: 300 }] }; });
  assert.deepEqual(asked, [3]);
  assert.equal(r.days, 3);
  assert.equal(r.keep, true);
});

test('Standardansicht fehlt (Fall 04.12.): 7 Tage springen ein, nicht merken', async () => {
  const asked = [];
  const r = await loadUnitRows(async (days) => {
    asked.push(days);
    return days === 7 ? { units: [{ characterId: 'TFT19_Jinx', games: 700 }] } : null;
  });
  assert.deepEqual(asked, [3, 7]);
  assert.equal(r.days, 7);
  assert.equal(r.keep, false);
  assert.deepEqual(unitSitemapIds(r.units, champions), ['TFT19_Jinx']);
});

test('3 und 7 Tage fehlen oder werfen: 1 Tag, leere Liste zaehlt als fehlend', async () => {
  const asked = [];
  const r = await loadUnitRows(async (days) => {
    asked.push(days);
    if (days === 3) throw new Error('Zeitlimit');
    if (days === 7) return { units: [] };
    return { units: [{ characterId: 'TFT19_Ahri', games: 120 }] };
  });
  assert.deepEqual(asked, [3, 7, 1]);
  assert.equal(r.days, 1);
  assert.equal(r.keep, false);
});

test('nichts da: null', async () => {
  assert.equal(await loadUnitRows(async () => null), null);
  assert.equal(await loadUnitRows(async () => ({ units: 'kaputt' })), null);
  assert.equal(await loadUnitRows(async () => undefined), null);
});

test('Ersatz-Fenster liegen im Publisher-Vorrat (Units, alle Regionen, Standard-Rang, aktueller Patch)', () => {
  assert.deepEqual([...UNIT_SITEMAP_DAYS].sort(), [...PRIMARY_DAYS].sort());
  const perms = SNAPSHOT_MATRIX.units.permutations;
  for (const days of UNIT_SITEMAP_DAYS) {
    assert.ok(perms.some(p => p.patch === 'current' && p.region === 'all' && p.days === days
      && p.bucket === TFT_DEFAULT_BUCKET && p.minGames === 0 && !p.optional), `units all/${days}d/${TFT_DEFAULT_BUCKET} fehlt`);
  }
});
