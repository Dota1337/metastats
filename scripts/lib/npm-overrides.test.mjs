import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { lowerBound, staleOverrides } from './npm-overrides.mjs';

const lockMit = (eltern, deps, key = `node_modules/${eltern}`) => ({ packages: { '': {}, [key]: { version: '1.0.0', dependencies: deps } } });

test('Untergrenze aus gaengigen Bereichen', () => {
  assert.deepEqual(lowerBound('^13.0.6'), [13, 0, 6]);
  assert.deepEqual(lowerBound('~1.2'), [1, 2, 0]);
  assert.deepEqual(lowerBound('>=2.0.0 <3'), [2, 0, 0]);
  assert.deepEqual(lowerBound('8.1.7'), [8, 1, 7]);
  assert.deepEqual(lowerBound('1.x || 2'), [1, 0, 0]);
  assert.equal(lowerBound('*'), null);
  assert.equal(lowerBound(undefined), null);
});

test('gebraucht, solange das Elternpaket weniger verlangt', () => {
  const pkg = { overrides: { '@sentry/bundler-plugins': { glob: '^14.0.6' } } };
  assert.deepEqual(staleOverrides(pkg, lockMit('@sentry/bundler-plugins', { glob: '^13.0.6' })), []);
});

test('ueberfluessig, sobald das Elternpaket selbst so viel oder mehr verlangt', () => {
  const pkg = { overrides: { '@sentry/bundler-plugins': { glob: '^14.0.6' } } };
  const gleich = staleOverrides(pkg, lockMit('@sentry/bundler-plugins', { glob: '^14.0.6' }));
  assert.equal(gleich.length, 1);
  assert.match(gleich[0].grund, /verlangt selbst \^14\.0\.6/);
  assert.equal(staleOverrides(pkg, lockMit('@sentry/bundler-plugins', { glob: '^15.0.0' })).length, 1);
});

test('ueberfluessig, wenn das Elternpaket fehlt oder nicht mehr am Paket haengt', () => {
  const pkg = { overrides: { 'onnxruntime-node': { tar: '^8.1.6' } } };
  assert.match(staleOverrides(pkg, { packages: { '': {} } })[0].grund, /nicht mehr im Lockfile/);
  assert.match(staleOverrides(pkg, lockMit('onnxruntime-node', { 'adm-zip': '^0.5.0' }))[0].grund, /haengt nicht mehr an tar/);
});

test('verschachtelte Kopie des Elternpakets zaehlt mit, eine alte Kopie haelt den Override', () => {
  const pkg = { overrides: { archiver: { 'readdir-glob': '^4.0.0' } } };
  const lock = { packages: {
    'node_modules/archiver': { dependencies: { 'readdir-glob': '^4.0.0' } },
    'node_modules/foo/node_modules/archiver': { dependencies: { 'readdir-glob': '^3.0.0' } },
  } };
  assert.deepEqual(staleOverrides(pkg, lock), []);
});

test('flacher Override und unlesbarer Bereich werden gemeldet, "." uebersprungen', () => {
  assert.match(staleOverrides({ overrides: { glob: '^14.0.6' } }, { packages: {} })[0].grund, /flacher Override/);
  assert.match(staleOverrides({ overrides: { a: { b: 'latest' } } }, lockMit('a', { b: '^1.0.0' }))[0].grund, /nicht lesbar/);
  assert.deepEqual(staleOverrides({ overrides: { a: { '.': '1.0.0' } } }, lockMit('a', {})), []);
  assert.deepEqual(staleOverrides({}, { packages: {} }), []);
});

test('die echten drei Projekte haben keinen ueberfluessigen Override', () => {
  for (const dir of ['.', 'scripts/agentdb', 'apps/overwolf-app']) {
    const base = new URL(`../../${dir}/`, import.meta.url);
    const pkg = JSON.parse(readFileSync(new URL('package.json', base), 'utf8'));
    const lock = JSON.parse(readFileSync(new URL('package-lock.json', base), 'utf8'));
    assert.deepEqual(staleOverrides(pkg, lock), [], dir);
  }
});
