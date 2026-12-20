import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeRefreshed } from './tft-profile-refresh.ts';

const shown = {
  summoner: { name: 'A#1', puuid: 'p', profileIconId: 5, summonerLevel: 80, tier: 'GOLD', rank: 'II' },
  ranked: { tier: 'GOLD', rank: 'II', leaguePoints: 40, wins: 10, losses: 9 },
  rankedSet: 19, ladder: { place: 900, total: 5000 }, matchIds: ['M1'], region: 'euw1', banner: 'tft-01',
};
const fresh = {
  summoner: { name: 'A#1', puuid: 'p', profileIconId: 6, summonerLevel: 81, tier: 'GOLD', rank: 'I' },
  ranked: { tier: 'GOLD', rank: 'I', leaguePoints: 3, wins: 11, losses: 9 },
  rankedSet: 19, ladder: { place: 700, total: 5001 }, matchIds: ['M2', 'M1'], region: 'euw1', banner: null,
};

test('alles geliefert: neuer Stand, eigenes Banner bleibt', () => {
  const r = mergeRefreshed(shown, fresh);
  assert.deepEqual([r.ranked, r.ladder, r.matchIds, r.summoner.summonerLevel], [fresh.ranked, fresh.ladder, fresh.matchIds, 81]);
  assert.equal(r.banner, 'tft-01');
  assert.equal(mergeRefreshed({ ...shown, banner: undefined }, fresh).banner, null);
});

test('Riot-Aussetzer: Rang, Platz, Spiele und Bild bleiben stehen', () => {
  const none = { ...fresh, summoner: { ...fresh.summoner, profileIconId: null, summonerLevel: null, tier: null, rank: null }, ranked: null, ladder: null, matchIds: [], missing: ['summoner', 'ranked', 'matches'] };
  const r = mergeRefreshed(shown, none);
  assert.deepEqual([r.ranked, r.ladder, r.matchIds, r.summoner], [shown.ranked, shown.ladder, shown.matchIds, shown.summoner]);
});

test('Platz unbekannt: alter Platz nur bei gleichem Rang', () => {
  const { ladder: _, ...noPlace } = fresh;
  assert.equal(mergeRefreshed(shown, noPlace).ladder, undefined);
  assert.deepEqual(mergeRefreshed(shown, { ...noPlace, ranked: { ...shown.ranked } }).ladder, shown.ladder);
});

test('Rang verloren (Riot meldet ausdruecklich keinen)', () => {
  const r = mergeRefreshed(shown, { ...fresh, ranked: null, ladder: null });
  assert.deepEqual([r.ranked, r.ladder], [null, null]);
});
