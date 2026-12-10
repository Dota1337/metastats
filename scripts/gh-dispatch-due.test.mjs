import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cronsOf, cronMatches, dueSlot, DISPATCH, loadToken, readState, writeStateAtomic, nextFailing } from './gh-dispatch-due.mjs';
import { tmpdir } from 'node:os';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const at = (s) => new Date(s);

test('jede Workflow-Datei hat lesbare cron-Zeilen', () => {
  for (const [file, inputsByCron] of Object.entries(DISPATCH)) {
    const crons = cronsOf(readFileSync(join(ROOT, '.github', 'workflows', file), 'utf8'));
    assert.ok(crons.length > 0, `${file}: keine cron-Zeile`);
    for (const c of crons) cronMatches(c, at('2026-11-08T00:00:00Z'));   // wirft bei unbekannter Syntax
    for (const c of Object.keys(inputsByCron)) assert.ok(crons.includes(c), `${file}: inputs fuer ${c}, aber keine solche cron-Zeile`);
  }
});

test('jeder angestossene Workflow ueberspringt den Zeitplan-Nachzuegler (gate)', () => {
  for (const file of Object.keys(DISPATCH)) {
    const yml = readFileSync(join(ROOT, '.github', 'workflows', file), 'utf8');
    assert.match(yml, new RegExp(`--workflow ${file.replace('.', '\\.')} --event workflow_dispatch`), `${file}: gate fragt nicht nach eigenen Anstoessen`);
    assert.match(yml, /needs: gate/, `${file}: kein Job haengt am gate`);
    assert.match(yml, /^\s+actions: read\s*$/m, `${file}: gate ohne actions: read`);
  }
});

test('jede Eingabe eines Anstosses ist im Workflow erklaert', () => {
  for (const [file, inputsByCron] of Object.entries(DISPATCH)) {
    const yml = readFileSync(join(ROOT, '.github', 'workflows', file), 'utf8');
    for (const inputs of Object.values(inputsByCron)) {
      for (const k of Object.keys(inputs)) assert.match(yml, new RegExp(`^\\s+${k}:\\s*$`, 'm'), `${file}: Eingabe ${k} fehlt unter workflow_dispatch.inputs`);
    }
  }
  assert.deepEqual(DISPATCH['tft-bpatch-detect.yml']['17 4 * * *'], { set_start_due: true });
});

test('Listen, Stunden, Wochentag', () => {
  const e = '40 2,5,8,11,14,17,20,23 * * *';
  assert.equal(cronMatches(e, at('2026-11-08T05:40:00Z')), true);
  assert.equal(cronMatches(e, at('2026-11-08T06:40:00Z')), false);
  assert.equal(cronMatches('40 3 * * 4', at('2026-11-12T03:40:00Z')), true);    // Donnerstag
  assert.equal(cronMatches('40 3 * * 4', at('2026-11-11T03:40:00Z')), false);   // Mittwoch
  assert.equal(cronMatches('*/15 * * * *', at('2026-11-08T07:45:00Z')), true);
  assert.equal(cronMatches('*/15 * * * *', at('2026-11-08T07:44:00Z')), false);
});

test('Fenster: Termin bis 5 Minuten zurueck, nicht aelter, nicht in der Zukunft', () => {
  const e = '17 2 * * *';
  assert.equal(dueSlot(e, at('2026-11-08T02:17:00Z'))?.toISOString(), '2026-11-08T02:17:00.000Z');
  assert.equal(dueSlot(e, at('2026-11-08T02:22:59Z'))?.toISOString(), '2026-11-08T02:17:00.000Z');
  assert.equal(dueSlot(e, at('2026-11-08T02:23:00Z')), null);
  assert.equal(dueSlot(e, at('2026-11-08T02:16:59Z')), null);
});

test('5-Minuten-Takt verpasst keinen Termin der echten Zeitplaene', () => {
  const all = Object.keys(DISPATCH).flatMap((f) => cronsOf(readFileSync(join(ROOT, '.github', 'workflows', f), 'utf8')));
  const start = Date.parse('2026-11-09T00:00:00Z');   // Montag, eine Woche
  for (const e of all) {
    for (let m = 0; m < 7 * 1440; m++) {
      const d = new Date(start + m * 60_000);
      if (!cronMatches(e, d)) continue;
      const tick = new Date(Math.ceil(d.getTime() / 300_000) * 300_000);   // naechster 5-Minuten-Lauf
      assert.equal(dueSlot(e, tick)?.getTime(), d.getTime(), `${e} @ ${d.toISOString()}`);
    }
  }
});

test('unbekannte Syntax wirft statt still nichts zu tun', () => {
  assert.throws(() => cronMatches('0 3 * * MON', at('2026-11-09T03:00:00Z')));
  assert.throws(() => cronMatches('0 3 * *', at('2026-11-09T03:00:00Z')));
});

test('Schluessel: eigener vor allgemeinem, aus der Env-Datei, fehlende Datei = null', () => {
  const saved = { a: process.env.GH_DISPATCH_TOKEN, b: process.env.GH_TOKEN, f: process.env.GH_DISPATCH_ENV_FILE };
  delete process.env.GH_DISPATCH_TOKEN; delete process.env.GH_TOKEN;
  const dir = mkdtempSync(join(tmpdir(), 'ghd-'));
  try {
    const f = join(dir, 'env');
    process.env.GH_DISPATCH_ENV_FILE = f;
    assert.equal(loadToken(), null);
    writeFileSync(f, 'FOO=1\r\nexport GH_TOKEN="allgemein"\n# GH_DISPATCH_TOKEN=auskommentiert\n');
    assert.equal(loadToken(), 'allgemein');
    writeFileSync(f, "GH_TOKEN=allgemein\nGH_DISPATCH_TOKEN='eigen'\n");
    assert.equal(loadToken(), 'eigen');
    process.env.GH_TOKEN = 'umgebung';
    assert.equal(loadToken(), 'umgebung');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    for (const [k, v] of [['GH_DISPATCH_TOKEN', saved.a], ['GH_TOKEN', saved.b], ['GH_DISPATCH_ENV_FILE', saved.f]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test('Stand: fehlt = leer still, kaputt = leer mit Hinweis, atomar geschrieben', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ghd-'));
  try {
    const f = join(dir, 'sub', 'gh-dispatch.json');
    const logs = [];
    assert.deepEqual(readState(f, (m) => logs.push(m)), {});
    assert.equal(logs.length, 0);
    writeStateAtomic(f, { 'a.yml|0 * * * *': '2026-12-10T03:00:00.000Z' });
    assert.equal(readState(f)['a.yml|0 * * * *'], '2026-12-10T03:00:00.000Z');
    writeFileSync(f, '{"a.yml|0 * * * *": "2026-12');
    assert.deepEqual(readState(f, (m) => logs.push(m)), {});
    writeFileSync(f, '[1,2]');
    assert.deepEqual(readState(f, (m) => logs.push(m)), {});
    assert.equal(logs.length, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Fehler bleibt gemerkt bis ein spaeterer Termin klappt (Exit 1 auch in Laeufen ohne Termin)', () => {
  const t = (iso) => new Date(iso);
  let r = nextFailing({}, { failures: 1, ok: 0, now: t('2026-12-10T03:00:00Z') });
  assert.equal(r.failing, true);
  assert.equal(r.changed, true);
  // Lauf ohne faelligen Termin: bleibt rot, aendert nichts.
  r = nextFailing(r.state, { failures: 0, ok: 0, now: t('2026-12-10T03:05:00Z') });
  assert.equal(r.failing, true);
  assert.equal(r.changed, false);
  assert.equal(r.state._failingSince, '2026-12-10T03:00:00.000Z');
  // Weiterer Fehler: Beginn bleibt.
  r = nextFailing(r.state, { failures: 2, ok: 1, now: t('2026-12-10T03:15:00Z') });
  assert.equal(r.state._failingSince, '2026-12-10T03:00:00.000Z');
  // Ein Termin klappt ohne Fehler: geloescht.
  r = nextFailing(r.state, { failures: 0, ok: 1, now: t('2026-12-10T03:30:00Z') });
  assert.equal(r.failing, false);
  assert.equal(r.changed, true);
  assert.equal('_failingSince' in r.state, false);
  // Gesund und nichts zu tun: unveraendert.
  assert.equal(nextFailing({}, { failures: 0, ok: 0, now: t('2026-12-10T03:35:00Z') }).changed, false);
});
