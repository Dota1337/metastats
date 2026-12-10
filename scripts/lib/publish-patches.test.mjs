/**
 * Tests fuer die Patch-Aufloesung des Publishers (publish-patches.mjs).
 *
 * Warum: am 10.12.2026 nahm der Publisher nach einer gescheiterten Probe den
 * Patch aus dem Manifest von gestern (19.1b), obwohl die DB schon 19.1c kannte
 * — alle Antworten verworfen, nichts veroeffentlicht. Im zweiten Lauf kam der
 * Vorpatch aus dem Manifest (19.1 statt 19.1b).
 *
 * Lauf: npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  answerSetGap, apiPatchList, createDriftWatch, dbPatchList, DRIFT_STOP_AFTER, payloadSet, probeFromPayloads,
  resolvePublisherPatches, setGapReason,
} from './publish-patches.mjs';
import { readFileSync } from 'node:fs';

// DB-Zeilen wie am 10.12. (Journal „Patch-Fingerabdruecke aus der DB"; 18.x
// Spielzahlen als Annahme). pg liefert total_matches (int8) als Text.
const row = (patch, set, first, last, total) => ({ patch, set_number: set, first_day: first, last_day: last, total_matches: String(total) });
const DB_1012 = [
  row('19.1c', 19, '2026-12-09', '2026-12-09', 576032),
  row('19.1b', 19, '2026-12-03', '2026-12-08', 3498072),
  row('19.1', 19, '2026-12-01', '2026-12-02', 597272),
  row('18.7', 18, '2026-11-17', '2026-11-30', 2760000),
  row('18.6', 18, '2026-11-03', '2026-11-16', 3100000),
];
const MANIFEST_0912 = { current: '19.1b', previous: '19.1' };
const NO_PROBE = { current: null, previous: null, previousKnown: false };

test('10.12., erster Lauf: Probe weg → DB kennt 19.1c, Vorpatch 19.1b (nicht das Manifest)', () => {
  const r = resolvePublisherPatches({ probe: NO_PROBE, dbRows: DB_1012, setNumber: 19, manifest: MANIFEST_0912 });
  assert.equal(r.current, '19.1c');
  assert.equal(r.previous, '19.1b');
  assert.equal(r.source, 'db');
  assert.equal(r.previousFrom, 'db');
});

test('10.12., zweiter Lauf: current aus der Probe, Vorpatch-Probe weg → 19.1b aus der DB statt 19.1', () => {
  const r = resolvePublisherPatches({
    probe: { current: '19.1c', previous: null, previousKnown: false }, dbRows: DB_1012, setNumber: 19, manifest: MANIFEST_0912,
  });
  assert.deepEqual([r.current, r.previous, r.source, r.previousFrom], ['19.1c', '19.1b', 'api', 'db']);
});

test('Probe vollstaendig → Probe gilt; abweichende DB nur als Warnung', () => {
  const r = resolvePublisherPatches({
    probe: { current: '19.1b', previous: '19.1', previousKnown: true }, dbRows: DB_1012, setNumber: 19, manifest: MANIFEST_0912,
  });
  assert.deepEqual([r.current, r.previous, r.source, r.previousFrom], ['19.1b', '19.1', 'api', 'api']);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /19\.1b.*19\.1c/);
});

test('Patch-Liste der Seite kommt vor der DB (Instanzen noch alt → ihre Sicht gilt)', () => {
  const apiList = [
    { patch: '19.1b', first_day: '2026-12-03', last_day: '2026-12-08' },
    { patch: '19.1', first_day: '2026-12-01', last_day: '2026-12-02' },
  ];
  const r = resolvePublisherPatches({ probe: NO_PROBE, apiList, dbRows: DB_1012, setNumber: 19, manifest: null });
  assert.deepEqual([r.current, r.previous, r.source, r.previousFrom], ['19.1b', '19.1', 'api-liste', 'api-liste']);
  assert.match(r.warnings.join(' '), /19\.1c/);
});

test('Liste der Seite ohne den Probe-Patch → Vorpatch aus der DB', () => {
  const apiList = [{ patch: '19.1b', first_day: '2026-12-03', last_day: '2026-12-08' }];
  const r = resolvePublisherPatches({
    probe: { current: '19.1c', previous: null, previousKnown: false }, apiList, dbRows: DB_1012, setNumber: 19,
  });
  assert.deepEqual([r.current, r.previous, r.previousFrom], ['19.1c', '19.1b', 'db']);
});

test('Set-Start: nur 19.1 im neuen Set → kein Vorpatch, auch nicht 18.7 aus dem Manifest', () => {
  const rows = [row('19.1', 19, '2026-12-01', '2026-12-01', 60696), ...DB_1012.slice(3)];
  const r = resolvePublisherPatches({ probe: NO_PROBE, dbRows: rows, setNumber: 19, manifest: { current: '18.7', previous: '18.6' } });
  assert.equal(r.current, '19.1');
  assert.equal(r.previous, null);
  assert.equal(r.previousFrom, 'db');
});

test('Set-Start ueber die Probe: Vorpatch-Antwort mit Liste und ohne Patch = kein Vorpatch', () => {
  const probe = probeFromPayloads(
    { filters: { patch: '19.1' }, patches: [{ patch: '19.1' }] },
    { filters: { patch: null }, patches: [{ patch: '19.1' }] },
  );
  assert.deepEqual(probe, { current: '19.1', previous: null, previousKnown: true });
  const r = resolvePublisherPatches({ probe, dbRows: DB_1012, setNumber: 19, manifest: { current: '19.1', previous: '18.7' } });
  assert.equal(r.previous, null);
  assert.equal(r.previousFrom, 'api');
});

test('Vorpatch-Antwort aus dem Fehlerspeicher (leere Liste) zaehlt nicht als Antwort', () => {
  const probe = probeFromPayloads({ filters: { patch: '19.1c' }, patches: [{ patch: '19.1c' }] }, { filters: { patch: null }, patches: [] });
  assert.equal(probe.previousKnown, false);
  const r = resolvePublisherPatches({ probe, dbRows: DB_1012, setNumber: 19 });
  assert.equal(r.previous, '19.1b');
  // gescheiterte Abrufe
  assert.deepEqual(probeFromPayloads(null, null), { current: null, previous: null, previousKnown: false });
});

test('Set der Box unbekannt → DB-Stufe uebersprungen, Manifest wie bisher', () => {
  const r = resolvePublisherPatches({ probe: NO_PROBE, dbRows: DB_1012, setNumber: null, manifest: MANIFEST_0912 });
  assert.deepEqual([r.current, r.previous, r.source, r.previousFrom], ['19.1b', '19.1', 'manifest', 'manifest']);
  assert.match(r.warnings.join(' '), /Set der Box unbekannt/);
});

test('DB kennt schon ein neueres Set als die Box → DB-Stufe uebersprungen', () => {
  const rows = [row('20.1', 20, '2026-12-16', '2026-12-16', 400000), ...DB_1012];
  const d = dbPatchList(rows, 19);
  assert.equal(d.list, null);
  assert.match(d.why, /Set 20/);
  const r = resolvePublisherPatches({ probe: NO_PROBE, dbRows: rows, setNumber: 19, manifest: MANIFEST_0912 });
  assert.equal(r.source, 'manifest');
});

test('Manifest-Vorpatch nur bei gleichem current', () => {
  const r = resolvePublisherPatches({ probe: { current: '19.1c', previous: null, previousKnown: false }, manifest: MANIFEST_0912 });
  assert.equal(r.current, '19.1c');
  assert.equal(r.previous, null);
  assert.equal(r.previousFrom, null);
  // gleicher current, anderes Set beim Vorpatch → nicht uebernehmen
  const r2 = resolvePublisherPatches({ probe: { current: '19.1', previous: null, previousKnown: false }, manifest: { current: '19.1', previous: '18.7' } });
  assert.equal(r2.previous, null);
  const r3 = resolvePublisherPatches({ probe: { current: '19.1b', previous: null, previousKnown: false }, manifest: MANIFEST_0912 });
  assert.equal(r3.previous, '19.1');
});

test('Neuer Patch unter 100.000 Spielen bleibt hinter dem etablierten', () => {
  const rows = [row('19.1c', 19, '2026-12-09', '2026-12-09', 40000), ...DB_1012.slice(1)];
  const r = resolvePublisherPatches({ probe: NO_PROBE, dbRows: rows, setNumber: 19 });
  assert.deepEqual([r.current, r.previous], ['19.1b', '19.1']);
});

test('Spielzahl als Zahl oder Text gleich', () => {
  const asNumber = DB_1012.map((r) => ({ ...r, total_matches: Number(r.total_matches) }));
  assert.deepEqual(dbPatchList(asNumber, 19).list.map((r) => r.patch), dbPatchList(DB_1012, 19).list.map((r) => r.patch));
});

// Gleichlauf mit Seite und Vorab-Rechnung: app/lib/patch-gleichlauf.test.mjs.

test('Patch-Liste der Seite: leer, ohne Daten oder kaputt = gescheitert', () => {
  assert.equal(apiPatchList(null), null);
  assert.equal(apiPatchList({ hasData: false, patches: [] }), null);
  assert.equal(apiPatchList({ patches: [{ patch: '' }] }), null);
  assert.equal(apiPatchList({ patches: 'x' }), null);
  assert.equal(apiPatchList({ hasData: true, patches: [{ patch: '19.1c' }] }).length, 1);
});

test('Alles gescheitert → kein current (Treiber bricht mit Exit 3 ab)', () => {
  const r = resolvePublisherPatches({ probe: NO_PROBE, apiList: [], dbRows: [], setNumber: 19, manifest: null });
  assert.deepEqual([r.current, r.previous, r.source], [null, null, null]);
  assert.deepEqual(resolvePublisherPatches().current, null);
});

// --- Drift-Wache ------------------------------------------------------------
const drift = (p) => ({ skipped: true, reason: `patch drift: key=19.1b body=${p}`, driftPatch: p });

test(`Drift-Wache: ${DRIFT_STOP_AFTER}× derselbe andere Patch ohne Erfolg → Stopp`, () => {
  const w = createDriftWatch();
  for (let i = 0; i < DRIFT_STOP_AFTER - 1; i++) w.note('current', drift('19.1c'));
  assert.equal(w.stopped, false);
  w.note('current', { error: 'HTTP 502' }); // Fehler dazwischen: weder dafuer noch dagegen
  w.note('current', { skipped: true, reason: 'empty payload' });
  w.note('previous', drift('19.1b')); // Vorpatch-Abfragen zaehlen nicht
  w.note('previous', { reused: true, key: 'k' }); // Wiederverwendung zaehlt nicht
  assert.equal(w.stopped, false);
  w.note('current', drift('19.1c'));
  assert.equal(w.stopped, true);
  assert.equal(w.patch, '19.1c');
  assert.equal(w.seen, DRIFT_STOP_AFTER);
});

test('Drift-Wache: Erfolg vorher oder gemischte Patches → kein Stopp', () => {
  const ok = createDriftWatch();
  ok.note('previous', { uploaded: true, key: 'k', bytes: 1 });
  for (let i = 0; i < 10; i++) ok.note('current', drift('19.1c'));
  assert.equal(ok.stopped, false);
  const mixed = createDriftWatch();
  mixed.note('current', drift('19.1c'));
  mixed.note('current', drift('19.1'));
  for (let i = 0; i < 10; i++) mixed.note('current', drift('19.1c'));
  assert.equal(mixed.stopped, false);
  const dry = createDriftWatch(); // Probelauf: Ergebnis ohne skipped/error = gelungen
  dry.note('current', { uploaded: false, key: 'k', bytes: 1 });
  for (let i = 0; i < 10; i++) dry.note('current', drift('19.1c'));
  assert.equal(dry.stopped, false);
});

// --- Set-Luecke (User-Entscheid 10.12.2026) --------------------------------

test('Set-Luecke: Seite filtert Set 19, nennt 18.7 → Abbruch mit Grund', () => {
  const g = setGapReason({ current: '18.7', siteSet: 19, boxSet: null });
  assert.equal(g?.set, 19);
  assert.equal(g?.source, 'Seite');
  assert.match(g.reason, /Seite filtert Set 19, nennt aber Patch 18\.7 \(Set 18\)/);
});

test('Set-Luecke: Seite gilt vor der Box (beide Verzugs-Richtungen)', () => {
  // Box haengt nach (Set 18), Seite schon auf 19 → Abbruch.
  assert.equal(setGapReason({ current: '18.7', siteSet: 19, boxSet: 18 })?.source, 'Seite');
  // Seite noch auf 18 (Vercel-Bau gescheitert), Box schon 19 → kein Abbruch.
  assert.equal(setGapReason({ current: '18.7', siteSet: 18, boxSet: 19 }), null);
});

test('Set-Luecke: Probe ohne Set → Box-Set als Rueckfall', () => {
  assert.equal(setGapReason({ current: '18.7', siteSet: null, boxSet: 19 })?.source, 'Box');
  assert.equal(setGapReason({ current: '19.1c', siteSet: null, boxSet: 19 }), null);
});

test('Set-Luecke: fail-open und Normalfaelle → null', () => {
  assert.equal(setGapReason({ current: '18.7' }), null, 'beide Sets unbekannt');
  assert.equal(setGapReason({ current: null, siteSet: 19 }), null, 'kein Patch');
  assert.equal(setGapReason({ current: 'B-Patch', siteSet: 19 }), null, 'Patch ohne Set-Praefix');
  assert.equal(setGapReason({ current: '19.1', siteSet: 19 }), null, 'Set-Start N.1 (wenige Spiele)');
  assert.equal(setGapReason({ current: '20.1', siteSet: 19 }), null, 'Patch neuer als Set');
  for (const bad of ['19', 0, -1, 19.5, NaN]) {
    assert.equal(setGapReason({ current: '18.7', siteSet: bad }), null, `siteSet ${String(bad)} ignoriert`);
  }
  assert.equal(setGapReason(), null);
});

test('payloadSet: Liste filters.set, Detail filters.setNumber, sonst null', () => {
  assert.equal(payloadSet({ filters: { set: 19 } }), 19);
  assert.equal(payloadSet({ filters: { setNumber: 19 } }), 19);
  assert.equal(payloadSet({ filters: { set: null } }), null);
  assert.equal(payloadSet({ filters: { set: '19' } }), null);
  assert.equal(payloadSet(null), null);
});

test('answerSetGap: leere Antwort in der Luecke → Grund; normale Antworten → null', () => {
  assert.match(answerSetGap({ hasData: false, filters: { set: 19, patch: '18.7' } }), /Set 19/);
  assert.match(answerSetGap({ hasData: false, comp: null, filters: { setNumber: 19, patch: '18.7' } }), /Set 19/);
  assert.equal(answerSetGap({ hasData: true, filters: { set: 19, patch: '19.1c' } }), null);
  assert.equal(answerSetGap({ hasData: false, filters: { set: 19, patch: '19.1c' } }), null, 'echt leer bleibt leer');
  assert.equal(answerSetGap({ hasData: false, filters: { set: null, patch: '18.7' } }), null, 'sets=any');
  assert.equal(answerSetGap(null), null);
  assert.equal(answerSetGap({ hasData: false }), null);
});

// Der Treiber darf lokal nicht laufen — Reihenfolge im Quelltext pruefen.
test('Herausgeber: Set-Pruefung je Antwort vor der Leer-Pruefung, Abbruch nach dem MERGE-Block', () => {
  const src = readFileSync(new URL('../publish-snapshot-bundle.mjs', import.meta.url), 'utf8');
  const fnList = src.indexOf('async function publishPermutation(');
  const fnDet = src.indexOf('async function publishDetailPermutation(');
  assert.ok(fnList > 0 && fnDet > fnList, 'beide Funktionen gefunden');
  const list = src.slice(fnList, fnDet);
  assert.ok(list.indexOf('answerSetGap(payload)') > 0, 'Liste prueft je Antwort');
  assert.ok(list.indexOf('answerSetGap(payload)') < list.indexOf('payload.hasData === false'), 'Liste: vor der Leer-Pruefung');
  const det = src.slice(fnDet, fnDet + 4000);
  assert.ok(det.indexOf('answerSetGap(payload)') > 0, 'Detail prueft je Antwort');
  assert.ok(det.indexOf('answerSetGap(payload)') < det.indexOf('payload.hasData === false'), 'Detail: vor der Leer-Pruefung');
  const gap = src.indexOf('setGapReason({ current: patches.current, siteSet: _siteSet, boxSet: _boxSet })');
  assert.ok(gap > src.indexOf('manifest-mode=REPLACE'), 'nach dem MERGE/REPLACE-Block');
  assert.ok(gap < src.indexOf('const tryReuse'), 'vor jeder Arbeit');
});
