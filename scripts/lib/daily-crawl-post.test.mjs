/**
 * Tests fuer die Nacharbeit des Tagestreibers (daily-crawl-post.mjs).
 *
 * Warum: Die Umbenennung der Patch-Namen haengt am Ende jedes Tageslaufs. Wird
 * sie zu oft, zu selten oder ohne Sperre gestartet, oder verpufft der Start des
 * Publishers, waehrend er noch laeuft, zeigen die TFT-Seiten still alte Namen
 * bzw. zu wenig Spiele. Und die
 * Tabellenliste fuer das Aufraeumen muss zum Writer passen — eine neue
 * Tagestabelle ohne VACUUM wird langsam, ohne dass es jemand merkt.
 *
 * Lauf: npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LOCK_OWNER_ENV, PUBLISHER_RERUN_MARKER, PUBLISHER_UNIT, RELABEL_SCRIPT, dailyCrawlLockPath, maintenanceTables,
  publisherRerunMarkerPath, readRelabelStatus, relabelChildArgs, rollupDays, shouldPostCrawl, shouldRunRelabel,
  triggerPublisherRun,
} from './daily-crawl-post.mjs';
import { STATUS_SCHEMA, parseArgs } from './tft-patch-relabel.mjs';
import { DAILY_TABLES } from './tft-supabase-writer.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

test('dailyCrawlLockPath: Umgebung vor /run/lock vor Arbeitsordner', () => {
  assert.equal(dailyCrawlLockPath({ DAILY_CRAWL_LOCK: '/x/l' }, () => true), '/x/l');
  assert.equal(dailyCrawlLockPath({}, (p) => p === '/run/lock'), '/run/lock/metastats-daily-crawl.lock');
  assert.equal(dailyCrawlLockPath({}, () => false), '.daily-crawl.lock');
});

test('relabelChildArgs: genau die Argumente, die das Werkzeug versteht', () => {
  const argv = relabelChildArgs({ runId: 'crawl-2026-10-04.1.2', day: '2026-10-04', patch: '18.3b' });
  assert.equal(argv[0], RELABEL_SCRIPT);
  const a = parseArgs(argv.slice(1));
  assert.equal(a.error, null);
  assert.equal(a.selection, 'auto');
  assert.equal(a.write, 'apply');
  assert.equal(a.runId, 'crawl-2026-10-04.1.2');
  assert.deepEqual(a.expect, { day: '2026-10-04', patch: '18.3b' });
  assert.equal(LOCK_OWNER_ENV, 'METASTATS_DAILY_CRAWL_LOCK_OWNER');
});

test('shouldRunRelabel: nie im rollenden Lauf, beim Nachholen nur nach echter Arbeit', () => {
  assert.equal(shouldRunRelabel({ mode: 'today', resumeGaps: false, done: 5 }), false);
  assert.equal(shouldRunRelabel({ mode: 'auto', resumeGaps: false, done: 0 }), true);
  assert.equal(shouldRunRelabel({ mode: 'auto', resumeGaps: false, done: 3 }), true);
  assert.equal(shouldRunRelabel({ mode: 'auto', resumeGaps: true, done: 0 }), false);
  assert.equal(shouldRunRelabel({ mode: 'auto', resumeGaps: true, done: 1 }), true);
});

test('readRelabelStatus: nur die eigene Kennung und Fassung zaehlt, auch abgebrochene Laeufe', () => {
  const s = (o) => JSON.stringify({ schema: STATUS_SCHEMA, runId: 'r1', state: 'done', changedDays: ['2026-09-24'], ...o });
  assert.deepEqual(readRelabelStatus(s({}), 'r1'), { ok: true, state: 'done', changedDays: ['2026-09-24'], reason: null });
  assert.deepEqual(readRelabelStatus(s({ state: 'running' }), 'r1').changedDays, ['2026-09-24']);
  assert.deepEqual(readRelabelStatus(s({ state: 'failed', changedDays: ['a', 1, null] }), 'r1').changedDays, ['a']);
  const other = readRelabelStatus(s({ runId: 'r0' }), 'r1');
  assert.equal(other.ok, false);
  assert.deepEqual(other.changedDays, []);
  assert.match(other.reason, /gehoert zu r0/);
  assert.match(readRelabelStatus(s({ schema: 99 }), 'r1').reason, /Fassung 99/);
  assert.match(readRelabelStatus('{kaputt', 'r1').reason, /unlesbar/);
  assert.deepEqual(readRelabelStatus(s({ changedDays: 'x' }), 'r1').changedDays, []);
});

test('shouldPostCrawl: gesammelt ODER umbenannt', () => {
  assert.equal(shouldPostCrawl({ done: 0, relabelChanged: 0 }), false);
  assert.equal(shouldPostCrawl({ done: 1, relabelChanged: 0 }), true);
  assert.equal(shouldPostCrawl({ done: 0, relabelChanged: 2 }), true);
});

test('Tabellenliste: passt genau zu den Schreibzielen des Writers', () => {
  const src = readFileSync(join(HERE, 'tft-supabase-writer.mjs'), 'utf8');
  const written = [...new Set([...src.matchAll(/upsertRows\(\s*'(tft_daily_\w+)'/g)].map((m) => m[1]))].sort();
  assert.ok(written.length >= 10, `nur ${written.length} Schreibziele gefunden — Muster passt nicht mehr`);
  assert.deepEqual([...DAILY_TABLES].sort(), written);
  assert.ok(DAILY_TABLES.includes('tft_daily_comp_outcome'));
  const m = maintenanceTables(DAILY_TABLES);
  assert.deepEqual(m.slice(0, DAILY_TABLES.length), DAILY_TABLES);
  assert.equal(m.at(-1), 'tft_player_marketvalue_snapshots', 'langsamste Tabelle zuletzt');
  assert.equal(new Set(m).size, m.length);
});

test('rollupDays: ganze Aufbewahrung, neuester Tag zuerst, ueber die Monatsgrenze', () => {
  assert.deepEqual(rollupDays('2026-10-11', '2026-10-04'),
    ['2026-10-11', '2026-10-10', '2026-10-09', '2026-10-08', '2026-10-07', '2026-10-06', '2026-10-05', '2026-10-04']);
  assert.deepEqual(rollupDays('2026-10-02', '2026-09-30'), ['2026-10-02', '2026-10-01', '2026-09-30']);
  assert.deepEqual(rollupDays('2026-10-02', '2026-10-02'), ['2026-10-02']);
  assert.deepEqual(rollupDays('2026-10-01', '2026-10-02'), []);
  assert.throws(() => rollupDays('kaputt', '2026-10-02'));
});

// Publisher-Nachlauf (06.12.2026). Vorfall 05.12.: der Publisher lief, als der
// Nachholdienst den EUW-Tag nachlud; der Treiber wartete 30 min und gab auf —
// Besucher sahen bis zum naechsten Tag 2–4 % zu wenig Spiele.
test('publisherRerunMarkerPath: nur auf der Box (mit /run/lock)', () => {
  assert.equal(PUBLISHER_RERUN_MARKER, '/run/lock/metastats-snapshot-publisher.rerun');
  assert.equal(publisherRerunMarkerPath((p) => p === '/run/lock'), PUBLISHER_RERUN_MARKER);
  assert.equal(publisherRerunMarkerPath(() => false), null);
});

function recorder({ failWrite = false } = {}) {
  const calls = [];
  return {
    calls,
    writeMarker: (p) => { calls.push(`mark ${p}`); if (failWrite) throw new Error('EROFS: read-only file system'); },
    start: () => { calls.push('start'); },
  };
}

test('triggerPublisherRun: Nachtlauf/Nachholen — erst Marker, dann immer Start, kein Warten', () => {
  const r = recorder();
  const out = triggerPublisherRun({ rerun: true, markerPath: PUBLISHER_RERUN_MARKER, ...r });
  assert.deepEqual(r.calls, [`mark ${PUBLISHER_RERUN_MARKER}`, 'start']);
  assert.deepEqual(out, { marked: true, markError: null });
});

test('triggerPublisherRun: 3-Stunden-Stueck startet nur, ohne Marker', () => {
  const r = recorder();
  assert.deepEqual(triggerPublisherRun({ rerun: false, markerPath: PUBLISHER_RERUN_MARKER, ...r }), { marked: false, markError: null });
  assert.deepEqual(r.calls, ['start']);
});

test('triggerPublisherRun: abseits der Box kein Marker, Start wie bisher best-effort', () => {
  const r = recorder();
  assert.deepEqual(triggerPublisherRun({ rerun: true, markerPath: null, ...r }), { marked: false, markError: null });
  assert.deepEqual(r.calls, ['start']);
});

test('triggerPublisherRun: Marker nicht schreibbar — Start trotzdem, Fehler gemeldet', () => {
  const r = recorder({ failWrite: true });
  const out = triggerPublisherRun({ rerun: true, markerPath: PUBLISHER_RERUN_MARKER, ...r });
  assert.deepEqual(r.calls, [`mark ${PUBLISHER_RERUN_MARKER}`, 'start']);
  assert.equal(out.marked, false);
  assert.match(out.markError, /EROFS/);
});

const unitFile = (name) => readFileSync(join(HERE, '..', '..', 'infra', 'hetzner', name), 'utf8');
const directives = (text, key) => [...text.matchAll(new RegExp(`^${key}=(.*)$`, 'gm'))].map((m) => m[1]);

test('Publisher-Unit: gleicher Marker, als erstes geloescht, Neustart nur nach echtem Ende', () => {
  const unit = unitFile(PUBLISHER_UNIT);
  const pre = directives(unit, 'ExecStartPre');
  assert.equal(pre[0], `-/bin/rm -f ${PUBLISHER_RERUN_MARKER}`, 'Marker-Loeschen muss das ERSTE ExecStartPre sein');
  const post = directives(unit, 'ExecStopPost');
  assert.equal(post.length, 1);
  const sh = post[0];
  assert.ok(sh.startsWith("-/bin/sh -c '"), 'Fehler im Nachlauf duerfen den Lauf nicht kippen');
  assert.ok(sh.includes(`f=${PUBLISHER_RERUN_MARKER};`));
  // restart, nicht start: im ExecStopPost laeuft der Start-Auftrag noch, ein start verschmoelze damit.
  assert.ok(sh.includes(`systemctl restart --no-block ${PUBLISHER_UNIT}`));
  assert.ok(!/systemctl\s+start\b/.test(sh));
  assert.ok(sh.includes('[ "$$EXIT_STATUS" != 143 ]'), 'kein Neustart nach Stopp von Hand (SIGTERM → 143)');
  assert.ok(sh.includes('[ "$$SERVICE_RESULT" != signal ]'));
  assert.ok(sh.includes('[ "$$EXIT_CODE" = exited ]'));
  // Marker vor dem Neustart weg: scheitert das Loeschen, kein Neustart (keine Schleife).
  assert.ok(sh.indexOf('rm -f "$$f" &&') >= 0 && sh.indexOf('rm -f "$$f" &&') < sh.indexOf('systemctl restart'));
  // systemd ersetzt einfache $ selbst — im Befehl nur $$.
  assert.ok(!sh.replace(/\$\$/g, '').includes('$'), 'einfaches $ im ExecStopPost');
});

test('Marker-Ordner fuer Treiber und Publisher beschreibbar (ReadWritePaths)', () => {
  for (const name of [PUBLISHER_UNIT, 'metastats-daily-crawl.service', 'metastats-daily-crawl-resume.service']) {
    const rw = directives(unitFile(name), 'ReadWritePaths').join(' ').split(/\s+/);
    assert.ok(rw.includes('/run/lock'), `${name} ohne /run/lock`);
  }
});

test('Treiber: Stueck ohne Nachlauf, Nachtlauf mit', () => {
  const src = readFileSync(join(HERE, '..', 'crawl-allranks-all-regions.mjs'), 'utf8');
  const calls = [...src.matchAll(/^\s*(?:await\s+)?triggerPublisher\((.*)\);$/gm)].map((m) => m[1]);
  assert.equal(calls.length, 2, `Aufrufe: ${calls.join(' | ')}`);
  assert.ok(calls.some((c) => c.startsWith('`slice ') && c.endsWith('{ rerun: false }')));
  assert.ok(calls.some((c) => !c.includes('rerun')));
  assert.ok(!/waitUntilIdle|still activating|start skipped/.test(src));
});
