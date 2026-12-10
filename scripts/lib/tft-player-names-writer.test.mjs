// Tests fuer den Namens-Schreiber und den Vertrag daily-crawl/player-names.
// Nur mit falschem fetch, falscher Uhr und Temp-Ordner — nie gegen Supabase.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyFailure, rotateRows, writeNamesChunked, describeResult, nextStatus, recordNamesRun,
  readStatusFile, newestCursor, collectSamples, missingSamples, evaluateNamesStatus, NAMES_STATUS_VERSION,
} from './tft-player-names-writer.mjs';

const puuid = (i) => `P${String(i).padStart(6, '0')}${'x'.repeat(70)}`;
const makeRows = (n) => Array.from({ length: n }, (_, i) => ({
  puuid: puuid(i), game_name: `n${i}`, tag_line: 'EUW', region: 'euw1',
  tier: null, division: null, lp: null, last_seen: '2026-12-09T12:00:00.000Z',
}));
const ok = (n) => ({ ok: true, status: 200, json: async () => n, text: async () => String(n) });
const fail = (status, code) => ({ ok: false, status, json: async () => ({}), text: async () => (code ? `{"code":"${code}","message":"x"}` : '') });
const timeoutErr = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

/** fetch-Attrappe: handler(size, call) liefert Antwort oder wirft. */
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, opts) => {
    const size = JSON.parse(opts.body).p_rows.length;
    calls.push(size);
    return handler(size, calls.length);
  };
  fn.calls = calls;
  return fn;
}
const base = (over) => ({ rpcUrl: 'https://example.invalid/rpc', key: 'k', sleep: async () => {}, ...over });

// ---- Schreiben -------------------------------------------------------------

test('2500 Zeilen: 3 Anfragen 1000/1000/500, nichts verworfen, 3 Stichproben', async () => {
  const f = fakeFetch((size) => ok(Math.floor(size / 2)));
  const r = await writeNamesChunked(base({ rows: makeRows(2500), fetchImpl: f }));
  assert.deepEqual(f.calls, [1000, 1000, 500]);
  assert.equal(r.sent, 2500);
  assert.equal(r.written, 1250);
  assert.equal(r.lostFailed + r.lostBudget, 0);
  assert.equal(r.error, null);
  assert.equal(r.sample.length, 3);
  assert.equal(r.sample[0].puuid, puuid(0));
});

test('57014 bei 1000: halbiert auf 500+500, nichts verworfen', async () => {
  const f = fakeFetch((size, call) => (call === 1 ? fail(500, '57014') : ok(size)));
  const r = await writeNamesChunked(base({ rows: makeRows(1000), fetchImpl: f }));
  assert.deepEqual(f.calls, [1000, 500, 500]);
  assert.equal(r.splits, 1);
  assert.equal(r.sent, 1000);
  assert.equal(r.error, null);
  assert.equal(r.lostFailed, 0);
});

test('57014 bei 1000, 500 und 250: Region endet, alles Uebrige gezaehlt', async () => {
  const f = fakeFetch(() => fail(500, '57014'));
  const r = await writeNamesChunked(base({ rows: makeRows(2000), fetchImpl: f }));
  assert.deepEqual(f.calls, [1000, 500, 250]);
  assert.equal(r.error, 'db-timeout');
  assert.equal(r.lostFailed, 2000);
  assert.equal(r.sent, 0);
});

test('eigener Abbruch (Timeout) wird halbiert und erst nach Wartezeit wiederholt', async () => {
  const waits = [];
  const f = fakeFetch((size, call) => { if (call === 1) throw timeoutErr(); return ok(size); });
  const r = await writeNamesChunked(base({ rows: makeRows(1000), fetchImpl: f, sleep: async (ms) => { waits.push(ms); } }));
  assert.deepEqual(waits, [20_000]);
  assert.deepEqual(f.calls, [1000, 500, 500]);
  assert.equal(r.error, null);
});

test('Sperr-Abbruch 55P03 wird wie 57014 halbiert', async () => {
  const f = fakeFetch((size, call) => (call === 1 ? fail(500, '55P03') : ok(size)));
  const r = await writeNamesChunked(base({ rows: makeRows(1000), fetchImpl: f }));
  assert.equal(r.splits, 1);
  assert.equal(r.lostFailed, 0);
});

test('503 beendet die Region ohne Teilung und ohne zweiten Versuch', async () => {
  const f = fakeFetch((size, call) => (call === 2 ? fail(503) : ok(size)));
  const r = await writeNamesChunked(base({ rows: makeRows(3000), fetchImpl: f }));
  assert.deepEqual(f.calls, [1000, 1000]);
  assert.equal(r.error, 'http-503');
  assert.equal(r.splits, 0);
  assert.equal(r.sent, 1000);
  assert.equal(r.lostFailed, 2000);
});

test('Netzfehler (kein Timeout) beendet die Region', async () => {
  const f = fakeFetch(() => { throw new TypeError('fetch failed'); });
  const r = await writeNamesChunked(base({ rows: makeRows(10), fetchImpl: f }));
  assert.equal(r.error, 'network');
  assert.equal(r.lostFailed, 10);
});

test('Zeitbudget erschoepft: Rest als verworfen gezaehlt, kein „Rest folgt“', async () => {
  let t = 0;
  const f = fakeFetch((size) => { t += 100_000; return ok(size); });
  const r = await writeNamesChunked(base({ rows: makeRows(5000), fetchImpl: f, now: () => t, budgetMs: 250_000 }));
  assert.deepEqual(f.calls, [1000, 1000, 1000]);
  assert.equal(r.lostBudget, 2000);
  assert.equal(r.error, null);
  const line = describeResult(r);
  assert.doesNotMatch(line, /Rest folgt/);
  assert.match(line, /2000 verworfen/);
});

test('Budget wird auch vor jedem Halbierungsversuch geprueft', async () => {
  let t = 0;
  const f = fakeFetch(() => { t += 200_000; return fail(500, '57014'); });
  const r = await writeNamesChunked(base({ rows: makeRows(1000), fetchImpl: f, now: () => t, budgetMs: 300_000 }));
  assert.deepEqual(f.calls, [1000, 500]);
  assert.equal(r.lostBudget, 1000);
});

test('ohne Schluessel: kein Aufruf, Fehler no-key, alles verworfen', async () => {
  const f = fakeFetch((size) => ok(size));
  const r = await writeNamesChunked(base({ rows: makeRows(7), fetchImpl: f, key: '' }));
  assert.equal(f.calls.length, 0);
  assert.equal(r.error, 'no-key');
  assert.equal(r.lostFailed, 7);
});

test('Antwort ohne lesbare Zahl zaehlt als gesendet, 0 geschrieben', async () => {
  const f = fakeFetch(() => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('x'); }, text: async () => '' }));
  const r = await writeNamesChunked(base({ rows: makeRows(5), fetchImpl: f }));
  assert.equal(r.sent, 5);
  assert.equal(r.written, 0);
  assert.equal(r.error, null);
});

test('leere Liste: kein Aufruf, kein Verlust', async () => {
  const f = fakeFetch((size) => ok(size));
  const r = await writeNamesChunked(base({ rows: [], fetchImpl: f }));
  assert.equal(f.calls.length, 0);
  assert.equal(r.error, null);
  assert.equal(r.seen, 0);
});

test('classifyFailure: Codes und Wiederholbarkeit', () => {
  assert.deepEqual(classifyFailure({ status: 500, body: '{"code":"57014"}' }), { code: 'db-timeout', retry: true, wait: false });
  assert.deepEqual(classifyFailure({ status: 500, body: '{"code": "55P03"}' }), { code: 'lock-timeout', retry: true, wait: false });
  assert.deepEqual(classifyFailure({ status: 500, body: '{"code":"23505"}' }), { code: 'http-500', retry: false, wait: false });
  assert.deepEqual(classifyFailure({ status: 522, body: '' }), { code: 'http-522', retry: false, wait: false });
  assert.equal(classifyFailure({ error: Object.assign(new Error(), { name: 'AbortError' }) }).code, 'client-timeout');
  assert.equal(classifyFailure({ error: new TypeError('fetch failed') }).code, 'network');
});

test('rotateRows: gleiche Menge, je Tag anderer Start, ohne Tag nur sortiert', () => {
  const rows = makeRows(1000).reverse();
  const a = rotateRows(rows, '2026-12-10');
  const b = rotateRows(rows, '2026-12-11');
  assert.equal(a.length, 1000);
  assert.deepEqual(new Set(a.map((r) => r.puuid)), new Set(rows.map((r) => r.puuid)));
  assert.notEqual(a[0].puuid, b[0].puuid);
  assert.deepEqual(rotateRows(rows, 'kaputt').map((r) => r.puuid), makeRows(1000).map((r) => r.puuid));
  // Ueber 30 Tage verteilen sich die Startpunkte (kein fester Schnitt).
  const starts = new Set();
  for (let d = 1; d <= 30; d++) starts.add(Math.floor(Number(rotateRows(rows, `2026-11-${String(d).padStart(2, '0')}`)[0].puuid.slice(1, 7)) / 100));
  assert.ok(starts.size >= 8, `nur ${starts.size} Zehntel getroffen`);
});

// ---- Status ----------------------------------------------------------------

const res = (over = {}) => ({ seen: 10, sent: 10, written: 3, requests: 1, splits: 0, lostFailed: 0, lostBudget: 0, error: null, durationMs: 5, sample: [], ...over });

test('lossStreak: Verlust zaehlt hoch, sauberer Lauf setzt zurueck, Abbruch laesst stehen', () => {
  const at = '2026-12-10T06:00:00.000Z';
  const s1 = nextStatus(null, res({ lostFailed: 3, error: 'db-timeout' }), { region: 'kr', day: '2026-12-09', at });
  assert.equal(s1.lossStreak, 1);
  const s2 = nextStatus(s1, res({ lostBudget: 1 }), { region: 'kr', day: '2026-12-10', at });
  assert.equal(s2.lossStreak, 2);
  const s3 = nextStatus(s2, null, { region: 'kr', day: '2026-12-11', at });
  assert.equal(s3.aborted, true);
  assert.equal(s3.lossStreak, 2);
  assert.equal(nextStatus(s3, res(), { region: 'kr', day: '2026-12-12', at }).lossStreak, 0);
  assert.equal(nextStatus({ lossStreak: 'x' }, res({ lostFailed: 1 }), { region: 'kr', day: 'd', at }).lossStreak, 1);
});

test('recordNamesRun: schreibt atomar, liest Vorstand, wirft nie', () => {
  const dir = mkdtempSync(join(tmpdir(), 'names-status-'));
  try {
    assert.equal(recordNamesRun({ dir, region: 'euw1', day: '2026-12-09', result: res({ lostFailed: 2, error: 'db-timeout' }) }), true);
    assert.equal(recordNamesRun({ dir, region: 'euw1', day: '2026-12-10', result: res({ lostBudget: 1 }) }), true);
    const back = readStatusFile(dir, 'euw1');
    assert.equal(back.kind, 'ok');
    assert.equal(back.rec.lossStreak, 2);
    assert.equal(back.rec.v, NAMES_STATUS_VERSION);
    // Ordner ist eine Datei → nicht schreibbar, kein Wurf.
    const blocker = join(dir, 'blocker');
    writeFileSync(blocker, 'x');
    const errs = [];
    assert.equal(recordNamesRun({ dir: blocker, region: 'kr', day: 'd', result: res(), onError: (e) => errs.push(e) }), false);
    assert.equal(errs.length, 1);
    assert.equal(recordNamesRun({ dir: null, region: 'kr', day: 'd', result: res() }), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readStatusFile: fehlend, kaputt, falsche Region, falsche Version', () => {
  const dir = mkdtempSync(join(tmpdir(), 'names-status-'));
  try {
    assert.equal(readStatusFile(dir, 'kr').kind, 'missing');
    writeFileSync(join(dir, 'kr.json'), '{kaputt');
    assert.equal(readStatusFile(dir, 'kr').kind, 'bad');
    writeFileSync(join(dir, 'kr.json'), JSON.stringify({ v: 1, region: 'jp1', at: '2026-12-10T00:00:00Z' }));
    assert.equal(readStatusFile(dir, 'kr').kind, 'bad');
    writeFileSync(join(dir, 'kr.json'), JSON.stringify({ v: 9, region: 'kr', at: '2026-12-10T00:00:00Z' }));
    assert.equal(readStatusFile(dir, 'kr').kind, 'bad');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('newestCursor: juengster Start gewinnt, kaputte und fremde Dateien zaehlen nicht', () => {
  const dir = mkdtempSync(join(tmpdir(), 'names-cursor-'));
  try {
    assert.equal(newestCursor(join(dir, 'gibtsnicht')), null);
    writeFileSync(join(dir, 'daily-crawl-cursor-2026-12-08.json'), JSON.stringify({ day: '2026-12-08', startedAt: '2026-12-09T05:49:46Z', completed: ['kr'] }));
    writeFileSync(join(dir, 'daily-crawl-cursor-2026-12-07.json'), JSON.stringify({ day: '2026-12-07', startedAt: '2026-12-08T05:40:00Z', completed: ['kr', 'euw1'] }));
    writeFileSync(join(dir, 'daily-crawl-cursor-2026-12-09.json'), '{kaputt');
    writeFileSync(join(dir, 'comp-catalog-2026-12-10.json'), JSON.stringify({ startedAt: '2026-12-11T00:00:00Z', completed: [] }));
    const c = newestCursor(dir);
    assert.equal(c.day, '2026-12-08');
    assert.deepEqual(c.completed, ['kr']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Stichprobe: fehlende oder zu alte Zeilen werden gemeldet, fremde Zeichen nie abgefragt', () => {
  const now = Date.parse('2026-12-10T23:00:00Z');
  const files = new Map([
    ['kr', { kind: 'ok', rec: { at: '2026-12-10T08:00:00Z', sample: [{ puuid: puuid(1), last_seen: '2026-12-10T07:00:00Z' }, { puuid: 'a,b)', last_seen: '2026-12-10T07:00:00Z' }] } }],
    ['jp1', { kind: 'ok', rec: { at: '2026-12-07T08:00:00Z', sample: [{ puuid: puuid(2), last_seen: '2026-12-07T07:00:00Z' }] } }],
    ['euw1', { kind: 'ok', rec: { at: '2026-12-10T08:00:00Z', aborted: true, sample: [{ puuid: puuid(3), last_seen: '2026-12-10T07:00:00Z' }] } }],
  ]);
  const s = collectSamples(files, now);
  assert.deepEqual(s.map((x) => x.puuid), [puuid(1)]);
  assert.equal(missingSamples(s, []).length, 1);
  assert.equal(missingSamples(s, [{ puuid: puuid(1), last_seen: '2026-12-04T07:00:00Z' }]).length, 0);   // 6 Tage aelter: Funktion hebt erst nach 7
  assert.equal(missingSamples(s, [{ puuid: puuid(1), last_seen: '2026-12-02T07:00:00Z' }]).length, 1);   // 8 Tage aelter
});

// ---- Vertrag ---------------------------------------------------------------

const REGIONS = ['euw1', 'kr', 'na1', 'vn2'];
const NOW = Date.parse('2026-12-10T23:00:00Z');
const CURSOR = { day: '2026-12-09', startedAt: '2026-12-10T05:45:00Z', completed: [...REGIONS] };
const okFile = (over = {}) => ({ kind: 'ok', rec: { v: 1, at: '2026-12-10T08:00:00Z', seen: 100, written: 20, lossStreak: 0, error: null, aborted: false, ...over } });
const allOk = () => new Map(REGIONS.map((rg) => [rg, okFile()]));
const evalWith = (files, over = {}) => evaluateNamesStatus({ regions: REGIONS, files, cursor: CURSOR, now: NOW, ...over });

test('Vertrag: alle Regionen sauber = ok, Detail ohne puuid und Pfad', () => {
  const v = evalWith(allOk());
  assert.equal(v.status, 'ok');
  assert.match(v.detail, /^4 Regionen, 400 Namen gesehen, 80 geschrieben$/);
});

test('Vertrag: Region fertig, aber Datei fehlt oder ist aelter als der Lauf = rot mit Region', () => {
  const f = allOk();
  f.set('kr', { kind: 'missing' });
  f.set('vn2', okFile({ at: '2026-12-09T08:00:00Z' }));
  const v = evalWith(f);
  assert.equal(v.status, 'broken');
  assert.match(v.detail, /keine Namen geschrieben: kr, vn2/);
  assert.doesNotMatch(v.detail, /etc|names-writer|P0000/);
});

test('Vertrag: Region im Lauf noch nicht fertig und ohne Datei = kein Alarm (Crawl-Vertraege melden)', () => {
  const f = allOk();
  f.set('vn2', { kind: 'missing' });
  const v = evalWith(f, { cursor: { ...CURSOR, completed: ['euw1', 'kr', 'na1'] } });
  assert.equal(v.status, 'ok');
  assert.match(v.detail, /^3 Regionen/);
});

test('Vertrag: Datei aelter als 72 h = rot, auch ohne faelligen Lauf', () => {
  const f = allOk();
  f.set('na1', okFile({ at: '2026-12-07T20:00:00Z' }));
  const v = evalWith(f, { cursor: { ...CURSOR, completed: ['euw1', 'kr', 'vn2'] } });
  assert.equal(v.status, 'broken');
  assert.match(v.detail, /seit 72 h kein Namenslauf: na1/);
});

test('Vertrag: Verlust 1x gelb, 2x in Folge rot, Fehler no-key rot, kaputte Datei rot', () => {
  const f = allOk();
  f.set('kr', okFile({ lossStreak: 1, error: 'db-timeout' }));
  assert.equal(evalWith(f).status, 'warn');
  f.set('na1', okFile({ lossStreak: 2 }));
  let v = evalWith(f);
  assert.equal(v.status, 'broken');
  assert.match(v.detail, /2 Laeufen in Folge: na1/);
  const g = allOk();
  g.set('euw1', okFile({ error: 'no-key', lossStreak: 1 }));
  assert.match(evalWith(g).detail, /Schreiber-Fehler: euw1/);
  const h = allOk();
  h.set('vn2', { kind: 'bad' });
  v = evalWith(h);
  assert.equal(v.status, 'broken');
  assert.match(v.detail, /unlesbar: vn2/);
});

test('Vertrag: fehlende Stichprobe = rot, abgebrochener Lauf = ok mit Hinweis', () => {
  assert.equal(evalWith(allOk(), { missing: [{ puuid: 'x' }] }).status, 'broken');
  const f = allOk();
  f.set('kr', { kind: 'ok', rec: { v: 1, at: '2026-12-10T07:00:00Z', aborted: true, lossStreak: 0 } });
  const v = evalWith(f);
  assert.equal(v.status, 'ok');
  assert.match(v.detail, /abgebrochen \(ohne Schreiben\): kr/);
});

test('Vertrag: nichts zu pruefen ist nie gruen', () => {
  const none = new Map(REGIONS.map((rg) => [rg, { kind: 'missing' }]));
  assert.equal(evalWith(none, { cursor: { ...CURSOR, completed: [] } }).status, 'error');
  assert.equal(evalWith(none, { cursor: null }).status, 'error');
});

test('Vertrag: Stand nach Deploy vor dem ersten Lauf = rot fuer alle fertigen Regionen', () => {
  const none = new Map(REGIONS.map((rg) => [rg, { kind: 'missing' }]));
  const v = evalWith(none);
  assert.equal(v.status, 'broken');
  assert.match(v.detail, /euw1, kr, na1, vn2/);
});

test('Statusdatei-Format bleibt lesbar (Rundweg Datei → Vertrag)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'names-round-'));
  try {
    for (const rg of REGIONS) recordNamesRun({ dir, region: rg, day: '2026-12-09', at: '2026-12-10T08:00:00.000Z', result: res({ sample: [{ puuid: puuid(5), last_seen: '2026-12-10T07:00:00.000Z' }] }) });
    const files = new Map(REGIONS.map((rg) => [rg, readStatusFile(dir, rg)]));
    assert.equal(evalWith(files).status, 'ok');
    assert.equal(collectSamples(files, NOW).length, 4);
    assert.ok(readFileSync(join(dir, 'kr.json'), 'utf8').includes('"lossStreak":0'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
