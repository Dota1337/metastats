// Tests der Plan-Archiv-Bibliothek (Runde 12, 10.12.2026). Die Hook-Ablaeufe
// (welcher Prompt archiviert, Compact-Auszug) stehen in state.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  POINTER_PREFIX, isPointerOnly, pointerTarget, shortTitle, stamp,
  archivePlan, restorePlan, currentPart, excerpt,
} from './plan-archive.mjs';
import { planQuality } from './gate-policy.mjs';

function setup(plan) {
  const dir = mkdtempSync(join(tmpdir(), 'metastats-planarchiv-'));
  mkdirSync(join(dir, '.claude'), { recursive: true });
  const file = join(dir, '.claude', 'plan-current.md');
  if (plan !== undefined) writeFileSync(file, plan);
  return { dir, file, archiv: join(dir, '.claude', 'plan-archive') };
}

const FEST = new Date(2026, 11, 10, 5, 7, 9);

test('Zeigerzeile: erkannt trotz BOM, CRLF und Leerraum; mit Folgetext nicht mehr', () => {
  const z = `${POINTER_PREFIX} .claude/plan-archive/2026-12-10-0507-x.md (Test, 2026-12-10T04:07:09.000Z). Fortsetzung desselben Themas: node scripts/hooks/plan-archive.mjs --restore -->`;
  assert.equal(isPointerOnly(''), true);
  assert.equal(isPointerOnly('  \r\n'), true);
  assert.equal(isPointerOnly(`﻿${z}\r\n`), true);
  assert.equal(isPointerOnly(`${z}\n# Neuer Plan`), false);
  assert.equal(isPointerOnly('# Plan'), false);
  assert.equal(pointerTarget(`﻿${z}\r\n`), '2026-12-10-0507-x.md');
  assert.equal(pointerTarget('# Plan'), null);
});

test('die Zeigerzeile besteht die Plan-Pruefung nie', () => {
  const { file, dir } = setup('# Plan\n## Verdicts\n- metastats-architect: PASS\n1. a\n2. b\n3. c\n');
  assert.equal(planQuality(file).ok, true, 'Ausgangsplan muss bestehen, sonst prueft der Test nichts');
  archivePlan(file, { reason: 'Test -- mit Doppelstrich', now: FEST });
  assert.equal(planQuality(file).ok, false);
  const z = readFileSync(file, 'utf8').trimEnd();
  assert.equal(z.indexOf('-->'), z.length - 3, 'Kommentar darf nur ganz am Ende enden');
  assert.match(z, /\(Test - mit Doppelstrich, /);
  rmSync(dir, { recursive: true, force: true });
});

test('Kurztitel und Zeitstempel', () => {
  assert.equal(shortTitle('# Plan: Grösse prüfen (10.12.2026, Welle 2)\ntext'), 'groesse-pruefen');
  assert.equal(shortTitle('kein Titel'), 'plan');
  assert.equal(shortTitle('# !!!'), 'plan');
  assert.ok(shortTitle(`# ${'sehr lang '.repeat(20)}`).length <= 48);
  assert.doesNotMatch(shortTitle(`# ${'sehr lang '.repeat(20)}`), /-$/);
  assert.equal(stamp(FEST), '2026-12-10-0507');
});

test('Namenskollision in derselben Minute ergibt -2, nichts wird ueberschrieben', () => {
  const { file, dir, archiv } = setup('# Plan: Eins\nerster\n');
  assert.equal(archivePlan(file, { now: FEST }).archived, true);
  writeFileSync(file, '# Plan: Eins\nzweiter\n');
  const r = archivePlan(file, { now: FEST });
  assert.equal(r.archived, true);
  assert.equal(r.file, '.claude/plan-archive/2026-12-10-0507-eins-2.md');
  assert.deepEqual(readdirSync(archiv).sort(), ['2026-12-10-0507-eins-2.md', '2026-12-10-0507-eins.md']);
  assert.equal(readFileSync(join(archiv, '2026-12-10-0507-eins.md'), 'utf8'), '# Plan: Eins\nerster\n');
  rmSync(dir, { recursive: true, force: true });
});

test('kein Doppel-Archiv, wenn der Plan dem neuesten Archiv gleicht', () => {
  const { file, dir, archiv } = setup('# Plan: Gleich\nInhalt\n');
  archivePlan(file, { now: FEST });
  writeFileSync(file, '# Plan: Gleich\nInhalt\n');
  const r = archivePlan(file, { now: new Date(2026, 11, 10, 6, 0) });
  assert.equal(r.archived, true);
  assert.equal(r.file, '.claude/plan-archive/2026-12-10-0507-gleich.md');
  assert.equal(readdirSync(archiv).length, 1);
  assert.equal(isPointerOnly(readFileSync(file, 'utf8')), true);
  rmSync(dir, { recursive: true, force: true });
});

test('Plan aendert sich vor dem Ersetzen: Plan bleibt mit Zusatz stehen, Kopie liegt im Archiv', () => {
  const { file, dir, archiv } = setup('# Plan: Rennen\nalt\n');
  const r = archivePlan(file, { now: FEST, beforeReplace: () => appendFileSync(file, 'neu angehaengt\n') });
  assert.equal(r.archived, false);
  assert.match(r.error, /waehrend des Archivierens geaendert/);
  assert.equal(readFileSync(file, 'utf8'), '# Plan: Rennen\nalt\nneu angehaengt\n');
  assert.equal(readFileSync(join(archiv, readdirSync(archiv)[0]), 'utf8'), '# Plan: Rennen\nalt\n');
  rmSync(dir, { recursive: true, force: true });
});

test('nichts zu tun: kein Plan, leerer Plan, nur Zeigerzeile', () => {
  const ohne = setup();
  assert.equal(archivePlan(ohne.file).skipped, 'kein Plan');
  const leer = setup('\r\n');
  assert.equal(archivePlan(leer.file).skipped, 'Plan leer');
  const zeiger = setup('# x\n');
  archivePlan(zeiger.file, { now: FEST });
  assert.equal(archivePlan(zeiger.file, { now: FEST }).skipped, 'Plan leer');
  assert.equal(readdirSync(zeiger.archiv).length, 1);
  for (const s of [ohne, leer, zeiger]) rmSync(s.dir, { recursive: true, force: true });
});

test('Archiv-Ordner ist eine Datei: Fehler im Ergebnis, Plan unveraendert, kein Wurf', () => {
  const { file, dir, archiv } = setup('# Plan\nbleibt\n');
  writeFileSync(archiv, 'kein Ordner');
  const r = archivePlan(file, { now: FEST });
  assert.equal(r.archived, false);
  assert.match(r.error, /Archiv nicht schreibbar/);
  assert.equal(readFileSync(file, 'utf8'), '# Plan\nbleibt\n');
  rmSync(dir, { recursive: true, force: true });
});

test('Zurueckholen: aus der Zeigerzeile, byte-gleich, nie ueber einen laufenden Plan', () => {
  const inhalt = Buffer.from('# Plan: Zurueck\r\nä ö ü „x"\r\n', 'utf8');
  const { file, dir } = setup(inhalt);
  archivePlan(file, { now: FEST });
  writeFileSync(file, '# Plan: Anderes\nx\n');
  archivePlan(file, { now: new Date(2026, 11, 10, 6, 0) });
  // Zeigerzeile zeigt aufs zweite Archiv; mit Namen das erste.
  const r = restorePlan(file, { name: '2026-12-10-0507-zurueck.md' });
  assert.equal(r.restored, true);
  assert.ok(readFileSync(file).equals(inhalt));
  const nochmal = restorePlan(file);
  assert.equal(nochmal.restored, false);
  assert.ok(readFileSync(file).equals(inhalt));
  rmSync(dir, { recursive: true, force: true });
});

test('aktueller Plan-Teil: Themen-Text, sonst hinter der Zeigerzeile, sonst letzter Abschnitt ausserhalb von Code', () => {
  assert.equal(currentPart('# A\nx\n# B\ny', '\n# Thema\nz\n'), '# Thema\nz');
  assert.equal(currentPart(`${POINTER_PREFIX} a -->\r\n# Neu\r\nn`), '# Neu\r\nn');
  assert.equal(currentPart('# A\nx\n# B\ny\n```\n# kein Kopf\n```\nz'), '# B\ny\n```\n# kein Kopf\n```\nz');
  assert.equal(currentPart('ohne Kopf\nzeile'), 'ohne Kopf\nzeile');
  assert.equal(currentPart(''), '');
});

test('Auszug: an Zeilengrenze, in Bytes gedeckelt, leer wenn nichts passt', () => {
  const teil = Array.from({ length: 200 }, (_, i) => `Zeile ${i} äöü`).join('\n');
  const a = excerpt(teil, 500);
  assert.ok(Buffer.byteLength(a) <= 500, `${Buffer.byteLength(a)}`);
  assert.match(a, /^Zeile 0 äöü\n/);
  assert.match(a, /Zeile \d+ äöü\n\[… gekuerzt — Volltext/);
  assert.equal(excerpt('kurz', 500), 'kurz');
  assert.equal(excerpt(teil, 20), '');
  assert.equal(excerpt('x'.repeat(1000), 200), '', 'eine Zeile, die nicht passt, wird nicht mitten durchgeschnitten');
});
