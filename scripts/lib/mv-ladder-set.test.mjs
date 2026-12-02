import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skipEmptyLists } from './mv-ladder-set.mjs';
import { regionLadderSet, playerLadderSet, ladderSetFromDb, skipRegionRun, LADDER_MIN_PAIRS } from './mv-ladder-set.mjs';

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

// Rangliste fuer /tft/rising (02.12.2026: 180.364 Set-18-Zeilen als Set 19).
const fakeDb = ({ oldDay = '2026-11-22', hasNew = false, rows = [], fail = false } = {}) => {
  const calls = [];
  return {
    calls,
    query: async (sql, params) => {
      calls.push({ sql, params });
      if (fail) throw new Error('DB weg');
      return /has_new/.test(sql) ? { rows: [{ old_day: oldDay, has_new: hasNew }] } : { rows };
    },
  };
};
const stored = (n, games) => Array.from({ length: n }, (_, i) => ({ puuid: `p${i}`, games }));
const fresh = (n, games) => new Map(Array.from({ length: n }, (_, i) => [`p${i}`, { games }]));
const euw = { region: 'euw1', today: '2026-12-02', currentSet: 19 };

test('Rangliste: Region noch nicht zurueckgesetzt → altes Set, Vergleich mit dem aeltesten alten Tag', async () => {
  const db = fakeDb({ rows: stored(50, 180) });
  const r = await ladderSetFromDb(db, { ...euw, entries: fresh(50, 191) });
  assert.deepEqual([r.set, r.pairs, r.reason], [18, 50, 'ladder-continues']);
  assert.match(db.calls[0].sql, /min\(day\)/);
  assert.deepEqual(db.calls[0].params, [18, 'euw1', 19, '2026-12-02']);
  assert.deepEqual(db.calls[1].params, [18, 'euw1', '2026-11-22']);
});

test('Rangliste: zurueckgesetzt → neues Set, wenige Paare ebenso', async () => {
  const r = await ladderSetFromDb(fakeDb({ rows: stored(50, 180) }), { ...euw, entries: fresh(50, 9) });
  assert.deepEqual([r.set, r.reason], [19, 'ladder-reset']);
  const few = await ladderSetFromDb(fakeDb({ rows: stored(50, 180) }), { ...euw, entries: fresh(2, 191) });
  assert.deepEqual([few.set, few.reason], [19, 'few-pairs']);
});

test('Rangliste: schon im neuen Set oder keine alten Zeilen → neues Set ohne grosse Abfrage', async () => {
  for (const [opts, reason] of [[{ hasNew: true }, 'already-new'], [{ oldDay: null }, 'no-old']]) {
    const db = fakeDb(opts);
    const r = await ladderSetFromDb(db, { ...euw, entries: fresh(50, 400) });
    assert.deepEqual([r.set, r.reason, db.calls.length], [19, reason, 1]);
  }
});

test('Rangliste: leere Liste fragt die DB nicht, DB-Fehler wird geworfen', async () => {
  const db = fakeDb();
  assert.equal((await ladderSetFromDb(db, { ...euw, entries: new Map() })).reason, 'empty');
  assert.equal(db.calls.length, 0);
  await assert.rejects(ladderSetFromDb(fakeDb({ fail: true }), { ...euw, entries: fresh(5, 1) }), /DB weg/);
});

test('leere Rangliste nach dem Reset: Region wird uebersprungen, altes Set bleibt', () => {
  const old = mk(30, 18, 300, null);
  const r = regionLadderSet({ currentSet: 19, players: old.players, entries: new Map(), entriesLoaded: false });
  assert.equal(skipRegionRun({ regionSet: r.set, currentSet: 19, entryCount: 0 }), true);
});

test('Region laeuft im alten Set weiter (Eintraege da): nicht ueberspringen', () => {
  const { players, entries } = mk(50, 18, 300, 322);
  const r = regionLadderSet({ currentSet: 19, players, entries, entriesLoaded: true });
  assert.equal(skipRegionRun({ regionSet: r.set, currentSet: 19, entryCount: entries.size }), false);
});

test('Region schon im neuen Set, Listen ausgefallen: nicht ueberspringen (wie bisher)', () => {
  const players = [{ puuid: 'x', lastSet: 19, gamesPlayed: 3 }];
  const r = regionLadderSet({ currentSet: 19, players, entries: new Map(), entriesLoaded: false });
  assert.equal(skipRegionRun({ regionSet: r.set, currentSet: 19, entryCount: 0 }), false);
});

test('skipEmptyLists: leere Listen und alte Staende rechnen nie', () => {
  const o = { regionSet: 19, entryCount: 0, entriesLoaded: true, lastSets: [19, 19] };
  assert.equal(skipEmptyLists(o), true);                                                   // geladen und leer
  assert.equal(skipEmptyLists({ ...o, entryCount: 1 }), false);
  assert.equal(skipEmptyLists({ ...o, entriesLoaded: false }), false);                     // Ausfall mitten im Set
  assert.equal(skipEmptyLists({ ...o, entriesLoaded: false, lastSets: [18, null] }), true); // nur alte Staende
  assert.equal(skipEmptyLists({ ...o, entriesLoaded: false, lastSets: [] }), true);
});
