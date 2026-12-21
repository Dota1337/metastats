import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addGame, confirmIds, firstDelayMs, freshIds, nextAfterCheck, sinceSec, waitState,
  SINCE_SLACK_S, WAIT_AFTER_END_MS, type ProfileWait,
} from './profile-wait.ts';

const ME = 'Spieler#EUW';
const MIN = 60_000;
const t0 = Date.UTC(2026, 11, 21, 15, 0, 0);
const game = (start: number, end: number, placement: number | null = 4) => ({ me: ME, start, end, placement });

test('Erste Nachfrage je Platz: 1–2 nach 30 s, sonst nie unter 60 s, Platz 8 spaeter als Platz 4', () => {
  assert.equal(firstDelayMs(1), 30_000);
  assert.equal(firstDelayMs(2), 30_000);
  assert.equal(firstDelayMs(3), 60_000);
  assert.equal(firstDelayMs(4), 135_600);
  assert.ok(firstDelayMs(8) > firstDelayMs(4));
  assert.equal(firstDelayMs(null), 60_000);
  assert.equal(firstDelayMs(9), 60_000);
});

test('Spielende: offenes Spiel, Frist 30 min nach dem Ende, bekannte IDs gemerkt', () => {
  const w = addGame(null, game(t0, t0 + 30 * MIN, 1), ['EUW1_1'], t0 + 30 * MIN);
  assert.equal(w.open.length, 1);
  assert.equal(w.until, t0 + 30 * MIN + WAIT_AFTER_END_MS);
  assert.equal(w.next, t0 + 30 * MIN + 30_000);
  assert.deepEqual(w.seen, ['EUW1_1']);
  assert.equal(waitState(w, w.next), 'active');
  assert.equal(waitState(w, w.until), 'expired');
  assert.equal(sinceSec(w), Math.floor(t0 / 1000) - SINCE_SLACK_S);
});

test('Neue ID erst nach dem Laden gesehen; dann ist nichts mehr offen', () => {
  const w = addGame(null, game(t0, t0 + 20 * MIN), ['EUW1_1'], t0 + 20 * MIN);
  assert.deepEqual(freshIds(w, []), []);
  assert.deepEqual(freshIds(w, ['EUW1_1']), []);
  const fresh = freshIds(w, ['EUW1_2', 'EUW1_1']);
  assert.deepEqual(fresh, ['EUW1_2']);
  assert.equal(w.open.length, 1, 'freshIds aendert nichts');
  const done = confirmIds(w, fresh);
  assert.equal(done.open.length, 0);
  assert.equal(waitState(done, t0 + 21 * MIN), 'idle');
  assert.deepEqual(done.seen, ['EUW1_2', 'EUW1_1']);
});

test('Zwei Spiele hintereinander: eine Warteliste, since am aeltesten, Frist am letzten Ende', () => {
  const a = addGame(null, game(t0, t0 + 20 * MIN, 8), [], t0 + 20 * MIN);
  const b = addGame(a, game(t0 + 22 * MIN, t0 + 55 * MIN, 2), [], t0 + 55 * MIN);
  assert.equal(b.open.length, 2);
  assert.equal(sinceSec(b), Math.floor(t0 / 1000) - SINCE_SLACK_S);
  assert.equal(b.until, t0 + 55 * MIN + WAIT_AFTER_END_MS);
  assert.ok(b.next <= a.next, 'eine laufende Nachfrage wird nicht nach hinten geschoben');
  // Riot meldet erst A: B bleibt offen.
  const afterA = confirmIds(b, freshIds(b, ['EUW1_10']));
  assert.equal(afterA.open.length, 1);
  assert.equal(afterA.open[0].start, t0 + 22 * MIN);
});

test('Voriges Spiel endet waehrend des naechsten: zaehlt dort nicht noch einmal als neu', () => {
  const a = addGame(null, game(t0, t0 + 15 * MIN, 8), [], t0 + 15 * MIN);
  // Spiel A ist bei Riot (Lobby-Ende nach dem Start von B), Warten fuer A fertig.
  const doneA = confirmIds(a, freshIds(a, ['EUW1_A']));
  assert.equal(waitState(doneA, t0 + 25 * MIN), 'idle');
  const b = addGame(doneA, game(t0 + 18 * MIN, t0 + 50 * MIN, 3), [], t0 + 50 * MIN);
  assert.deepEqual(freshIds(b, ['EUW1_A']), [], 'A ist schon gesehen');
  assert.deepEqual(freshIds(b, ['EUW1_B', 'EUW1_A']), ['EUW1_B']);
});

test('Anderes Konto: alte Warteliste verfaellt', () => {
  const a = addGame(null, game(t0, t0 + 20 * MIN), ['EUW1_1'], t0 + 20 * MIN);
  const b = addGame(a, { ...game(t0 + 25 * MIN, t0 + 60 * MIN), me: 'Anders#EUW' }, [], t0 + 60 * MIN);
  assert.equal(b.me, 'Anders#EUW');
  assert.equal(b.open.length, 1);
  assert.deepEqual(b.seen, []);
});

test('Takt: jede Minute, nach 10 min alle 3 min; Fehler verdoppeln bis 5 min, Riot-Grenze ab 2 min', () => {
  const w: ProfileWait = addGame(null, game(t0, t0 + 20 * MIN), [], t0 + 20 * MIN);
  const mid = () => 0.5;   // ohne Zufall
  assert.equal(nextAfterCheck(w, t0 + 22 * MIN, true, false, mid).next, t0 + 23 * MIN);
  assert.equal(nextAfterCheck(w, t0 + 31 * MIN, true, false, mid).next, t0 + 34 * MIN);
  let f = nextAfterCheck(w, t0 + 22 * MIN, false);
  assert.equal(f.next - (t0 + 22 * MIN), MIN);
  f = nextAfterCheck(f, t0 + 23 * MIN, false);
  assert.equal(f.next - (t0 + 23 * MIN), 2 * MIN);
  for (let i = 0; i < 5; i++) f = nextAfterCheck(f, t0 + 30 * MIN, false);
  assert.equal(f.next - (t0 + 30 * MIN), 5 * MIN);
  assert.equal(nextAfterCheck(w, t0 + 22 * MIN, false, true).next - (t0 + 22 * MIN), 2 * MIN);
  assert.equal(nextAfterCheck(f, t0 + 31 * MIN, true, false, mid).fails, 0, 'Erfolg setzt den Rueckzug zurueck');
  const jitter = nextAfterCheck(w, t0 + 22 * MIN, true, false, () => 1).next - (t0 + 23 * MIN);
  assert.ok(Math.abs(jitter) <= 10_000);
});

test('Mehr neue IDs als offene Spiele (z. B. Spiel ohne App): nichts bleibt offen', () => {
  const w = addGame(null, game(t0, t0 + 20 * MIN), [], t0 + 20 * MIN);
  const done = confirmIds(w, freshIds(w, ['EUW1_3', 'EUW1_2']));
  assert.equal(done.open.length, 0);
});
