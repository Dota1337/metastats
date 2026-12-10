// Bot-Pushes (GITHUB_TOKEN) starten keinen push-Lauf der CI. ci.yml wird
// deshalb per workflow_run von jedem pushenden Workflow geweckt (seit
// 10.12.2026). Ein neuer pushender Workflow ohne Eintrag waere wieder
// ungeprueft — dieser Test haelt die Liste vollstaendig. Muster:
// failure-watch-drift.test.mjs (Regex statt YAML-Bibliothek).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WF_DIR = join(ROOT, '.github', 'workflows');
const unquote = (s) => s.trim().replace(/^(['"])(.*)\1$/, '$2');
const code = (src) => src.split(/\r?\n/).filter((l) => !l.trim().startsWith('#')).join('\n');

/** name: -> Datei fuer jeden Workflow, der nach main pusht (Kommentare zaehlen nicht). */
function pushers() {
  const out = new Map();
  for (const f of readdirSync(WF_DIR).filter((x) => /\.ya?ml$/.test(x) && x !== 'ci.yml')) {
    const src = readFileSync(join(WF_DIR, f), 'utf8');
    if (!/\bgit push\b|uses:\s*\.\/\.github\/actions\/push-generated/.test(code(src))) continue;
    out.set(unquote(/^name:\s*(.+?)\s*$/m.exec(src)[1]), f);
  }
  return out;
}

function ciList() {
  const lines = readFileSync(join(WF_DIR, 'ci.yml'), 'utf8').split(/\r?\n/);
  const at = lines.findIndex((l) => /^\s*workflows:\s*$/.test(l));
  assert.ok(at > 0, 'ci.yml: on.workflow_run.workflows fehlt');
  const out = [];
  for (const l of lines.slice(at + 1)) {
    if (!l.trim() || l.trim().startsWith('#')) continue;
    const m = /^\s*-\s*(.+?)\s*$/.exec(l);
    if (!m) break;
    out.push(unquote(m[1]));
  }
  return out;
}

test('jeder pushende Workflow weckt die CI', () => {
  const all = pushers();
  assert.ok(all.size >= 9, `nur ${all.size} pushende Workflows gefunden — Suche kaputt?`);
  const listed = new Set(ciList());
  assert.deepEqual([...all].filter(([n]) => !listed.has(n)).map(([n, f]) => `${n} (${f})`), [],
    'fehlen in ci.yml unter on.workflow_run.workflows');
});

test('die CI-Liste enthaelt nur pushende Workflows, keinen doppelt', () => {
  const all = pushers();
  const list = ciList();
  assert.deepEqual(list.filter((n) => !all.has(n)), [], 'Eintraege, die nicht (mehr) pushen');
  assert.equal(new Set(list).size, list.length, 'doppelte Eintraege');
});

test('Bot-Pruefung: eigene Gruppe, gate vor verify', () => {
  // core.autocrlf=true: nach einem Checkout steht die Datei mit \r\n auf der Platte.
  const src = readFileSync(join(WF_DIR, 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /group: ci-\$\{\{ github\.event_name == 'workflow_run' && 'bot' \|\| github\.ref \}\}/);
  assert.match(src, /--workflow ci\.yml --commit "\$GITHUB_SHA"/);
  assert.match(src, /verify:\n\s+needs: gate/);
});
