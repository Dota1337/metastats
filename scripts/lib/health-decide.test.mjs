// Tests fuer die Neustart- und Meldelogik der Gesundheitspruefung — ohne Netz.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyDb, classifyMgmt, classifyWeb, normalizeState, toFileState, step, recordAttempt, recordOutcome,
  rawAlerts, applyHysteresis, activeKinds, dispatchPlan, afterDispatch, HEALTH_CFG, UNREADABLE,
} from './health-decide.mjs';

const MIN = 60_000;
const T0 = Date.parse('2026-12-10T03:00:00Z');

/**
 * Laeufe im 5-Minuten-Takt wie der Timer. seq: [{web, db, mgmt}], restartOk:
 * Antwort der Verwaltung auf einen Neustart. Liefert alle Aktionen und den
 * Meldungsverlauf.
 */
function simulate(seq, { start = normalizeState(null, T0), cfg = {}, restartOk = true, t0 = T0 } = {}) {
  let state = { ...start };
  const restarts = [];
  const dispatched = [];
  seq.forEach((probes, i) => {
    const now = t0 + i * 5 * MIN;
    const st = step(state, probes, now, cfg);
    state = st.state;
    if (st.action === 'restart') {
      state = recordOutcome(recordAttempt(state, now), restartOk);
      restarts.push(i);
    }
    state.alerts = applyHysteresis(state.alerts, rawAlerts({ state, probes, stepResult: st, now, cfg }), now);
    const fp = dispatchPlan(state.dispatch, activeKinds(state.alerts), now);
    if (fp != null) { dispatched.push({ i, fp }); state.dispatch = afterDispatch(state.dispatch, fp, true, now); }
  });
  return { state, restarts, dispatched };
}
const ok = { web: 'ok', db: 'ok', mgmt: 'healthy' };
const rep = (n, p) => Array.from({ length: n }, () => ({ ...p }));

// ---- Einordnung ------------------------------------------------------------

test('classifyDb: ok, langsam, keine Antwort, Netz, Fehleinstellung', () => {
  assert.equal(classifyDb({ status: 200, ms: 120 }), 'ok');
  assert.equal(classifyDb({ status: 200, ms: 3_500 }), 'slow');
  assert.equal(classifyDb({ status: 500, code: '57014' }), 'slow');
  assert.equal(classifyDb({ status: 504, code: 'PGRST003' }), 'slow');
  for (const status of [502, 503, 504, 520, 521, 522, 523, 524]) assert.equal(classifyDb({ status }), 'down', String(status));
  assert.equal(classifyDb({ status: 503, code: 'PGRST001' }), 'down');
  assert.equal(classifyDb({ status: 500, code: '57P01' }), 'down');
  assert.equal(classifyDb({ error: 'timeout' }), 'down');
  assert.equal(classifyDb({ error: 'net' }), 'net');
  assert.equal(classifyDb({ status: 429 }), 'slow');
  assert.equal(classifyDb({ status: 408 }), 'down');
  for (const [status, code] of [[401, null], [403, null], [404, 'PGRST205'], [401, '42501'], [400, 'PGRST100'], [401, 'PGRST301']]) {
    assert.equal(classifyDb({ status, code }), 'config', `${status} ${code}`);
  }
});

test('classifyMgmt und classifyWeb', () => {
  assert.equal(classifyMgmt({ status: 200, dbStatus: 'ACTIVE_HEALTHY' }), 'healthy');
  assert.equal(classifyMgmt({ status: 200, dbStatus: 'COMING_UP' }), 'transition');
  assert.equal(classifyMgmt({ status: 200, dbStatus: 'UNHEALTHY' }), 'unhealthy');
  assert.equal(classifyMgmt({ error: 'timeout' }), 'unreachable');
  assert.equal(classifyMgmt({ status: 500 }), 'unreachable');
  assert.equal(classifyMgmt({ status: 429 }), 'unreachable');
  assert.equal(classifyMgmt({ status: 401 }), 'config');
  assert.equal(classifyMgmt({ off: true }), 'off');
  assert.equal(classifyWeb({ status: 200 }), 'ok');
  assert.equal(classifyWeb({ status: 404 }), 'client');
  assert.equal(classifyWeb({ status: 502 }), 'down');
  assert.equal(classifyWeb({ error: 'timeout' }), 'down');
  assert.equal(classifyWeb({ error: 'net' }), 'net');
});

test('normalizeState: altes Format behaelt Neustarts fuers Tageslimit, meldet sie aber nicht nach', () => {
  const now = Date.parse('2026-12-10T03:00:00Z');
  const old = { consecutiveFails: 0, lastRestartAt: Date.parse('2026-12-09T23:08:59Z'), restartsLast24h: [Date.parse('2026-12-09T11:32:49Z'), Date.parse('2026-12-09T23:08:59Z'), Date.parse('2026-12-08T01:00:00Z')], lastNotifiedState: 'healthy' };
  const s = normalizeState(old, now);
  assert.equal(s.restarts.length, 2);
  assert.equal(s.lastAttemptAt, Date.parse('2026-12-09T23:08:59Z'));
  assert.equal(s.alertFrom, now);
  const st = step(s, ok, now);
  assert.equal(rawAlerts({ state: st.state, probes: ok, stepResult: st, now }).size, 0);
  // Neues Format behaelt alertFrom; Unsinn wird zu sicheren Werten.
  assert.equal(normalizeState({ v: 2, alertFrom: 5, restarts: 'x', dbDownStreak: -3 }, now).alertFrom, 5);
  assert.equal(normalizeState({ v: 2, restarts: 'x', dbDownStreak: -3 }, now).dbDownStreak, 0);
  assert.deepEqual(normalizeState('kaputt', now).restarts, []);
});

// ---- Neustart ----------------------------------------------------------------

test('Muster der letzten 30 Tage: Verwaltung faellt aus, DB antwortet → nie Neustart, keine Meldung', () => {
  // 82 Fehlproben, hoechstens 2 in Folge (Journal 10.11.–10.12.); hier dichter: alle 7 Laeufe ein Paar.
  const seq = [];
  for (let k = 0; k < 82; k++) seq.push({ web: 'ok', db: 'ok', mgmt: 'unreachable' }, ...(k % 2 ? [] : [{ web: 'ok', db: 'ok', mgmt: 'unreachable' }]), ...rep(5, ok));
  const r = simulate(seq);
  assert.deepEqual(r.restarts, []);
  assert.deepEqual(r.dispatched, []);
  // Auch 12 Fehlproben am Stueck (1 h) bei antwortender DB: kein Neustart.
  assert.deepEqual(simulate(rep(12, { web: 'ok', db: 'ok', mgmt: 'unreachable' })).restarts, []);
});

test('DB 2x ohne Antwort und Verwaltung nicht erreichbar → Neustart im 2. Lauf', () => {
  const r = simulate(rep(2, { web: 'ok', db: 'down', mgmt: 'unreachable' }));
  assert.deepEqual(r.restarts, [1]);
  assert.deepEqual(r.dispatched, [], 'ein einzelner Neustart meldet nichts');
});

test('Verwaltung meldet gesund: Neustart erst nach 4 Laeufen ohne Antwort', () => {
  const r = simulate(rep(4, { web: 'ok', db: 'down', mgmt: 'healthy' }));
  assert.deepEqual(r.restarts, [3]);
});

test('langsame DB (57014, > 3 s) startet nie neu, meldet nach 30 min genau einmal', () => {
  const r = simulate(rep(20, { web: 'ok', db: 'slow', mgmt: 'unreachable' }));
  assert.deepEqual(r.restarts, []);
  assert.deepEqual(r.dispatched, [{ i: 6, fp: 'db-slow' }]);
});

test('Verwaltung meldet Start laeuft → kein Neustart', () => {
  assert.deepEqual(simulate(rep(6, { web: 'ok', db: 'down', mgmt: 'transition' })).restarts, []);
});

test('Schluessel abgelehnt oder fehlt → kein Neustart, Meldung „gestoert" (abgelehnt erst nach 2 Laeufen)', () => {
  const r = simulate(rep(3, { web: 'ok', db: 'down', mgmt: 'config' }));
  assert.deepEqual(r.restarts, []);
  assert.deepEqual(r.dispatched, [{ i: 1, fp: 'monitor-broken' }]);
  const r2 = simulate(rep(3, { web: 'ok', db: 'config', mgmt: 'healthy' }));
  assert.deepEqual(r2.dispatched, [{ i: 1, fp: 'monitor-broken' }]);
  // Ein einzelner Ausreisser meldet nichts.
  assert.deepEqual(simulate([{ web: 'ok', db: 'config', mgmt: 'healthy' }, ok, ok, { web: 'ok', db: 'ok', mgmt: 'config' }, ok]).dispatched, []);
  const r3 = simulate(rep(3, { web: 'ok', db: 'down', mgmt: 'off' }), { cfg: { canRestart: false } });
  assert.deepEqual(r3.restarts, []);
  assert.equal(r3.dispatched[0].fp, 'monitor-broken');
});

test('Notschalter: nie Neustart, Meldungen laufen weiter', () => {
  const r = simulate(rep(8, { web: 'ok', db: 'down', mgmt: 'unhealthy' }), { cfg: { autoRestart: false } });
  assert.deepEqual(r.restarts, []);
  assert.deepEqual(r.dispatched, [{ i: 6, fp: 'db-down' }]);
});

test('Abkuehlzeit 30 min und Tageslimit 4', () => {
  // Dauerausfall: Versuche bei Lauf 1, 7, 13, 19 (alle 30 min), dann Limit.
  const r = simulate(rep(30, { web: 'ok', db: 'down', mgmt: 'unhealthy' }));
  assert.deepEqual(r.restarts, [1, 7, 13, 19]);
  const fps = r.dispatched.map((d) => d.fp);
  assert.ok(fps.includes('db-down'));
  assert.ok(fps.some((f) => f.includes('restart-limit')), fps.join(' | '));
  assert.ok(fps.some((f) => f.includes('restarts-24h')));
});

test('Neustart abgelehnt und DB weiter stumm → Meldung „gescheitert", Versuch zaehlt fuers Limit', () => {
  const r = simulate(rep(3, { web: 'ok', db: 'down', mgmt: 'unreachable' }), { restartOk: false });
  assert.deepEqual(r.restarts, [1]);
  assert.equal(r.state.restarts.length, 1);
  assert.equal(r.state.lastAttemptOk, false);
  assert.deepEqual(r.dispatched, [{ i: 1, fp: 'restart-failed' }]);
});

test('Versuch wird vor dem Aufruf gezaehlt (Absturz danach verliert ihn nicht)', () => {
  const s = recordAttempt(normalizeState(null, T0), T0);
  assert.equal(s.restarts.length, 1);
  assert.equal(s.lastAttemptAt, T0);
  assert.equal(s.lastAttemptOk, null);
  // Naechster Lauf nach „Absturz": Abkuehlzeit greift.
  const st = step(s, { web: 'ok', db: 'down', mgmt: 'unreachable' }, T0 + 5 * MIN);
  const st2 = step(st.state, { web: 'ok', db: 'down', mgmt: 'unreachable' }, T0 + 10 * MIN);
  assert.equal(st2.action, null);
  assert.match(st2.why, /Abkuehlzeit/);
});

test('Box-Netz gestoert: nichts zaehlen, nichts melden, kein Neustart', () => {
  const r = simulate([...rep(1, { web: 'ok', db: 'down', mgmt: 'unreachable' }), ...rep(10, { web: 'net', db: 'net', mgmt: 'unreachable' })]);
  assert.deepEqual(r.restarts, []);
  assert.equal(r.state.dbDownStreak, 1);
  assert.deepEqual(r.dispatched, []);
});

test('DB ohne Verbindung (nur DB) zaehlt als keine Antwort', () => {
  assert.deepEqual(simulate(rep(2, { web: 'ok', db: 'net', mgmt: 'unreachable' })).restarts, [1]);
});

test('Seite 15 min kaputt bei gesunder DB → Meldung, nie Neustart; bei kranker DB nicht', () => {
  const r = simulate(rep(5, { web: 'down', db: 'ok', mgmt: 'healthy' }));
  assert.deepEqual(r.restarts, []);
  assert.deepEqual(r.dispatched, [{ i: 3, fp: 'web-down' }]);
  const r2 = simulate(rep(5, { web: 'client', db: 'slow', mgmt: 'healthy' }));
  assert.ok(!r2.dispatched.some((d) => d.fp.includes('web-down')));
});

test('mehrere Neustarts in 24 h melden, alte Versuche (vor dem Wechsel) nicht', () => {
  // Zwei Ausfaelle mit je einem erfolgreichen Neustart, 2 h auseinander.
  const seq = [...rep(2, { web: 'ok', db: 'down', mgmt: 'unreachable' }), ...rep(24, ok), ...rep(2, { web: 'ok', db: 'down', mgmt: 'unreachable' }), ...rep(3, ok)];
  const r = simulate(seq);
  assert.deepEqual(r.restarts, [1, 27]);
  assert.deepEqual(r.dispatched.map((d) => d.fp), ['restarts-24h']);
});

// ---- Meldungen ----------------------------------------------------------------

test('Verzoegerung: an sofort, aus erst nach 2 Laeufen ohne Befund', () => {
  let a = applyHysteresis({}, new Set(['db-down']), 1);
  assert.deepEqual(activeKinds(a), ['db-down']);
  a = applyHysteresis(a, new Set(), 2);
  assert.deepEqual(activeKinds(a), ['db-down']);
  a = applyHysteresis(a, new Set(['db-down']), 3);
  assert.equal(a['db-down'].clear, 0);
  assert.equal(a['db-down'].since, 1);
  a = applyHysteresis(applyHysteresis(a, new Set(), 4), new Set(), 5);
  assert.deepEqual(activeKinds(a), []);
});

test('Ausfall und Erholung: genau zwei Anstoesse (an, aus)', () => {
  const seq = [...rep(8, { web: 'ok', db: 'down', mgmt: 'unhealthy' }), ...rep(4, ok)];
  const r = simulate(seq, { cfg: { autoRestart: false } });
  assert.deepEqual(r.dispatched, [{ i: 6, fp: 'db-down' }, { i: 9, fp: '' }]);
});

test('dispatchPlan: Aenderung senden, gleicher Stand erst nach 6 h erneut, Fehlschlag nach 15 min', () => {
  const d0 = { sent: '', sentAt: 0, failedAt: 0, failedFp: null };
  assert.equal(dispatchPlan(d0, [], T0), null);
  assert.equal(dispatchPlan(d0, ['db-down'], T0), 'db-down');
  const d1 = afterDispatch(d0, 'db-down', true, T0);
  assert.equal(dispatchPlan(d1, ['db-down'], T0 + 5 * 60 * MIN), null);
  assert.equal(dispatchPlan(d1, ['db-down'], T0 + HEALTH_CFG.resendMs), 'db-down');
  assert.equal(dispatchPlan(d1, [], T0 + MIN), '');
  const d2 = afterDispatch(d1, '', false, T0 + MIN);
  assert.equal(d2.sent, 'db-down');
  assert.equal(dispatchPlan(d2, [], T0 + 10 * MIN), null);
  assert.equal(dispatchPlan(d2, [], T0 + 17 * MIN), '');
  assert.equal(dispatchPlan(d2, ['db-slow'], T0 + 2 * MIN), 'db-slow');
});

// ---- Auflagen aus dem Review 10.12. ----------------------------------------

test('unlesbarer Zustand: Tageslimit gilt als erreicht, Meldung „gestoert", nicht „mehrfach neu gestartet"', () => {
  const s0 = normalizeState(UNREADABLE, T0);
  assert.equal(s0.restarts.length, HEALTH_CFG.maxRestarts24h);
  const r = simulate(rep(3, { web: 'ok', db: 'down', mgmt: 'unreachable' }), { start: s0 });
  assert.deepEqual(r.restarts, []);
  const kinds = r.dispatched[0].fp.split(',');
  assert.ok(kinds.includes('monitor-broken'), r.dispatched[0].fp);
  assert.ok(!kinds.includes('restarts-24h'), r.dispatched[0].fp);
  // Nach dem Speichern liest der naechste Lauf das Limit normal (24 h gesperrt), meldet „gestoert" nicht mehr.
  const back = normalizeState(JSON.parse(JSON.stringify(toFileState(r.state))), T0 + 40 * MIN);
  assert.equal(back.restarts.length, HEALTH_CFG.maxRestarts24h);
  assert.equal(back.stateLost, false);
  assert.equal(step(back, { web: 'ok', db: 'down', mgmt: 'unreachable' }, T0 + 40 * MIN).why, 'Tageslimit erreicht');
});

test('Datei behaelt die alten Felder: ein Rueckbau sieht Tageslimit und Abkuehlzeit', () => {
  const s1 = recordAttempt(normalizeState(null, T0), T0);
  const f = JSON.parse(JSON.stringify(toFileState(s1)));
  assert.deepEqual(f.restartsLast24h, [T0]);
  assert.equal(f.lastRestartAt, T0);
  assert.equal(f.consecutiveFails, 0);
  assert.equal('stateLost' in f, false);
  // Zeitpunkte in der Zukunft (Uhr verstellt) zaehlen als jetzt und bleiben im Limit.
  const fut = normalizeState({ v: 2, restarts: [T0 + 60 * MIN], lastAttemptAt: T0 + 60 * MIN }, T0);
  assert.deepEqual(fut.restarts, [T0]);
  assert.equal(fut.lastAttemptAt, T0);
});

test('gescheiterter Neustart meldet nur fuer seinen Ausfall, nicht nach der Erholung', () => {
  const fail = simulate([...rep(3, { web: 'ok', db: 'down', mgmt: 'unreachable' }), ...rep(300, ok)], { restartOk: false });
  assert.equal(fail.state.lastAttemptOk, null);
  const later = simulate([{ web: 'ok', db: 'down', mgmt: 'unreachable' }, ok, ok, ok], { start: fail.state, t0: T0 + 303 * 5 * MIN });
  assert.ok(!later.dispatched.some((d) => d.fp.includes('restart-failed')), JSON.stringify(later.dispatched));
});

test('im Wechsel langsam und stumm: Meldung nach 30 min, als „keine Antwort"', () => {
  const seq = [];
  for (let k = 0; k < 18; k++) seq.push({ web: 'ok', db: k % 2 ? 'slow' : 'down', mgmt: 'healthy' });
  const r = simulate(seq);
  assert.deepEqual(r.restarts, []);
  assert.deepEqual(r.dispatched, [{ i: 6, fp: 'db-down' }]);
});

test('eingefrorene DB: 60 min nicht in Ordnung und Verwaltung meldet krank → ein Neustart; nur langsam bei unerreichbarer Verwaltung → nie', () => {
  const r = simulate(rep(16, { web: 'ok', db: 'slow', mgmt: 'unhealthy' }));
  assert.deepEqual(r.restarts, [12]);
  assert.deepEqual(simulate(rep(30, { web: 'ok', db: 'slow', mgmt: 'unreachable' })).restarts, []);
  assert.deepEqual(simulate(rep(30, { web: 'ok', db: 'slow', mgmt: 'healthy' })).restarts, []);
});

test('Box-Netz auch bei Zeitueberschreitung (vom Skript gemeldet): nichts zaehlen', () => {
  const r = simulate(rep(10, { web: 'down', db: 'down', mgmt: 'unreachable', boxNet: true }));
  assert.deepEqual(r.restarts, []);
  assert.equal(r.state.dbDownStreak, 0);
  assert.deepEqual(r.dispatched, []);
});

test('Endzustand „alles in Ordnung" wird alle 6 h wiederholt (heilt verlorene Laeufe)', () => {
  const d1 = afterDispatch({ sent: 'db-down', sentAt: T0, failedAt: 0, failedFp: null }, '', true, T0 + MIN);
  assert.equal(dispatchPlan(d1, [], T0 + 2 * MIN), null);
  assert.equal(dispatchPlan(d1, [], T0 + MIN + HEALTH_CFG.resendMs), '');
});
