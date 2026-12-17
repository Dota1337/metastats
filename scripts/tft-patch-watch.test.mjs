import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { notesFromHtml } from './detect-tft-bpatches.mjs';
import { WATCH_ACK_STEP, WATCH_RUN_TITLE } from './lib/gh-workflow-dispatch.mjs';
import {
  MAX_ATTEMPTS, RUN_TITLE, STUCK_MIN, ackStatus, changedSignals, isNewer, livePatchSignal, mergeHandled, pageSignal, step, watchPages,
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

test('laufender Patch als Signal: Tageswechsel auf from_day loest aus, Sammeltag folgt um 05 UTC', () => {
  assert.equal(livePatchSignal(META, new Date('2026-12-14T23:59:00Z')), '19.1|19.1');
  assert.equal(livePatchSignal(META, new Date('2026-12-15T00:02:00Z')), '19.2|19.1');
  assert.equal(livePatchSignal(META, new Date('2026-12-15T05:02:00Z')), '19.2|19.2');
  assert.equal(livePatchSignal(null, new Date()), null);
  const h = { patch: '19.1|19.1' };
  assert.deepEqual(changedSignals(h, { patch: '19.2|19.1' }), ['Laufender Patch 19.1|19.1 → 19.2|19.1']);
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

const H = { patch: '19.2|19.2', build: '19.2.0.6161465', ddragon: '16.24.1', metatft: '19.2|2026-12-15T20:41:35Z', notes: { '19.2': 'aaa', '19.3': '404', '20.1': '404' } };

test('Aenderungen: neue Version, neue Seite, Mid-Abschnitt; unbekannt zaehlt nie', () => {
  assert.deepEqual(changedSignals(H, H), []);
  assert.deepEqual(changedSignals(H, { ...H, build: '19.2.0.6170000' }), ['Riot-Spielversion 19.2.0.6161465 → 19.2.0.6170000']);
  assert.deepEqual(changedSignals(H, { ...H, notes: { ...H.notes, '19.3': 'bbb' } }), ['Notes 19.3 neu']);
  assert.deepEqual(changedSignals(H, { ...H, notes: { ...H.notes, '19.2': 'ccc' } }), ['Notes 19.2 geaendert']);
  assert.deepEqual(changedSignals(H, { ...H, metatft: '19.2b|2026-12-18T01:00:00Z' }), ['MetaTFT-Patch 19.2|2026-12-15T20:41:35Z → 19.2b|2026-12-18T01:00:00Z']);
  // Quelle weg: kein Anstoss
  assert.deepEqual(changedSignals(H, { patch: null, build: null, ddragon: null, metatft: null, notes: { '19.2': null, '19.3': null } }), []);
  // Seite verschwindet (200 → 404): Anstoss, die Erkennung meldet es
  assert.deepEqual(changedSignals(H, { ...H, notes: { ...H.notes, '19.2': '404' } }), ['Notes 19.2 verschwunden']);
  // erste Runde ohne Stand: alles Bekannte, 404 ohne Vorgaenger nicht
  assert.deepEqual(changedSignals(undefined, H).length, 5);
});

test('nur neuere Staende zaehlen: alter Stand aus dem Zwischenspeicher ist keine Aenderung', () => {
  assert.equal(isNewer('build', '19.2.0.6161465', '19.2.0.6144448'), false);
  assert.equal(isNewer('build', '19.2.0.6161465', '19.3.0.6200000'), true);
  assert.equal(isNewer('ddragon', '16.24.1', '16.23.1'), false);
  assert.equal(isNewer('ddragon', '16.24.1', '16.24.2'), true);
  assert.equal(isNewer('ddragon', '16.24.1', '17.1.1'), true);
  assert.equal(isNewer('metatft', '19.2|2026-12-15T20:41:35Z', '19.1c|2026-12-08T20:00:00Z'), false);
  assert.equal(isNewer('patch', '19.2|19.2', '19.2|19.1'), true);   // jede Aenderung
  assert.deepEqual(changedSignals(H, { ...H, ddragon: '16.23.1', build: '19.2.0.6144448' }), []);
  // und der quittierte Stand faellt nicht zurueck
  assert.equal(mergeHandled(H, { ...H, ddragon: '16.23.1' }).ddragon, '16.24.1');
});

test('Stand zusammenfuehren: unbekannt behaelt den alten Wert, alte Seiten fallen raus, keine Seiten = alte Notes', () => {
  const m = mergeHandled({ ...H, notes: { ...H.notes, '19.1': 'old' } }, { build: null, ddragon: '16.25.1', metatft: null, notes: { '19.2': null, '19.3': 'new' } });
  assert.deepEqual(m, { ...H, ddragon: '16.25.1', notes: { '19.2': 'aaa', '19.3': 'new' } });
  // tft-set.json nicht lesbar → keine Seite beobachtet: kein Verlust, kein spaeterer Fehl-Anstoss
  const kept = mergeHandled(H, { ...H, notes: {} });
  assert.deepEqual(kept.notes, H.notes);
  assert.deepEqual(changedSignals(kept, H), []);
});

const T0 = new Date('2026-12-18T10:00:00Z');
const at = min => new Date(T0.getTime() + min * 60_000);
const run = (min, status, conclusion, title = `${RUN_TITLE}: x`, ack = conclusion === 'success' ? 'success' : undefined) =>
  ({ display_title: title, created_at: at(min).toISOString(), status, conclusion, ack });

test('Quittung: nur ein eigener gruener Lauf mit gruener Waechter-Quittung nach dem Anstoss', () => {
  const p = { dispatchedAt: T0.toISOString() };
  assert.equal(ackStatus(p, [run(1, 'completed', 'success')], at(5)), 'ok');
  assert.equal(ackStatus(p, [run(1, 'completed', 'success', undefined, 'missing')], at(5)), 'ok');   // alte Workflow-Fassung
  assert.equal(ackStatus(p, [run(1, 'completed', 'success', undefined, 'skipped')], at(5)), 'failed'); // Riots Notes nicht lesbar
  assert.equal(ackStatus(p, [run(1, 'completed', 'success', undefined, null)], at(5)), 'waiting');     // Schritt noch nicht abgefragt
  assert.equal(ackStatus(p, [run(1, 'in_progress', null)], at(5)), 'waiting');
  assert.equal(ackStatus(p, [run(1, 'in_progress', null)], at(STUCK_MIN + 1)), 'lost');               // haengt
  assert.equal(ackStatus(p, [run(1, 'completed', 'failure')], at(5)), 'failed');
  assert.equal(ackStatus(p, [run(1, 'completed', 'cancelled')], at(5)), 'cancelled');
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
  const wait = step({ state: first.state, current: newer, runs: [run(1, 'in_progress', null)], now: at(5), busy: true });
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

test('Takt: nicht durch → neu; Exit 1 erst, wenn der 4. Versuch nicht durch ist; stuendlich weiter', () => {
  let s = step({ state: {}, current: H, runs: [], now: T0 }).state;
  let t = 0;
  for (let i = 2; i <= MAX_ATTEMPTS; i++) {
    t += 25;
    const r = step({ state: s, current: H, runs: [], now: at(t) });
    assert.match(r.dispatch, new RegExp(`Versuch ${i}`));
    s = r.state;
    assert.equal(r.exitCode, 0, `Versuch ${i} gerade abgeschickt`);
  }
  // Lauf des 4. Versuchs rot: jetzt Exit 1, kein neuer Anstoss vor Ablauf der Stunde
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

test('Takt: verdraengter Lauf zaehlt keinen Versuch; laufende Patch-Erkennung → warten statt anstossen', () => {
  const s = step({ state: {}, current: H, runs: [], now: T0 }).state;
  const c = step({ state: s, current: H, runs: [run(1, 'completed', 'cancelled')], now: at(5) });
  assert.match(c.dispatch, /Versuch 1\)/);
  assert.equal(c.state.pending.attempts, 1);
  // Ein anderer Lauf (z. B. Tageslauf 02:17) laeuft oder wartet: kein Anstoss, der ihn verdraengen koennte
  const busyNew = step({ state: { handled: H }, current: { ...H, build: '19.2.0.6170000' }, runs: [], now: T0, busy: true });
  assert.equal(busyNew.dispatch, null);
  assert.equal(busyNew.state.pending, undefined);
  assert.match(busyNew.log.join('\n'), /laeuft gerade/);
  const busyRetry = step({ state: s, current: H, runs: [run(1, 'completed', 'failure')], now: at(5), busy: true });
  assert.equal(busyRetry.dispatch, null);
  assert.equal(busyRetry.state.pending.attempts, 1);
});

test('Takt: Laufliste dauerhaft unbekannt → nach 3 h Exit 1 statt still weiter', () => {
  const s = step({ state: {}, current: H, runs: [], now: T0 }).state;
  const early = step({ state: s, current: H, runs: null, now: at(30), busy: true });
  assert.equal(early.dispatch, null);
  assert.equal(early.exitCode, 0);
  const late = step({ state: s, current: H, runs: null, now: at(STUCK_MIN + 5), busy: true });
  assert.equal(late.exitCode, 1);
  assert.equal(late.dispatch, null);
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

test('Workflow passt zum Waechter: Lauf-Titel und Quittungs-Schritt', () => {
  const yml = readFileSync(new URL('../.github/workflows/tft-bpatch-detect.yml', import.meta.url), 'utf8');
  assert.equal(RUN_TITLE, WATCH_RUN_TITLE);
  assert.ok(yml.includes(`format('${WATCH_RUN_TITLE}: {0}', inputs.reason)`), 'run-name traegt den Waechter-Titel');
  assert.ok(yml.includes(`- name: ${WATCH_ACK_STEP}`), 'Quittungs-Schritt vorhanden');
  assert.ok(yml.includes(`startswith("${WATCH_RUN_TITLE}")`), 'Gate zaehlt Waechter-Laeufe nicht als Termin');
});
