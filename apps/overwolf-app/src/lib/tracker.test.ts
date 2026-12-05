import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RosterRow } from './store.ts';
import {
  trackRows, matchupCheck, predictionAllowed, lockCount, roundIndex, isMe, lockedOpponents, scheduledPvp, scoreboardMarks, type TrackInput,
} from './tracker.ts';

const names = ['Me#EUW', 'A#EUW', 'B#EUW', 'C#EUW', 'D#EUW', 'E#EUW', 'F#EUW', 'G#EUW'];
const roster = (dead: string[] = []): RosterRow[] => names.map(name => ({ name, health: dead.includes(name) ? 0 : 50, rank: null }));
const base: TrackInput = { pvp: {}, roster: roster(), stage: null, roundKind: null, queueId: 1100, me: 'Me#EUW' };
const row = (rows: ReturnType<typeof trackRows>['rows'], n: string) => rows.find(r => r.name === n)!;

test('lockCount und Vorhersage-Grenzen', () => {
  // Gemessen an 20 Spielen (348 Kampfrunden): 4/3/2/2/1/1 bei 8…3 Lebenden.
  assert.deepEqual([8, 7, 6, 5, 4, 3, 2].map(lockCount), [4, 3, 2, 2, 1, 1, 0]);
  assert.equal(predictionAllowed(1100, 8, 8), true);
  assert.equal(predictionAllowed(1160, 8, 8), false);   // Double Up
  assert.equal(predictionAllowed(1100, 8, 3), true);
  assert.equal(predictionAllowed(1100, 8, 2), false);
  assert.equal(predictionAllowed(null, 8, 8), false);   // unbekannter Modus (Double Up hat auch 8)
  assert.equal(predictionAllowed(1100, 6, 6), false);
});

test('Ohne Kampf: alle „noch nicht“, ich selbst fehlt', () => {
  const { rows } = trackRows(base);
  assert.equal(rows.length, 7);
  assert.ok(rows.every(r => r.status === 'never'));
  assert.equal(rows.some(r => r.name === 'Me#EUW'), false);
});

test('8 Lebende: Gegner der letzten 4 Kampfrunden unwahrscheinlich, Rest „vor N Runden“', () => {
  const pvp = { '2-1': 'A#EUW', '2-2': 'B#EUW', '2-3': 'C#EUW', '2-5': 'D#EUW', '2-6': 'E#EUW' };
  const { rows, lock } = trackRows({ ...base, pvp, stage: '2-7', roundKind: 'pve' });
  assert.equal(lock, 4);
  assert.deepEqual(row(rows, 'E#EUW'), { name: 'E#EUW', status: 'unlikely', roundsAgo: 1, hp: 50, dead: false });
  assert.equal(row(rows, 'B#EUW').status, 'unlikely');
  assert.equal(row(rows, 'B#EUW').roundsAgo, 4);
  assert.equal(row(rows, 'A#EUW').status, 'ago');
  assert.equal(row(rows, 'A#EUW').roundsAgo, 5);
  assert.equal(row(rows, 'F#EUW').status, 'never');
});

test('Laufender Kampf: „dran“, Abstand zaehlt ab dem laufenden', () => {
  const pvp = { '3-1': 'A#EUW', '3-2': 'B#EUW', '3-3': 'C#EUW' };
  const { rows } = trackRows({ ...base, pvp, stage: '3-3', roundKind: 'pvp' });
  assert.equal(row(rows, 'C#EUW').status, 'now');
  assert.equal(row(rows, 'B#EUW').roundsAgo, 1);
  assert.equal(row(rows, 'A#EUW').roundsAgo, 2);
});

test('Weniger Lebende: kuerzere Sperre; Tote nie „unwahrscheinlich“', () => {
  const pvp = { '4-1': 'A#EUW', '4-2': 'B#EUW', '4-3': 'C#EUW' };
  const dead = ['E#EUW', 'F#EUW', 'G#EUW']; // 5 Lebende → 2 Kaempfe gesperrt
  const { rows, lock } = trackRows({ ...base, pvp, roster: roster(dead), stage: '4-4', roundKind: 'carousel' });
  assert.equal(lock, 2);
  assert.equal(row(rows, 'C#EUW').status, 'unlikely');
  assert.equal(row(rows, 'B#EUW').status, 'unlikely');
  assert.equal(row(rows, 'A#EUW').status, 'ago');
  assert.equal(row(rows, 'E#EUW').dead, true);
});

test('Double Up und ≤2 Lebende: nur Fakten', () => {
  const pvp = { '2-1': 'A#EUW', '2-2': 'B#EUW' };
  const du = trackRows({ ...base, pvp, queueId: 1160, stage: '2-3', roundKind: 'pve' });
  assert.equal(du.predicted, false);
  assert.ok(du.rows.every(r => r.status !== 'unlikely'));
  const few = trackRows({ ...base, pvp, roster: roster(['B#EUW', 'C#EUW', 'D#EUW', 'E#EUW', 'F#EUW', 'G#EUW']), stage: '2-3', roundKind: 'pve' });
  assert.equal(few.predicted, false);
});

test('Ohne Spielerliste: Namen aus den Kaempfen', () => {
  const { rows } = trackRows({ ...base, roster: [], pvp: { '2-1': 'A#EUW' }, stage: '2-2', roundKind: 'pve' });
  assert.deepEqual(rows.map(r => r.name), ['A#EUW']);
  assert.equal(rows[0].status, 'ago');
});

test('isMe: mit und ohne Tag', () => {
  assert.equal(isMe('Me#EUW', 'me#euw'), true);
  assert.equal(isMe('Me', 'Me#EUW'), true);
  assert.equal(isMe('Me#NA1', 'Me#EUW'), false);
  assert.equal(isMe('A#EUW', null), false);
});

test('roundIndex: Stufe 1 hat 4 Runden, danach 7', () => {
  assert.equal(roundIndex('1-1'), 0);
  assert.equal(roundIndex('1-4'), 3);
  assert.equal(roundIndex('2-1'), 4);
  assert.equal(roundIndex('3-1'), 11);
  assert.equal(roundIndex('x'), null);
});

test('matchupCheck: beide Zaehlweisen', () => {
  const pvp = { '2-1': 'A#EUW', '2-2': 'B#EUW', '2-3': 'C#EUW', '2-5': 'D#EUW', '2-6': 'E#EUW', '3-1': 'B#EUW' };
  const c = matchupCheck(pvp, '3-1', 8)!;
  // Kampfrunden davor: 2-6, 2-5, 2-3, 2-2 → B gesperrt.
  assert.equal(c.hitPvpOnly, true);
  // Alle Runden: 3-1 ist Index 11; 4 Runden davor = 2-4..2-7 → B (2-2) nicht drin.
  assert.equal(c.hitAll, false);
  assert.equal(matchupCheck(pvp, '4-1', 8), null);
  assert.equal(matchupCheck(pvp, '3-1', 4)!.hitPvpOnly, false);
  // Regel ab 0.9: letzte 4 Kaempfe nach Plan vor 3-1 = 2-2, 2-3, 2-5, 2-6.
  assert.equal(c.hitSchedule, true);
});

test('Kampfplan: x-1, x-2, x-3, x-5, x-6 ab Stufe 2', () => {
  assert.deepEqual(scheduledPvp('2-7'), ['2-1', '2-2', '2-3', '2-5', '2-6']);
  assert.deepEqual(scheduledPvp('3-2'), ['2-1', '2-2', '2-3', '2-5', '2-6', '3-1', '3-2']);
  assert.deepEqual(scheduledPvp('1-4'), []);
});

test('Sperre nach Kampfplan: verpasste Meldung sperrt niemanden Aelteren', () => {
  // 2-3 fehlt im Protokoll. Nach Eintraegen waeren A, B, D, E gesperrt; nach Plan
  // zaehlt 2-3 als Kampf mit unbekanntem Gegner → A ist frei.
  const pvp = { '2-1': 'A#EUW', '2-2': 'B#EUW', '2-5': 'D#EUW', '2-6': 'E#EUW' };
  assert.deepEqual([...lockedOpponents(pvp, '2-7', 4)].sort(), ['b#euw', 'd#euw', 'e#euw']);
  // Planungsphase eines Kampfes (Gegner noch offen): der laufende zaehlt nicht.
  assert.deepEqual([...lockedOpponents({ ...pvp, '2-3': 'C#EUW' }, '3-1', 2)].sort(), ['d#euw', 'e#euw']);
  // Kampf laeuft, Gegner bekannt: zaehlt mit.
  assert.deepEqual([...lockedOpponents({ ...pvp, '2-3': 'C#EUW', '3-1': 'A#EUW' }, '3-1', 2)].sort(), ['a#euw', 'e#euw']);
});

const seat = (hp: Record<string, number>, ranks: Record<string, number> = {}): RosterRow[] =>
  names.map((name, i) => ({ name, health: hp[name] ?? 50, rank: ranks[name] ?? null, index: i }));

test('Spielerliste: Reihenfolge nach Leben, gesperrte dunkel, Gleichstand mit mir unmarkiert', () => {
  const pvp = { '2-1': 'A#EUW', '2-2': 'B#EUW', '2-3': 'E#EUW', '2-5': 'F#EUW', '2-6': 'G#EUW' };
  const roster = seat({ 'A#EUW': 90, 'B#EUW': 80, 'C#EUW': 70, 'Me#EUW': 60, 'D#EUW': 60, 'E#EUW': 50, 'F#EUW': 40, 'G#EUW': 30 });
  const m = scoreboardMarks({ ...base, roster, pvp, stage: '2-7', roundKind: 'pve' })!;
  assert.equal(m.marking, true);
  assert.equal(m.lock, 4);
  // Gleichstand 60: D hat Sitz 4 > ich Sitz 0 → D zuerst; Gruppe mit mir bleibt unmarkiert.
  assert.deepEqual(m.rows.map(r => [r.name.split('#')[0], r.mark]),
    [['A', 'open'], ['B', 'locked'], ['C', 'open'], ['D', 'unknown'], ['Me', 'self'], ['E', 'locked'], ['F', 'locked'], ['G', 'locked']]);
});

test('Spielerliste: gemischte Gleichstandsgruppe unmarkiert, Ausgeschiedene fehlen', () => {
  const pvp = { '3-5': 'B#EUW', '3-6': 'C#EUW' };
  const roster = seat({ 'B#EUW': 40, 'C#EUW': 40, 'D#EUW': 40, 'E#EUW': 0 }, { 'F#EUW': 8, 'G#EUW': 7 });
  // Lebend: Me, A, B, C, D (E hat 0 Leben, F/G haben einen Platz) → 5 → Sperre 2.
  const m = scoreboardMarks({ ...base, roster, pvp, stage: '3-7', roundKind: 'pve' })!;
  assert.equal(m.rows.length, 5);
  assert.equal(m.lock, 2);
  assert.deepEqual(m.rows.filter(r => r.hp === 40).map(r => r.mark), ['unknown', 'unknown', 'unknown']);
});

test('Spielerliste: aus bei eigenem Ausscheiden, ≤2 Lebenden, fremdem Namen; ohne Modus ohne Markierung', () => {
  const pvp = { '2-1': 'A#EUW' };
  assert.equal(scoreboardMarks({ ...base, roster: seat({}, { 'Me#EUW': 6 }), pvp, stage: '2-2' }), null);
  assert.equal(scoreboardMarks({ ...base, roster: seat({}, { 'B#EUW': 8, 'C#EUW': 7, 'D#EUW': 6, 'E#EUW': 5, 'F#EUW': 4, 'G#EUW': 3 }), pvp, stage: '5-1' }), null);
  assert.equal(scoreboardMarks({ ...base, roster: seat({}), me: 'Other#EUW', pvp, stage: '2-2' }), null);
  const noMode = scoreboardMarks({ ...base, roster: seat({}), queueId: null, pvp, stage: '2-2' })!;
  assert.equal(noMode.marking, false);
  assert.ok(noMode.rows.every(r => r.mark === 'unknown' || r.mark === 'self'));
});
