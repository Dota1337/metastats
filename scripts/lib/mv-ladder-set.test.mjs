import { test } from 'node:test';
import assert from 'node:assert/strict';
import { regionLadderSet, playerLadderSet, LADDER_MIN_PAIRS } from './mv-ladder-set.mjs';

const mk = (n, lastSet, prev, now) => {
  const players = [];
  const entries = new Map();
  for (let i = 0; i < n; i++) {
    players.push({ puuid: `p${i}`, lastSet, gamesPlayed: prev });
    if (now != null) entries.set(`p${i}`, { games: now });
  }
  return { players, entries };
};

test('vn2-Fall: Rangliste zaehlt weiter → altes Set', () => {
  const { players, entries } = mk(50, 18, 300, 322);
  const r = regionLadderSet({ currentSet: 19, players, entries, entriesLoaded: true });
  assert.equal(r.set, 18);
  assert.equal(r.reason, 'ladder-continues');
  assert.equal(r.pairs, 50);
});

test('Rangliste neu gestartet (Zaehler faellt) → neues Set', () => {
  const { players, entries } = mk(50, 18, 300, 12);
  assert.equal(regionLadderSet({ currentSet: 19, players, entries, entriesLoaded: true }).set, 19);
});

test('gleicher Zaehler (nicht gespielt) zaehlt als weiterlaufend', () => {
  const { players, entries } = mk(20, 18, 300, 300);
  assert.equal(regionLadderSet({ currentSet: 19, players, entries, entriesLoaded: true }).set, 18);
});

test('Region schon im neuen Set → bleibt neu', () => {
  const { players, entries } = mk(50, 19, 40, 45);
  const r = regionLadderSet({ currentSet: 19, players, entries, entriesLoaded: true });
  assert.equal(r.set, 19);
  assert.equal(r.pairs, 0);
});

test('zu wenige Vergleiche → neues Set', () => {
  const { players, entries } = mk(LADDER_MIN_PAIRS - 1, 18, 300, 322);
  assert.equal(regionLadderSet({ currentSet: 19, players, entries, entriesLoaded: true }).reason, 'few-pairs');
});

test('Abruf gescheitert: beim zuletzt geschriebenen Set bleiben', () => {
  const old = mk(30, 18, 300, null);
  assert.equal(regionLadderSet({ currentSet: 19, players: old.players, entries: new Map(), entriesLoaded: false }).set, 18);
  const mixed = [...old.players, { puuid: 'x', lastSet: 19, gamesPlayed: 3 }];
  assert.equal(regionLadderSet({ currentSet: 19, players: mixed, entries: new Map(), entriesLoaded: false }).set, 19);
  assert.equal(regionLadderSet({ currentSet: 19, players: [], entries: new Map(), entriesLoaded: false }).set, 19);
});

test('Mehrheit entscheidet, fehlende Zaehler zaehlen nicht', () => {
  const players = [];
  const entries = new Map();
  for (let i = 0; i < 10; i++) { players.push({ puuid: `a${i}`, lastSet: 18, gamesPlayed: 200 }); entries.set(`a${i}`, { games: i < 4 ? 210 : 5 }); }
  players.push({ puuid: 'n', lastSet: 18, gamesPlayed: null });
  entries.set('n', { games: 999 });
  const r = regionLadderSet({ currentSet: 19, players, entries, entriesLoaded: true });
  assert.deepEqual([r.set, r.pairs, r.continuing], [19, 10, 4]);
});

test('Einzelspieler (Aktualisieren-Knopf)', () => {
  assert.equal(playerLadderSet({ currentSet: 19, lastSet: 18, lastGames: 300, games: 305 }), 18);
  assert.equal(playerLadderSet({ currentSet: 19, lastSet: 18, lastGames: 300, games: 8 }), 19);
  assert.equal(playerLadderSet({ currentSet: 19, lastSet: 19, lastGames: 8, games: 20 }), 19);
  assert.equal(playerLadderSet({ currentSet: 19, lastSet: null, lastGames: null, games: 20 }), 19);
  assert.equal(playerLadderSet({ currentSet: 19, lastSet: 18, lastGames: null, games: 20 }), 19);
  assert.equal(playerLadderSet({ currentSet: 19, lastSet: 17, lastGames: 100, games: 200 }), 19);
});
