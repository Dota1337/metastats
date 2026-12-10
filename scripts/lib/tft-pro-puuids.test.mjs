// Tests fuer den Pro-Listen-Lader (tft-pro-puuids.mjs).
//
// Warum: ein still leerer Lader liess pro_pool fuer ganze Regionen ausfallen
// (eun1 08.12.2026). Wer hier „Fehler = leere Menge" zurueckbringt, verliert
// die Pro-Zahlen wieder unbemerkt.
//
// Lauf: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadProPuuids, readProListFile, writeProListFile, proListLogLine, PRO_LIST_MAX_AGE_DAYS, PRO_LIST_PAGE,
} from './tft-pro-puuids.mjs';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const dir = () => mkdtempSync(join(tmpdir(), 'pro-liste-'));
const rowsOf = (n, prefix = 'p') => Array.from({ length: n }, (_, i) => ({ puuid: `${prefix}${String(i).padStart(5, '0')}` }));
const okFetch = (rows) => {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const offset = Number(/offset=(\d+)/.exec(url)[1]);
    return { ok: true, status: 200, json: async () => rows.slice(offset, offset + PRO_LIST_PAGE) };
  };
  return { fn, calls };
};
const failFetch = (status = 503) => async () => ({ ok: false, status, json: async () => ({}) });
const base = (o) => ({ supaUrl: 'https://supa.invalid', supaKey: 'k', now: () => NOW, sleep: async () => {}, warn: () => {}, ...o });

test('Abruf gelingt: db, Datei atomar geschrieben, keine Zwischendatei bleibt', async () => {
  const d = dir();
  try {
    const file = join(d, 'pro.json');
    const { fn } = okFetch(rowsOf(374));
    const res = await loadProPuuids(base({ fetchImpl: fn, file, persist: true }));
    assert.equal(res.status, 'db');
    assert.equal(res.puuids.size, 374);
    const body = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(body.count, 374);
    assert.deepEqual(readdirSync(d), ['pro.json']);
    assert.equal(proListLogLine(res), '[pro-liste] db 374');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('mehr als eine Seite: alle Seiten, nur Zeilen mit puuid', async () => {
  const { fn, calls } = okFetch(rowsOf(PRO_LIST_PAGE + 5));
  const res = await loadProPuuids(base({ fetchImpl: fn, file: null }));
  assert.equal(res.puuids.size, PRO_LIST_PAGE + 5);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(u => u.includes('puuid=not.is.null')));
});

test('3 Fehler mit gueltiger Datei → Datei; ohne Datei → none (nie still leer)', async () => {
  const d = dir();
  try {
    const file = join(d, 'pro.json');
    writeProListFile(file, new Set(['a', 'b']), { now: NOW - 2 * 86_400_000 });
    let n = 0;
    const counting = async () => { n++; return { ok: false, status: 500, json: async () => ({}) }; };
    const res = await loadProPuuids(base({ fetchImpl: counting, file }));
    assert.equal(n, 3);
    assert.equal(res.status, 'file');
    assert.deepEqual([...res.puuids].sort(), ['a', 'b']);
    const none = await loadProPuuids(base({ fetchImpl: failFetch(), file: join(d, 'fehlt.json') }));
    assert.equal(none.status, 'none');
    assert.equal(none.puuids.size, 0);
    assert.match(proListLogLine(none), /NONE/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('0 Zeilen gilt als Fehler → Datei', async () => {
  const d = dir();
  try {
    const file = join(d, 'pro.json');
    writeProListFile(file, new Set(['a']), { now: NOW });
    const res = await loadProPuuids(base({ fetchImpl: okFetch([]).fn, file, persist: true }));
    assert.equal(res.status, 'file');
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).count, 1, 'leere Antwort ueberschreibt die Datei nicht');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('Datei zu alt, kaputt, falsche Anzahl oder leere Eintraege → nicht benutzt', () => {
  const d = dir();
  try {
    const file = join(d, 'pro.json');
    writeProListFile(file, new Set(['a']), { now: NOW - (PRO_LIST_MAX_AGE_DAYS + 1) * 86_400_000 });
    assert.equal(readProListFile(file, { now: NOW }), null, 'zu alt');
    writeFileSync(file, '{kaputt');
    assert.equal(readProListFile(file, { now: NOW }), null);
    const good = { format: 1, savedAt: new Date(NOW).toISOString(), count: 2, puuids: ['a', 'b'] };
    writeFileSync(file, JSON.stringify({ ...good, count: 3 }));
    assert.equal(readProListFile(file, { now: NOW }), null, 'Anzahl passt nicht');
    writeFileSync(file, JSON.stringify({ ...good, puuids: ['a', ''] }));
    assert.equal(readProListFile(file, { now: NOW }), null, 'leerer Eintrag');
    writeFileSync(file, JSON.stringify({ ...good, format: 2 }));
    assert.equal(readProListFile(file, { now: NOW }), null, 'fremdes Format');
    writeFileSync(file, JSON.stringify(good));
    assert.deepEqual(readProListFile(file, { now: NOW }).puuids, ['a', 'b']);
    assert.equal(readProListFile(null), null);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('Abbruch: keine weiteren Versuche, Pause endet sofort, Ergebnis stopped', async () => {
  let n = 0;
  let stop = false;
  const fn = async () => { n++; stop = true; return { ok: false, status: 500, json: async () => ({}) }; };
  let slept = 0;
  const res = await loadProPuuids(base({ fetchImpl: fn, file: null, shouldStop: () => stop, sleep: async ms => { slept += ms; } }));
  assert.equal(res.status, 'stopped');
  assert.equal(n, 1);
  assert.equal(slept, 0);
});

test('Pausen 30 s / 60 s zwischen den Versuchen', async () => {
  let slept = 0;
  await loadProPuuids(base({ fetchImpl: failFetch(), file: null, sleep: async ms => { slept += ms; } }));
  assert.equal(slept, 90_000);
});

test('ohne Schluessel: disabled, mit gueltiger Datei die Datei', async () => {
  const d = dir();
  try {
    let called = false;
    const fn = async () => { called = true; return { ok: true, json: async () => [] }; };
    const res = await loadProPuuids(base({ supaKey: '', fetchImpl: fn, file: join(d, 'fehlt.json') }));
    assert.equal(res.status, 'disabled');
    assert.equal(called, false);
    const file = join(d, 'pro.json');
    writeProListFile(file, new Set(['a']), { now: NOW });
    assert.equal((await loadProPuuids(base({ supaKey: undefined, fetchImpl: fn, file }))).status, 'file');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// Quelltext-Waechter: die vier Aufrufer laden ueber die Lib und fragen
// tft_pro_players nicht selbst ab (sonst kommt die stille Kopie zurueck).
test('Aufrufer nutzen die Lib, keine eigene Abfrage von tft_pro_players', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  for (const f of ['scripts/collect-tft-allranks.mjs', 'scripts/collect-tft-slice.mjs', 'scripts/compare-tft-slices.mjs',
    'scripts/recount-comp-day.mjs', 'scripts/crawl-allranks-all-regions.mjs']) {
    const src = readFileSync(join(root, f), 'utf8');
    assert.match(src, /from '\.\/lib\/tft-pro-puuids\.mjs'/, `${f} importiert die Lib`);
    assert.doesNotMatch(src, /tft_pro_players/, `${f} fragt tft_pro_players nicht selbst ab`);
  }
});

// Treiber nur als Quelltext pruefen (nie importieren: Top-Level-main).
test('Treiber: Exit 4 eines Kindes ist kein Fehlversuch, Kinder bekommen die Liste', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const src = readFileSync(join(root, 'scripts/crawl-allranks-all-regions.mjs'), 'utf8').replace(/\r\n/g, '\n');
  const i = src.indexOf('err.exitCode === PRO_LIST_EXIT_CODE');
  const j = src.indexOf('recordAttempt(cursor, region)');
  assert.ok(i > 0 && j > i, 'Pruefung auf Exit 4 vor recordAttempt');
  assert.match(src.slice(i, j), /return;/, 'Exit 4 kehrt vor dem Fehlversuch zurueck');
  assert.match(src, /\.\.\.proListArgs/, 'Kinder bekommen --pro-list');
  assert.match(src, /process\.exit\(DEFER_EXIT_CODE\);\n\s*}\n\n\s*\/\/ Substantial failure/, 'Lauf mit Exit-4-Kind endet mit 75 vor der Fehlerquote');
});
