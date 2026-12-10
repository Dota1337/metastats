// Cursor je Crawl-Tag: Zurueckstell-Zaehler (catalogDeferral, 09.12.2026) und
// Aufraeumen der Katalog-Dateien. Eigener Ordner je Lauf ueber
// DAILY_CRAWL_CURSOR_DIR (wird beim Laden des Moduls gelesen).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const DIR = mkdtempSync(join(tmpdir(), 'cursor-test-'));
process.env.DAILY_CRAWL_CURSOR_DIR = DIR;
const m = await import('./daily-crawl-cursor.mjs');
test.after(() => rmSync(DIR, { recursive: true, force: true }));

test('writeCursor meldet Erfolg und speichert catalogDeferral, readCursor liest es', () => {
  const c = { day: '2026-12-08', completed: ['kr'], attempts: {}, startedAt: 'x',
    catalogDecision: { mode: 'catalog', catalogId: 71 }, catalogDeferral: { count: 2, lastAt: '2026-12-09T10:00:00.000Z', reason: 'db' } };
  assert.equal(m.writeCursor(c), true);
  const back = m.readCursor('2026-12-08');
  assert.deepEqual(back.catalogDeferral, c.catalogDeferral);
  assert.equal(back.catalogDecision.catalogId, 71);
  assert.equal(JSON.parse(readFileSync(m.cursorPath('2026-12-08'), 'utf8')).cursorVersion, m.CURSOR_VERSION);
  // ohne Feld: null, nicht undefined
  m.writeCursor({ day: '2026-12-07', completed: [], attempts: {} });
  assert.equal(m.readCursor('2026-12-07').catalogDeferral, null);
});

test('writeCursor ohne schreibbaren Ordner: false statt Wurf', { skip: process.platform === 'win32' && 'chmod wirkt auf Windows nicht' }, () => {
  chmodSync(DIR, 0o500);
  try {
    assert.equal(m.writeCursor({ day: '2026-12-01', completed: [], attempts: {} }), false);
  } finally {
    chmodSync(DIR, 0o700);
  }
});

test('writeCursor: Zwischendatei nicht schreibbar (Ordner im Weg) → false statt Wurf', () => {
  const day = '2026-11-30';
  const tmp = `${m.cursorPath(day)}.tmp`;
  mkdirSync(tmp, { recursive: true });
  try {
    assert.equal(m.writeCursor({ day, completed: [], attempts: {} }), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('pruneOldCursors raeumt alte Cursor UND alte Katalog-Dateien, laesst neue und den laufenden Tag', () => {
  const now = new Date('2026-12-10T06:00:00Z'); // K=7 → Grenze 2026-12-02
  const names = ['daily-crawl-cursor-2026-11-30.json', 'comp-catalog-2026-11-30.json', 'comp-catalog-2026-12-01.json',
    'comp-catalog-2026-12-02.json', 'comp-catalog-2026-12-08.json', 'comp-catalog-2026-12-08.json.tmp', 'anders.json'];
  for (const n of names) writeFileSync(join(DIR, n), '{}');
  m.pruneOldCursors(now, 7, '2026-12-01');
  const left = n => existsSync(join(DIR, n));
  assert.equal(left('daily-crawl-cursor-2026-11-30.json'), false);
  assert.equal(left('comp-catalog-2026-11-30.json'), false);
  assert.equal(left('comp-catalog-2026-12-01.json'), true, 'laufender Tag bleibt');
  assert.equal(left('comp-catalog-2026-12-02.json'), true, 'an der Grenze bleibt');
  assert.equal(left('comp-catalog-2026-12-08.json'), true);
  assert.equal(left('comp-catalog-2026-12-08.json.tmp'), true, 'fremde Muster bleiben');
  assert.equal(left('anders.json'), true);
});

test('proListDeferral (Pro-Liste, 10.12.2026) wird gespeichert und gelesen, fehlt → null', () => {
  const c = { day: '2026-12-10', completed: [], attempts: {}, startedAt: 'x',
    proListDeferral: { count: 1, lastAt: '2026-12-10T05:50:00.000Z', reason: 'pro-liste none' } };
  assert.equal(m.writeCursor(c), true);
  assert.deepEqual(m.readCursor('2026-12-10').proListDeferral, c.proListDeferral);
  m.writeCursor({ day: '2026-12-11', completed: [], attempts: {} });
  assert.equal(m.readCursor('2026-12-11').proListDeferral, null);
});
