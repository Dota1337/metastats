// Feste Liste der Rechenplaetze gegen die Workflow-Dateien, dazu Absender der
// Bot-Commits und der Hauptschluessel der Box (nur in deploy-hetzner.yml).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchOpenJobs, LANES, RUNS_ON, stuckLanes } from './runner-lanes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WF = join(ROOT, '.github', 'workflows');
const read = (f) => readFileSync(join(WF, f), 'utf8').replace(/\r\n/g, '\n');
const files = readdirSync(WF).filter((f) => /\.ya?ml$/.test(f));
const code = (s) => s.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');

function jobsOf(src) {
  const out = {};
  let job = null;
  let inJobs = false;
  for (const l of src.split('\n')) {
    if (/^jobs:/.test(l)) { inJobs = true; continue; }
    if (!inJobs) continue;
    const m = /^ {2}([\w-]+):\s*$/.exec(l);
    if (m) { job = m[1]; out[job] = null; }
    const r = /^ {4}runs-on:\s*(.+?)\s*$/.exec(l);
    if (r) out[job] = r[1];
  }
  return out;
}

test('jeder Job steht mit seinem Platz in der Liste', () => {
  assert.deepEqual(Object.keys(LANES).sort(), [...files].sort());
  for (const f of files) {
    const want = Object.fromEntries(Object.entries(LANES[f]).map(([j, lane]) => [j, RUNS_ON[lane]]));
    assert.deepEqual(jobsOf(read(f)), want, f);
  }
});

test('Alarme, Tests, Geheimnis-Suche und Deploy bleiben bei GitHub', () => {
  for (const f of ['contracts-alert.yml', 'deploy-hetzner.yml', 'health-alert.yml', 'secret-scan.yml', 'tft-bpatch-detect.yml']) {
    assert.ok(Object.values(LANES[f]).every((l) => l === 'github'), f);
  }
  assert.equal(LANES['ci.yml'].verify, 'github');
});

test('der Hauptschluessel der Box steht nur im Server-Deploy', () => {
  assert.deepEqual(files.filter((f) => /HETZNER_SSH_KEY/.test(read(f))), ['deploy-hetzner.yml']);
});

test('npm-Zwischenspeicher von GitHub nur auf GitHub-Rechnern', () => {
  for (const f of files) {
    for (const m of code(read(f)).matchAll(/^\s+cache:\s*(.+?)\s*$/gm)) {
      const lane = Object.values(LANES[f]).at(-1);
      const want = lane === 'github' ? 'npm' : `\${{ vars.RUNNER_${lane.toUpperCase()} == '' && 'npm' || '' }}`;
      assert.equal(m[1], want, f);
    }
  }
});

const PUSH = join(ROOT, '.github', 'actions', 'push-generated', 'push.sh');
test('alle Bot-Commits tragen denselben Absender', () => {
  const sh = readFileSync(PUSH, 'utf8');
  const name = /^BOT_NAME="(.+)"/m.exec(sh)[1];
  const mail = /^BOT_EMAIL="(.+)"/m.exec(sh)[1];
  assert.match(mail, /^\d+\+Dota1337@users\.noreply\.github\.com$/);
  let n = 0;
  for (const f of files) {
    for (const [, key, value] of code(read(f)).matchAll(/git config user\.(name|email) "(.+?)"/g)) {
      assert.equal(value, key === 'name' ? name : mail, f);
      n++;
    }
  }
  assert.ok(n >= 14, `nur ${n} Absender-Zeilen gefunden`);
});

test('push.sh: Handarbeit mit derselben Adresse bleibt geschuetzt, Bot-Stand (alt und neu) nicht', { timeout: 120_000 }, (t) => {
  const mail = '270148990+Dota1337@users.noreply.github.com';
  const cases = [
    ['Inhaber', mail, 'hand'],
    ['metastats-bot', mail, 'lauf'],
    ['github-actions[bot]', 'github-actions[bot]@users.noreply.github.com', 'lauf'],
  ];
  const dir = mkdtempSync(join(tmpdir(), 'push-sh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const sh = join(dir, 'push.sh');
  writeFileSync(sh, readFileSync(PUSH, 'utf8').replace(/\r\n/g, '\n'));
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: 'pipe' });
  const as = (n, m) => ['-c', `user.name=${n}`, '-c', `user.email=${m}`];
  cases.forEach(([name, email, want], i) => {
    const d = join(dir, String(i));
    const [a, b] = [join(d, 'a'), join(d, 'b')];
    mkdirSync(d);
    git(d, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
    git(d, 'clone', '-q', 'origin.git', 'a');
    writeFileSync(join(a, 'x.json'), 'start');
    git(a, 'add', '.');
    git(a, ...as('x', 'x@example.org'), 'commit', '-qm', 'start');
    git(a, 'push', '-q', 'origin', 'HEAD:main');
    git(d, 'clone', '-q', 'origin.git', 'b');
    writeFileSync(join(a, 'x.json'), 'hand');
    git(a, ...as(name, email), 'commit', '-qam', 'zwischendurch');
    git(a, 'push', '-q', 'origin', 'HEAD:main');
    writeFileSync(join(b, 'x.json'), 'lauf');
    execFileSync('bash', [sh.replace(/\\/g, '/')], {
      cwd: b, encoding: 'utf8', stdio: 'pipe',
      env: { ...process.env, FILES: 'x.json', PROTECT: 'x.json', MESSAGE: 'daten', ATTEMPTS: '1' },
    });
    assert.equal(git(join(d, 'origin.git'), 'show', 'main:x.json'), want, name);
  });
});

const NOW = Date.parse('2026-12-22T12:00:00Z');
const job = (label, min, status = 'queued') => ({ status, labels: [label], created_at: new Date(NOW - min * 60_000).toISOString() });
test('stuckLanes: nur zu lange wartende Jobs auf eigenen Plaetzen', () => {
  assert.deepEqual(stuckLanes([job('ms-kurz', 74), job('ms-lang', 599), job('ubuntu-latest', 9999), job('ms-kurz', 999, 'in_progress')], NOW), []);
  assert.deepEqual(stuckLanes([job('ms-kurz', 76), job('ms-kurz', 90), job('ms-lang', 601)], NOW),
    [{ label: 'ms-kurz', minutes: 90 }, { label: 'ms-lang', minutes: 601 }]);
  assert.deepEqual(stuckLanes(undefined, NOW), []);
});

test('fetchOpenJobs: jeder Lauf einmal, Fehler werden geworfen', async () => {
  const calls = [];
  const fetchImpl = async (url, o) => {
    calls.push(url);
    assert.equal(o.headers.authorization, 'Bearer t');
    return { ok: true, json: async () => (url.includes('/jobs') ? { jobs: [{ id: url }] } : { workflow_runs: [{ id: 1 }] }) };
  };
  assert.equal((await fetchOpenJobs({ repo: 'a/b', token: 't', fetchImpl })).length, 1);
  assert.equal(calls.length, 3);
  await assert.rejects(fetchOpenJobs({ repo: 'a/b', token: 't', fetchImpl: async () => ({ ok: false, status: 401 }) }), /401/);
});
