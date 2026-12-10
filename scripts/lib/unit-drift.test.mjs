import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalize, effectiveLines, compareFile, driftKey, sysfilesFrom, evaluateFiles, evaluateState,
  parseShow, timersOff, HELPER_FILE, UNIT_FILE,
} from './unit-drift.mjs';
import { deployPathsFrom, inDeployPaths } from './contracts.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HZ = join(ROOT, 'infra', 'hetzner');
const file = (text) => ({ kind: 'file', text });

test('normalize: Windows-Zeilenenden und Leerzeilen am Ende zaehlen nicht (wie apply-units.sh)', () => {
  assert.equal(normalize('a\r\nb\r\n\r\n\n'), 'a\nb');
});

test('effectiveLines: Kommentare weg, # mitten in der Zeile bleibt, Reihenfolge bleibt', () => {
  const t = '# Kopf\n[Service]\n  ; alt\nExecStart=/bin/x --a #kein Kommentar\n\nEnvironment=A=1\n';
  assert.deepEqual(effectiveLines(t), ['[Service]', 'ExecStart=/bin/x --a #kein Kommentar', 'Environment=A=1']);
});

test('effectiveLines: Fortsetzungszeilen werden zusammengezogen, Kommentar darin uebersprungen', () => {
  const t = 'ExecStart=/bin/x \\\n  # mitten drin\n  --b\nUser=root';
  assert.deepEqual(effectiveLines(t), ['ExecStart=/bin/x --b', 'User=root']);
});

test('compareFile: gleich trotz CRLF und Leerzeile am Ende', () => {
  assert.equal(compareFile({ repoText: '[Unit]\nA=1\n', box: file('[Unit]\r\nA=1\r\n\r\n') }), 'same');
});

test('compareFile: nur Kommentare anders → comments', () => {
  assert.equal(compareFile({ repoText: '# neu\n[Unit]\nA=1\n', box: file('# alt\n[Unit]\nA=1\n') }), 'comments');
});

test('compareFile: Wert, Reihenfolge oder Beschreibung anders → differs', () => {
  assert.equal(compareFile({ repoText: '[Service]\nTimeoutStartSec=1200\n', box: file('[Service]\nTimeoutStartSec=600\n') }), 'differs');
  // In systemd gewinnt die letzte Zuweisung — die Reihenfolge ist Wirkung.
  assert.equal(compareFile({ repoText: 'A=1\nA=2\n', box: file('A=2\nA=1\n') }), 'differs');
  assert.equal(compareFile({ repoText: 'Description=neu\n', box: file('Description=alt\n') }), 'differs');
});

test('compareFile: fehlt, maskiert, fremder Verweis', () => {
  assert.equal(compareFile({ repoText: 'x', box: { kind: 'missing' } }), 'missing');
  assert.equal(compareFile({ repoText: 'x', box: { kind: 'masked' } }), 'masked');
  assert.equal(compareFile({ repoText: 'x', box: { kind: 'link', target: '/opt/x' } }), 'link');
});

test('driftKey: haengt am Inhalt beider Seiten, nicht an Zeilenenden', () => {
  const a = driftKey({ name: 'u.service', repoText: 'A=1\n', box: file('A=2\n') });
  assert.equal(a, driftKey({ name: 'u.service', repoText: 'A=1\r\n', box: file('A=2\r\n\n') }));
  assert.notEqual(a, driftKey({ name: 'u.service', repoText: 'A=1\n', box: file('A=3\n') }));
  assert.notEqual(a, driftKey({ name: 'u.service', repoText: 'A=9\n', box: file('A=2\n') }));
});

test('evaluateFiles: neue Abweichung ist gruen mit Hinweis, beim zweiten Mal rot', () => {
  const items = [
    { name: 'a.service', result: 'same', key: 'a' },
    { name: 'b.service', result: 'differs', key: 'b1' },
    { name: 'c.timer', result: 'masked', key: 'c' },
  ];
  const first = evaluateFiles(items, new Set());
  assert.equal(first.status, 'ok');
  assert.match(first.detail, /^2 von 3 Dateien gleich \(1 maskiert\) \(neu abweichend, rot ab dem naechsten Lauf: b\.service\)$/);
  assert.deepEqual(first.keys, ['b1']);
  const second = evaluateFiles(items, new Set(first.keys));
  assert.equal(second.status, 'broken');
  assert.match(second.detail, /^weicht ab: b\.service — apply-units\.sh$/);
});

test('evaluateFiles: geaenderte Abweichung bekommt wieder eine Nacht Karenz', () => {
  const r = evaluateFiles([{ name: 'b.service', result: 'differs', key: 'b2' }], new Set(['b1']));
  assert.equal(r.status, 'ok');
});

test('evaluateFiles: nur Kommentare bleibt gruen und wird nicht gemerkt', () => {
  const r = evaluateFiles([{ name: 'x.conf', result: 'comments', key: 'x' }], new Set(['x']));
  assert.equal(r.status, 'ok');
  assert.match(r.detail, /nur Kommentare anders: x\.conf/);
  assert.deepEqual(r.keys, []);
});

test('evaluateFiles: fehlende Datei und viele Namen (gekappt)', () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ name: `u${i}.service`, result: 'missing', key: `k${i}` }));
  const r = evaluateFiles(items, new Set(items.map((i) => i.key)));
  assert.equal(r.status, 'broken');
  assert.match(r.detail, /^fehlt: u0\.service, .*u7\.service … \+2 — apply-units\.sh$/);
});

test('evaluateState: alles sauber = ok, sonst Warnung mit Namen', () => {
  assert.equal(evaluateState({ boxOnly: [], timersOff: [], dropIns: [], needReload: [] }).status, 'ok');
  const r = evaluateState({ boxOnly: ['metastats-alt.service'], timersOff: ['metastats-neu.timer'], dropIns: [], needReload: ['metastats-x.service'] });
  assert.equal(r.status, 'warn');
  assert.equal(r.detail, 'nur auf der Box: metastats-alt.service; Timer nicht aktiv: metastats-neu.timer; ohne daemon-reload: metastats-x.service');
});

test('parseShow + timersOff: aus, maskiert, erlaubt, fehlt ganz', () => {
  const show = parseShow([
    'Id=a.timer', 'UnitFileState=enabled', 'LoadState=loaded', '',
    'Id=b.timer', 'UnitFileState=disabled', 'LoadState=loaded', '',
    'Id=c.timer', 'UnitFileState=masked', 'LoadState=masked', '',
    'Id=d.timer', 'UnitFileState=disabled', 'LoadState=loaded', '',
    'Id=e.timer', 'UnitFileState=', 'LoadState=not-found',
  ].join('\n'));
  assert.deepEqual(timersOff(show, ['a.timer', 'b.timer', 'c.timer', 'd.timer', 'e.timer'], ['d.timer']), ['b.timer']);
});

test('sysfilesFrom: liest genau die apply_sysfile-Aufrufe aus apply-units.sh', () => {
  const sys = sysfilesFrom(readFileSync(join(HZ, 'apply-units.sh'), 'utf8'));
  assert.deepEqual(sys.map((s) => s.repo).sort(), ['needrestart-metastats-no-pg.conf', 'needrestart-metastats-units.conf', 'sysusers-metastats.conf']);
  for (const s of sys) {
    assert.ok(existsSync(join(HZ, s.repo)), `${s.repo} fehlt im Repo`);
    assert.match(s.dst, /^\/etc\//);
  }
  assert.deepEqual(sysfilesFrom('apply_sysfile() {\n  local src=x\n}'), []);
});

test('Hilfsskript-Regel passt zu apply-units.sh (Exec-Muster) und deckt alle Skripte', () => {
  const au = readFileSync(join(HZ, 'apply-units.sh'), 'utf8');
  assert.ok(au.includes("'/usr/local/bin/metastats-[A-Za-z0-9._-]+\\.sh'"), 'Exec-Muster in apply-units.sh geaendert?');
  assert.equal(HELPER_FILE.source, '^metastats-[A-Za-z0-9._-]+\\.sh$');
  assert.ok(au.includes('for f in "$DIR"/metastats-*.sh; do'), '--all rollt nicht mehr alle Skripte aus');
});

const contracts = JSON.parse(readFileSync(join(ROOT, 'infra', 'contracts.json'), 'utf8')).contracts.filter((c) => c.type === 'unit-drift');

test('contracts.json: genau zwei Vertraege (dateien rot, zustand gelb), Besitzer existiert', () => {
  assert.deepEqual(contracts.map((c) => c.check).sort(), ['dateien', 'zustand']);
  for (const c of contracts) {
    assert.equal(c.backend, 'hetzner');
    assert.ok(existsSync(join(ROOT, c.owner)), `owner ${c.owner} fehlt`);
    assert.ok(c.note && c.note.length > 40);
  }
  const files = contracts.find((c) => c.check === 'dateien');
  assert.match(files.stateFile, /^\/var\/lib\/metastats\//, 'Merk-Datei muss im StateDirectory des Vertragsdienstes liegen');
});

test('Vollstaendigkeit: jede Datei in infra/hetzner ist abgedeckt oder bewusst ausgenommen', () => {
  const c = contracts.find((x) => x.check === 'dateien');
  const repoFiles = readdirSync(HZ, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
  const sys = new Set(sysfilesFrom(readFileSync(join(HZ, 'apply-units.sh'), 'utf8')).map((s) => s.repo));
  const extra = new Set((c.files || []).map((f) => f.repo));
  const skip = new Set(c.notChecked || []);
  const open = repoFiles.filter((f) => !UNIT_FILE.test(f) && !HELPER_FILE.test(f) && !sys.has(f) && !extra.has(f) && !skip.has(f));
  assert.deepEqual(open, [], 'neue Datei in infra/hetzner: Vertrag box/dienst-dateien (files oder notChecked) ergaenzen');
  for (const f of [...extra, ...skip]) assert.ok(repoFiles.includes(f), `${f} steht im Vertrag, fehlt aber im Repo`);
});

test('disabledOk nennt nur Timer, die es im Repo gibt', () => {
  const c = contracts.find((x) => x.check === 'zustand');
  for (const t of c.disabledOk) {
    assert.match(t, /\.timer$/);
    assert.ok(existsSync(join(HZ, t)), `${t} fehlt im Repo`);
  }
});

test('Deploy zieht infra/hetzner mit (sonst vergleicht der Vertrag gegen einen alten Box-Checkout)', () => {
  const paths = deployPathsFrom(readFileSync(join(ROOT, '.github', 'workflows', 'deploy-hetzner.yml'), 'utf8'));
  for (const f of ['infra/hetzner/metastats-health.service', 'infra/hetzner/metastats-pg-backup.sh', 'infra/hetzner/sshd-keys-only.conf']) {
    assert.ok(inDeployPaths(f, paths), `${f} loest keinen Deploy aus`);
  }
});
