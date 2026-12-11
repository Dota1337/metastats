// Spiele je Patch (0132) nur fuer die Anzeige — Welle 1, 11.12.2026.
// Zahlen gemessen 11.12.2026 auf Supabase (get_tft_patch_games(30) und 0045).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patchGamesFromRows, withPatchGames, patchGamesKey } from './tft-patch-games.ts';
import { establishedPatches, PATCH_MIN_GAMES } from './snapshot-matrix.ts';

const ROWS = [
  { patch: '19.1b', set_number: 19, games: '427841' },
  { patch: '19.1', set_number: 19, games: 72752 },
  { patch: '18.7', set_number: 18, games: null },
  { patch: '18.6', set_number: 18, games: 0 },
];

test('Spiele je Patch: Text und Zahl, null und 0 fehlen', () => {
  const m = patchGamesFromRows(ROWS);
  assert.equal(m.get(patchGamesKey('19.1b', 19)), 427841);
  assert.equal(m.get(patchGamesKey('19.1', 19)), 72752);
  assert.equal(m.has(patchGamesKey('18.7', 18)), false);
  assert.equal(m.has(patchGamesKey('18.6', 18)), false);
  assert.equal(patchGamesFromRows(null).size, 0);
  assert.equal(patchGamesFromRows([{ patch: 1, set_number: 19, games: 5 }, null]).size, 0);
});

test('Patchliste: games daneben, total_matches unveraendert, unbekannt = null', () => {
  const patches = [
    { patch: '19.1b', set_number: 19, first_day: '2026-12-03', last_day: '2026-12-08', total_matches: 3498072 },
    { patch: '18.7', set_number: 18, first_day: '2026-11-17', last_day: '2026-11-30', total_matches: 2760696 },
  ];
  const out = withPatchGames(patches, patchGamesFromRows(ROWS));
  assert.equal(out[0].games, 427841);
  assert.equal(out[0].total_matches, 3498072);
  assert.equal(out[1].games, null);
  assert.equal(withPatchGames(patches, new Map())[0].games, null, 'Abfrage gescheitert → „—“, nie die Bretter');
});

test('Waechter: establishedPatches rechnet nur mit total_matches (Bretter), nie mit games', () => {
  // Ein frischer Patch mit wenigen Brettern bleibt draussen, egal was games sagt.
  const thin = { patch: '19.2', set_number: 19, total_matches: PATCH_MIN_GAMES - 1, games: 10 * PATCH_MIN_GAMES };
  const full = { patch: '19.1c', set_number: 19, total_matches: PATCH_MIN_GAMES * 5, games: 1 };
  const got = establishedPatches([thin, full]).map(p => p.patch);
  assert.ok(!got.includes('19.2'), 'games hebt keinen Patch ueber die Grenze');
  assert.ok(got.includes('19.1c'), 'kleines games wirft keinen Patch hinaus');
});
