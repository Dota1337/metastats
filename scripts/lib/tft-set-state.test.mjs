import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  endPlausible, leadingRow, loadSetStatesIfAny, needsProbes, nextState, observationRows, observeRanks, openSet, PENDING_MS,
  setIsOver, signalOf, writableSet,
} from './tft-set-state.mjs';

const now = new Date('2027-03-20T10:00:00Z');
const base = { total: 11_200, apexLoaded: 3, apexCount: 11_200, probes: null, pairs: 11_000, dropped: 0, plausible: true, nextSetKnown: true };
const empty = { diamond: 0, emerald: 0 };

test('Zeitfenster: naechstes Set bekannt oder Set alt genug', () => {
  assert.equal(endPlausible({ set: 18, currentSet: 19, openedAt: null, now }), true);
  assert.equal(endPlausible({ set: 19, currentSet: 19, openedAt: '2026-12-01T21:25:00Z', now }), true);
  assert.equal(endPlausible({ set: 19, currentSet: 19, openedAt: '2027-03-01T00:00:00Z', now }), false);
  assert.equal(endPlausible({ set: 19, currentSet: 19, openedAt: null, now }), false);
});

test('Signal: volle Liste, leere Liste, Abfall', () => {
  assert.equal(signalOf(base), 'full');
  assert.equal(signalOf({ ...base, total: 0, pairs: 0, probes: empty }), 'empty');
  assert.equal(signalOf({ ...base, total: 300, pairs: 300, dropped: 290 }), 'drop');
});

test('kein Fehlalarm: Gegenprobe voll, Liste nicht geladen, einzelner Abstieg', () => {
  assert.equal(signalOf({ ...base, total: 0, pairs: 0, probes: { diamond: 0, emerald: 205 } }), 'unclear');
  assert.equal(signalOf({ ...base, total: 0, pairs: 0, probes: { diamond: null, emerald: 0 } }), 'unclear');
  assert.equal(signalOf({ ...base, total: 0, pairs: 0, probes: null }), 'unclear');
  assert.equal(signalOf({ ...base, apexLoaded: 2, total: 0, pairs: 0, probes: empty }), 'unclear');
  assert.equal(signalOf({ ...base, apexLoaded: 2, total: 1200, pairs: 1150, dropped: 1100 }), 'unclear');
  assert.equal(signalOf({ ...base, apexLoaded: 2, total: 1200, pairs: 1150 }), 'full');
  assert.equal(signalOf({ ...base, apexLoaded: 2, total: 12, pairs: 3, plausible: false }), 'full');
  // me1 Anfang Set: 1-3 Master, einer steigt ab.
  assert.equal(signalOf({ ...base, apexCount: 3, total: 0, pairs: 0, probes: empty, nextSetKnown: false }), 'unclear');
  // me1 am Set-Ende mit bekanntem naechsten Set.
  assert.equal(signalOf({ ...base, apexCount: 3, total: 0, pairs: 0, probes: empty }), 'empty');
  // Set laeuft erst seit Tagen: eine leere Liste ist dann ein Ausfall.
  assert.equal(signalOf({ ...base, total: 0, pairs: 0, probes: empty, plausible: false }), 'unclear');
  assert.equal(signalOf({ ...base, total: 300, pairs: 300, dropped: 290, plausible: false }), 'full');
  // Wenige Paare duerfen nichts entscheiden.
  assert.equal(signalOf({ ...base, apexCount: 49, total: 19, pairs: 19, dropped: 19 }), 'full');
  // Neues Set ohne Vorstand: leer ist normal.
  assert.equal(signalOf({ ...base, apexCount: null, total: 0, pairs: 0, plausible: false, nextSetKnown: false }), 'full');
  // Genau die Haelfte ist keine Mehrheit.
  assert.equal(signalOf({ ...base, total: 40, pairs: 40, dropped: 20 }), 'full');
  // Nach dem Reset die ersten paar Master, noch keine Paare: abwarten.
  assert.equal(signalOf({ ...base, total: 12, pairs: 5, dropped: 5 }), 'unclear');
});

test('Gegenprobe nur im Verdachtsfall', () => {
  assert.equal(needsProbes({ total: 0, apexLoaded: 3, apexCount: 100, plausible: true }), true);
  assert.equal(needsProbes({ total: 5, apexLoaded: 3, apexCount: 100, plausible: true }), false);
  assert.equal(needsProbes({ total: 0, apexLoaded: 3, apexCount: 0, plausible: true }), false);
  assert.equal(needsProbes({ total: 0, apexLoaded: 3, apexCount: 100, plausible: false }), false);
});

test('Uebergaenge: Verdacht, Bestaetigung nach 6 h, Ruecknahme', () => {
  const open = { state: 'open', first_empty_at: null };
  assert.deepEqual(nextState(open, 'full', now), { state: 'open', first_empty_at: null, ended: false, write: true, note: '' });
  const p = nextState(open, 'empty', now);
  assert.equal(p.state, 'reset_pending');
  assert.equal(p.write, false);
  assert.equal(p.first_empty_at, now);
  assert.equal(nextState(open, 'unclear', now).write, false);

  const pend = { state: 'reset_pending', first_empty_at: now.toISOString() };
  const early = nextState(pend, 'empty', new Date(now.getTime() + PENDING_MS - 1));
  assert.equal(early.state, 'reset_pending');
  assert.equal(early.write, false);
  const late = nextState(pend, 'empty', new Date(now.getTime() + PENDING_MS));
  assert.equal(late.state, 'ended');
  assert.equal(late.ended, true);
  assert.equal(late.write, false);
  assert.equal(late.first_empty_at.toISOString(), now.toISOString());
  assert.equal(nextState(pend, 'unclear', new Date(now.getTime() + 2 * PENDING_MS)).state, 'reset_pending');
  const back = nextState(pend, 'full', new Date(now.getTime() + 60_000));
  assert.equal(back.state, 'open');
  assert.equal(back.first_empty_at, null);
  assert.equal(back.write, true);
  for (const s of ['ended', 'closing', 'closed']) {
    const n = nextState({ state: s }, 'full', now);
    assert.deepEqual([n.state, n.write], [s, false]);
  }
});

test('laufendes und beendetes Set einer Region', () => {
  const rows = [
    { set_number: 18, region: 'kr', state: 'ended' }, { set_number: 19, region: 'kr', state: 'open' },
    { set_number: 18, region: 'la1', state: 'open' },
  ];
  assert.equal(openSet(rows.filter(r => r.region === 'kr')), 19);
  assert.equal(openSet(rows.filter(r => r.region === 'la1')), 18);
  assert.equal(openSet([{ set_number: 18, state: 'reset_pending' }]), null);
  assert.equal(openSet([]), null);
  assert.equal(leadingRow([{ set_number: 18, state: 'open' }, { set_number: 19, state: 'open' }]), null);
  assert.equal(setIsOver(rows, 18, 'kr'), true);
  assert.equal(setIsOver(rows, 18, 'la1'), false);
  assert.equal(setIsOver(rows, 19, 'kr'), false);
  assert.equal(setIsOver(rows, 17, 'la1'), true);
  assert.equal(setIsOver(rows, 19, 'la1'), false);
  assert.equal(setIsOver([], 17, 'kr'), false);
});

test('Schreiber: Set der Region, Verdacht und zu fruehes Set sperren', () => {
  const rows = [
    { set_number: 18, region: 'kr', state: 'ended' }, { set_number: 19, region: 'kr', state: 'open' },
    { set_number: 18, region: 'la1', state: 'open' }, { set_number: 18, region: 'na1', state: 'reset_pending' },
    { set_number: 18, region: 'ru', state: 'closed' },
  ];
  assert.deepEqual(writableSet(rows, 'kr', 19), { known: true, set: 19, skip: null });
  assert.deepEqual(writableSet(rows, 'la1', 19), { known: true, set: 18, skip: null });
  assert.equal(writableSet(rows, 'kr', 18).set, null);
  assert.match(writableSet(rows, 'kr', 18).skip, /Set 19 laeuft schon/);
  assert.match(writableSet(rows, 'na1', 19).skip, /zurueckgesetzt/);
  assert.match(writableSet(rows, 'ru', 19).skip, /eindeutig/);
  assert.deepEqual(writableSet([], 'kr', 19), { known: false, set: null, skip: null });
});

test('fehlende Tabelle = kein Zustand, anderer DB-Fehler wird geworfen', async () => {
  const fail = code => ({ query: async () => { throw Object.assign(new Error('x'), { code }); } });
  assert.deepEqual(await loadSetStatesIfAny(fail('42P01')), []);
  await assert.rejects(loadSetStatesIfAny(fail('57014')));
});

test('Beobachtungen: sortiert, ohne ungerankte, Zeit je Eintrag', () => {
  const at = new Date('2026-12-02T10:00:00Z');
  const rows = observationRows('kr', [
    { puuid: 'b', tier: 'MASTER', rank: 'I', lp: 5, games: 10, at },
    { puuid: 'a', tier: 'GOLD', rank: 'II', lp: 1, games: 2 },
    { puuid: 'c', tier: 'UNRANKED', rank: null, lp: 0, games: 0 },
    { puuid: '', tier: 'GOLD', rank: 'I', lp: 0, games: 0 },
  ], at);
  assert.deepEqual(rows.map(r => r.puuid), ['a', 'b']);
  assert.equal(rows[0].at, '2026-12-02T10:00:00.000Z');
});

test('observeRanks: Portionen, Zaehler, Wiederholung bei Konflikt', async () => {
  const seen = [];
  let fail = 1;
  const db = {
    query: async (_sql, [json, peaks]) => {
      if (fail-- > 0) { const e = new Error('deadlock'); e.code = '40P01'; throw e; }
      const part = JSON.parse(json);
      seen.push([part.length, peaks]);
      return { rows: [{ r: { in: part.length, written: 1, no_set: 0, behind: 2, copied: 0, peaks: [{ puuid: 'x' }] } }] };
    },
  };
  const r = await observeRanks(db, Array.from({ length: 5 }, (_, i) => ({ puuid: String(i) })), { peaks: true, chunk: 2 });
  assert.deepEqual(seen, [[2, true], [2, true], [1, true]]);
  assert.deepEqual([r.in, r.written, r.behind, r.peaks.length], [5, 3, 6, 3]);
  await assert.rejects(observeRanks({ query: async () => { throw new Error('kaputt'); } }, [{ puuid: 'a' }]));
});
