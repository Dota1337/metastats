import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { notesFromHtml } from './detect-tft-bpatches.mjs';
import {
  MAX_ATTEMPTS, RUN_TITLE, ackStatus, changedSignals, mergeHandled, pageSignal, step, watchPages,
} from './tft-patch-watch.mjs';

const META = {
  setNumber: 19,
  latestPatch: '19.2',
  patchStarts: [
    { set: 19, patch: '19.1', from_day: '2026-12-01' },
    { set: 19, patch: '19.2', from_day: '2026-12-15', confirmed: true },
    { set: 19, patch: '19.3', from_day: '2027-01-07' },
  ],
  patchCuts: [],
};

test('beobachtete Seiten: laufender (UTC und Sammeltag), naechster, x.1 des naechsten Sets', () => {
  assert.deepEqual(watchPages(META, new Date('2026-12-17T12:00:00Z')), ['19.2', '19.3', '20.1']);
  // 00–05 UTC am Patchtag: UTC-Tag sagt 19.2, Sammeltag noch 19.1 → beide
  assert.deepEqual(watchPages(META, new Date('2026-12-15T02:00:00Z')), ['19.1', '19.2', '19.3', '20.1']);
  // Kein naechster Termin bekannt: x.(n+1)
  const noNext = { ...META, patchStarts: META.patchStarts.slice(0, 2) };
  assert.deepEqual(watchPages(noNext, new Date('2026-12-17T12:00:00Z')), ['19.2', '19.3', '20.1']);
  assert.deepEqual(watchPages(null, new Date()), []);
});

test('Seiten-Fingerabdruck: 404, echte 19.2-Seite stabil, Mid-Abschnitt aendert ihn', () => {
  assert.deepEqual(pageSignal(null, '19.2'), { value: '404', lines: 0 });
  const html = readFileSync(new URL('./fixtures/tft-riot-notes-19-2.html', import.meta.url), 'utf8');
  const notes = notesFromHtml(html, 'u');
  const a = pageSignal(notes, '19.2');
  assert.match(a.value, /^[0-9a-f]{16}$/);
  assert.ok(a.lines > 50, `${a.lines} Zeilen`);
  assert.equal(pageSignal(notes, '19.2').value, a.value);
  const mid = { ...notes, body: `${notes.body}<h2 id="patch-midpatch-updates">MID-PATCH UPDATES</h2><h3>DECEMBER 18TH</h3><h4>UNITS</h4><ul><li>Ekko<ul><li>Damage: 35% ⇒ 40%</li></ul></li></ul>` };
  assert.notEqual(pageSignal(mid, '19.2').value, a.value);
});

const H = { build: '19.2.0.6161465', ddragon: '16.24.1', metatft: '19.2|2026-12-15T20:41:35Z', notes: { '19.2': 'aaa', '19.3': '404', '20.1': '404' } };

test('Aenderungen: neue Version, neue Seite, Mid-Abschnitt; unbekannt zaehlt nie', () => {
  assert.deepEqual(changedSignals(H, H), []);
  assert.deepEqual(changedSignals(H, { ...H, build: '19.2.0.6170000' }), ['Riot-Spielversion 19.2.0.6161465 → 19.2.0.6170000']);
  assert.deepEqual(changedSignals(H, { ...H, notes: { ...H.notes, '19.3': 'bbb' } }), ['Notes 19.3 neu']);
  assert.deepEqual(changedSignals(H, { ...H, notes: { ...H.notes, '19.2': 'ccc' } }), ['Notes 19.2 geaendert']);
  assert.deepEqual(changedSignals(H, { ...H, metatft: '19.2b|2026-12-18T01:00:00Z' }), ['MetaTFT-Patch 19.2|2026-12-15T20:41:35Z → 19.2b|2026-12-18T01:00:00Z']);
  // Quelle weg: kein Anstoss
  assert.deepEqual(changedSignals(H, { build: null, ddragon: null, metatft: null, notes: { '19.2': null, '19.3': null } }), []);
  // Seite verschwindet (200 → 404): Anstoss, die Erkennung meldet es
  assert.deepEqual(changedSignals(H, { ...H, notes: { ...H.notes, '19.2': '404' } }), ['Notes 19.2 verschwunden']);
  // erste Runde ohne Stand: alles Bekannte, 404 ohne Vorgaenger nicht
  assert.deepEqual(changedSignals(undefined, H).length, 4);
});

test('Stand zusammenfuehren: unbekannt behaelt den alten Wert, alte Seiten fallen raus', () => {
  const m = mergeHandled({ ...H, notes: { ...H.notes, '19.1': 'old' } }, { build: null, ddragon: '16.25.1', metatft: null, notes: { '19.2': null, '19.3': 'new' } });
  assert.deepEqual(m, { build: H.build, ddragon: '16.25.1', metatft: H.metatft, notes: { '19.2': 'aaa', '19.3': 'new' } });
});

const T0 = new Date('2026-12-18T10:00:00Z');
const at = min => new Date(T0.getTime() + min * 60_000);
const run = (min, status, conclusion, title = `${RUN_TITLE}: x`) => ({ display_title: title, created_at: at(min).toISOString(), status, conclusion });

test('Quittung: nur ein eigener gruener Lauf nach dem Anstoss', () => {
  const p = { dispatchedAt: T0.toISOString() };
  assert.equal(ackStatus(p, [run(1, 'completed', 'success')], at(5)), 'ok');
  assert.equal(ackStatus(p, [run(1, 'in_progress', null)], at(5)), 'waiting');
  assert.equal(ackStatus(p, [run(1, 'completed', 'failure')], at(5)), 'failed');
  assert.equal(ackStatus(p, [run(-30, 'completed', 'success')], at(5)), 'waiting');                     // alter Lauf
  assert.equal(ackStatus(p, [run(1, 'completed', 'success', 'TFT Patch-Erkennung daily')], at(5)), 'waiting'); // fremder Lauf
  assert.equal(ackStatus(p, [], at(25)), 'lost');
  assert.equal(ackStatus({ ...p, notSent: true }, [run(1, 'completed', 'success')], at(5)), 'lost');
});

test('Takt: Anstoss, warten, quittieren, dann erst die naechste Aenderung', () => {
  const first = step({ state: {}, current: H, runs: [], now: T0 });
  assert.match(first.dispatch, /Riot-Spielversion — → 19\.2\.0\.6161465/);
  assert.equal(first.state.pending.attempts, 1);
  assert.equal(first.exitCode, 0);
  // Lauf laeuft noch, inzwischen neue Version: kein zweiter Anstoss
  const newer = { ...H, build: '19.2.0.6170000' };
  const wait = step({ state: first.state, current: newer, runs: [run(1, 'in_progress', null)], now: at(5) });
  assert.equal(wait.dispatch, null);
  // gruen → quittiert mit dem Stand beim Anstoss; die neue Version loest danach aus
  const ok = step({ state: wait.state, current: newer, runs: [run(1, 'completed', 'success')], now: at(15) });
  assert.equal(ok.state.handled.build, H.build);
  assert.match(ok.dispatch, /19\.2\.0\.6161465 → 19\.2\.0\.6170000/);
  // danach nichts Neues: Ruhe
  const quiet = step({ state: { ...ok.state, pending: null, handled: mergeHandled(ok.state.handled, newer) }, current: newer, runs: [], now: at(40) });
  assert.equal(quiet.dispatch, null);
  assert.equal(quiet.state.pending, null);
});

test('Takt: roter oder verlorener Lauf → neu, nach 4 Versuchen Exit 1, stuendlich weiter', () => {
  let s = step({ state: {}, current: H, runs: [], now: T0 }).state;
  let t = 0;
  for (let i = 2; i <= MAX_ATTEMPTS; i++) {
    t += 25;
    const r = step({ state: s, current: H, runs: [], now: at(t) });
    assert.match(r.dispatch, new RegExp(`Versuch ${i}`));
    s = r.state;
    assert.equal(r.exitCode, i >= MAX_ATTEMPTS ? 1 : 0, `Versuch ${i}`);
  }
  // 4 Versuche: bleibt rot, kein neuer Anstoss vor Ablauf der Stunde
  let r = step({ state: s, current: H, runs: [run(t + 1, 'completed', 'failure')], now: at(t + 25) });
  assert.equal(r.dispatch, null);
  assert.equal(r.exitCode, 1);
  r = step({ state: r.state, current: H, runs: [], now: at(t + 61) });
  assert.match(r.dispatch, /Versuch 5/);
  // dann gruen: wieder Exit 0
  r = step({ state: r.state, current: H, runs: [run(t + 62, 'completed', 'success')], now: at(t + 70) });
  assert.equal(r.exitCode, 0);
  assert.equal(r.state.pending, null);
  assert.equal(r.state.failingSince, null);
});

test('Takt: hoechstens ein Anstoss je 10 min, Anstoss nicht angenommen → sofort neu', () => {
  const s = { handled: H, lastDispatchAt: at(-3).toISOString() };
  const r = step({ state: s, current: { ...H, build: '19.2.0.6170000' }, runs: [], now: T0 });
  assert.equal(r.dispatch, null);
  assert.match(r.log.join('\n'), /naechster Takt/);
  const later = step({ state: s, current: { ...H, build: '19.2.0.6170000' }, runs: [], now: at(8) });
  assert.ok(later.dispatch);
  const notSent = step({ state: { ...later.state, pending: { ...later.state.pending, notSent: true } }, current: H, runs: [run(9, 'completed', 'success')], now: at(13) });
  assert.match(notSent.dispatch, /Versuch 2/);
  assert.ok(!('notSent' in notSent.state.pending));
});
