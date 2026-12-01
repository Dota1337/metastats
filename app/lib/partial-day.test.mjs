/**
 * Teiltag (Plan Teil 3, 01.12.2026): „N Tage" = N volle Tage bis E plus der
 * laufende Tag D = E + 1 aus den 3-Stunden-Stuecken, nur mit TFT_PARTIAL_DAY=1.
 * Getestet: Fenster an/aus (aus = Byte fuer Byte wie bisher), Teiltag-Auswahl
 * aus tft_daily_slice_meta, Vorab-Rechnung, Leser (Besucher/Publisher) und
 * Gleichlauf mit der .generated.mjs der Box.
 *
 * Lauf: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as ts from './snapshot-matrix.ts';
import * as gen from './snapshot-matrix.generated.mjs';
import { partialDayOf, partialFields } from './tft-supabase-reader.ts';

const E = '2026-12-01';
const D = '2026-12-02';
const cur = { first_day: '2026-11-26', last_day: E };

test('dataWindow: ohne Teiltag unveraendert, mit D = E + 1 bis D', () => {
  for (const m of [ts, gen]) {
    const off = m.dataWindow({ dataEnd: E, requestedDays: 3, patchFilter: null, patch: cur });
    assert.deepEqual(off, { startDay: '2026-11-29', endDay: E, days: 3 });
    // partialEnd null/undefined → identisch
    assert.deepEqual(m.dataWindow({ dataEnd: E, requestedDays: 3, patchFilter: null, patch: cur, partialEnd: null }), off);
    const on = m.dataWindow({ dataEnd: E, requestedDays: 3, patchFilter: null, patch: cur, partialEnd: D });
    assert.deepEqual(on, { startDay: '2026-11-29', endDay: D, days: 4 });
    // 1 Tag: E + D
    assert.deepEqual(m.dataWindow({ dataEnd: E, requestedDays: 1, patchFilter: null, patch: cur, partialEnd: D }),
      { startDay: E, endDay: D, days: 2 });
  }
});

test('dataWindow: Teiltag nur fuer D = E + 1, nicht bei Luecke oder altem Tag', () => {
  for (const m of [ts, gen]) {
    const base = { dataEnd: E, requestedDays: 3, patchFilter: null, patch: cur };
    assert.equal(m.dataWindow({ ...base, partialEnd: '2026-12-03' }).endDay, E);
    assert.equal(m.dataWindow({ ...base, partialEnd: E }).endDay, E);
    assert.equal(m.dataWindow({ ...base, partialEnd: '2026-11-30' }).endDay, E);
    assert.equal(m.dataWindow({ ...base, partialEnd: 'kaputt' }).endDay, E);
  }
});

test('dataWindow: beendeter Patch und Patch-Tag-Ausnahme bekommen keinen Teiltag', () => {
  for (const m of [ts, gen]) {
    // Vorpatch endet vor E → Fenster endet an seinem letzten Tag, D zaehlt nicht.
    const prev = { first_day: '2026-11-19', last_day: '2026-11-25' };
    const w = m.dataWindow({ dataEnd: E, requestedDays: 3, patchFilter: '19.2', patch: prev, partialEnd: D });
    assert.deepEqual(w, { startDay: '2026-11-23', endDay: '2026-11-25', days: 3 });
    // Gefilterter laufender Patch (letzter Tag = E): Teiltag gilt, Start nie vor Patch-Start.
    const f = m.dataWindow({ dataEnd: E, requestedDays: 7, patchFilter: '19.3', patch: cur, partialEnd: D });
    assert.deepEqual(f, { startDay: '2026-11-26', endDay: D, days: 7 });
    // Patch ohne vollen Tag (erster Tag > E): Ende = sein letzter Tag wie bisher.
    const fresh = { first_day: D, last_day: D };
    assert.equal(m.dataWindow({ dataEnd: E, requestedDays: 3, patchFilter: null, patch: fresh, partialEnd: D }).endDay, D);
  }
});

test('partialDayFor + pickPartialDay', () => {
  for (const m of [ts, gen]) {
    assert.equal(m.partialDayFor(E, D), D);
    assert.equal(m.partialDayFor(E, '2026-12-03'), null);
    assert.equal(m.partialDayFor(null, D), null);
    assert.equal(m.partialDayFor(E, null), null);
    const rows = [
      { region: 'euw1', set_number: 19, day: D, slice_at: '2026-12-02T08:40:00.000Z' },
      { region: 'kr', set_number: 19, day: D, slice_at: '2026-12-02T11:35:00.000Z' },
      // fremde Region, fremdes Set, alter Tag: zaehlen nicht
      { region: 'xx1', set_number: 19, day: D, slice_at: '2026-12-02T13:00:00.000Z' },
      { region: 'euw1', set_number: 18, day: D, slice_at: '2026-12-02T14:00:00.000Z' },
      { region: 'euw1', set_number: 19, day: E, slice_at: '2026-12-01T23:00:00.000Z' },
    ];
    assert.deepEqual(m.pickPartialDay(rows, { dataEnd: E, regions: ['euw1', 'kr'], setNumber: 19 }),
      { partialThrough: D, partialAt: '2026-12-02T11:35:00.000Z' });
    assert.equal(m.pickPartialDay([], { dataEnd: E }), null);
    assert.equal(m.pickPartialDay(rows, { dataEnd: null }), null);
    assert.equal(m.pickPartialDay(rows, { dataEnd: 'kaputt' }), null);
    // Stuecke nur fuer Tage > E + 1 (Luecke) → kein Teiltag
    assert.equal(m.pickPartialDay(rows, { dataEnd: '2026-11-29', regions: ['euw1', 'kr'], setNumber: 19 }), null);
  }
});

test('compPrecomputeJobs: mit Teiltag enden die Fenster des laufenden Patches an D, Vorpatch bleibt', () => {
  const patches = [
    { patch: '19.3', set_number: 19, first_day: '2026-11-26', last_day: E },
    { patch: '19.2', set_number: 19, first_day: '2026-11-19', last_day: '2026-11-25' },
  ];
  const off = gen.compPrecomputeJobs({ patches, setNumber: 19, today: new Date('2026-12-02T10:00:00Z'), dataEnd: E });
  const on = gen.compPrecomputeJobs({ patches, setNumber: 19, today: new Date('2026-12-02T10:00:00Z'), dataEnd: E, partialEnd: D });
  // ohne Teiltag: dieselben Jobs wie mit partialEnd null
  assert.deepEqual(gen.compPrecomputeJobs({ patches, setNumber: 19, today: new Date('2026-12-02T10:00:00Z'), dataEnd: E, partialEnd: null }), off);
  const cur3 = on.find(j => j.patchKey === '' && j.requestedDays === 3);
  assert.equal(cur3.windowEnd, D);
  assert.equal(cur3.dataStart, '2026-11-29');
  assert.equal(cur3.days, 4);
  const prev3 = on.find(j => j.patchKey === '19.2' && j.requestedDays === 3);
  assert.equal(prev3.windowEnd, '2026-11-25');
  assert.ok(off.every(j => j.windowEnd !== D));
  // gleiche Anzahl Jobs (kein Fenster faellt weg)
  assert.equal(on.length, off.length);
});

test('Leser: Schalter aus → kein Teiltag, auch mit Manifest und Publisher-Parametern', () => {
  const prev = process.env.TFT_PARTIAL_DAY;
  try {
    delete process.env.TFT_PARTIAL_DAY;
    const manifest = { builtAt: new Date().toISOString(), dataThrough: E, current: '19.3', partialThrough: D, partialAt: new Date().toISOString() };
    assert.equal(partialDayOf({ dataEnd: E, publisher: false, searchParams: new URLSearchParams(), manifest }), null);
    const qs = new URLSearchParams({ pend: D, pat: new Date().toISOString() });
    assert.equal(partialDayOf({ dataEnd: E, publisher: true, searchParams: qs, manifest: null }), null);
    assert.deepEqual(partialFields({}), {});
  } finally {
    if (prev === undefined) delete process.env.TFT_PARTIAL_DAY; else process.env.TFT_PARTIAL_DAY = prev;
  }
});

test('Leser: Schalter an — Besucher aus frischem Manifest, Publisher nur aus seinen Parametern', () => {
  const prev = process.env.TFT_PARTIAL_DAY;
  try {
    process.env.TFT_PARTIAL_DAY = '1';
    const at = new Date(Date.now() - 30 * 60_000).toISOString();
    const manifest = { builtAt: new Date().toISOString(), dataThrough: E, current: '19.3', partialThrough: D, partialAt: at };
    const none = new URLSearchParams();
    assert.deepEqual(partialDayOf({ dataEnd: E, publisher: false, searchParams: none, manifest }), { partialThrough: D, partialAt: at });
    // Besucher mit aelterem &end= (E - 1): D ist nicht E' + 1 → kein Teiltag
    assert.equal(partialDayOf({ dataEnd: '2026-11-30', publisher: false, searchParams: none, manifest }), null);
    // Manifest alt (> 50 h) oder ohne Feld → nichts
    assert.equal(partialDayOf({ dataEnd: E, publisher: false, searchParams: none, manifest: { ...manifest, builtAt: '2026-01-01T00:00:00Z' } }), null);
    assert.equal(partialDayOf({ dataEnd: E, publisher: false, searchParams: none, manifest: { ...manifest, partialThrough: null } }), null);
    // Besucher-Parameter &pend= werden ignoriert
    const forged = new URLSearchParams({ pend: D, pat: at });
    assert.equal(partialDayOf({ dataEnd: E, publisher: false, searchParams: forged, manifest: null }), null);
    // Publisher: nur mit gueltigem pend (= E + 1) und pat
    assert.deepEqual(partialDayOf({ dataEnd: E, publisher: true, searchParams: forged, manifest: null }), { partialThrough: D, partialAt: at });
    assert.equal(partialDayOf({ dataEnd: E, publisher: true, searchParams: new URLSearchParams({ pend: '2026-12-03', pat: at }), manifest: null }), null);
    assert.equal(partialDayOf({ dataEnd: E, publisher: true, searchParams: new URLSearchParams({ pend: D }), manifest: null }), null);
    assert.equal(partialDayOf({ dataEnd: E, publisher: true, searchParams: new URLSearchParams({ pend: D, pat: '2020-01-01T00:00:00Z' }), manifest: null }), null);
    assert.deepEqual(partialFields({ partialThrough: D, partialAt: at }), { partialThrough: D, partialAt: at });
  } finally {
    if (prev === undefined) delete process.env.TFT_PARTIAL_DAY; else process.env.TFT_PARTIAL_DAY = prev;
  }
});
