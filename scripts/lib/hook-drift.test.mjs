import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hookDrift, isHookFile } from './hook-drift.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = (o) => new Map(Object.entries(o));

test('hookDrift: alles installiert und gleich → nichts zu tun', () => {
  const r = hookDrift(m({ 'pre-push': 'a', 'pre-commit': 'b' }), m({ 'pre-push': 'a', 'pre-commit': 'b', 'pre-push.sample': 'x' }));
  assert.deepEqual(r, { missing: [], differ: [], orphans: [] });
});

test('hookDrift: neuer Hook fehlt auf der Maschine → missing', () => {
  const r = hookDrift(m({ 'pre-push': 'a', 'pre-commit': 'b' }), m({ 'pre-push': 'a' }));
  assert.deepEqual(r.missing, ['pre-commit']);
  assert.deepEqual(r.differ, []);
});

test('hookDrift: alter Stand → differ, auch bei nur anderem Zeilenende', () => {
  const r = hookDrift(m({ 'pre-push': 'x\n' }), m({ 'pre-push': 'x\r\n' }));
  assert.deepEqual(r.differ, ['pre-push']);
});

test('hookDrift: fremder Hook ohne Quelle → nur Hinweis, Beispiel-Dateien zaehlen nicht', () => {
  const r = hookDrift(m({ 'pre-push': 'a' }), m({ 'pre-push': 'a', 'post-checkout': 'lfs', 'commit-msg.sample': 's', '.DS_Store': '' }));
  assert.deepEqual(r, { missing: [], differ: [], orphans: ['post-checkout'] });
});

test('isHookFile: Repo-Ordner enthaelt pre-push und pre-commit, keine Doku', () => {
  const hooks = readdirSync(join(ROOT, 'infra', 'git-hooks')).filter(isHookFile).sort();
  assert.deepEqual(hooks, ['pre-commit', 'pre-push']);
  assert.equal(isHookFile('README.md'), false);
  assert.equal(isHookFile('.gitkeep'), false);
});
