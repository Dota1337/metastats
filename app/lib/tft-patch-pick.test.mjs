import test from 'node:test';
import assert from 'node:assert/strict';
import { patchChoices, selectablePatch } from './tft-patch-pick.ts';
import { resolveMountFilters } from './tft-filters.ts';

const p = (patch, first_day, last_day, set_number = 19) => ({ patch, set_number, first_day, last_day, total_matches: 1 });
const LIST = [
  p('19.2b', '2026-12-18', '2026-12-20'), p('19.2', '2026-12-15', '2026-12-17'),
  p('19.1c', '2026-12-09', '2026-12-14'), p('19.1b', '2026-12-03', '2026-12-08'),
];
const pick = (list, ...names) => names.map((n) => selectablePatch(n, list));

test('waehlbare Patches bleiben, alte werden current', () => {
  assert.deepEqual(pick(LIST, 'current', '19.2b', 'previous', '19.2'), ['current', 'current', 'previous', 'previous']);
  assert.deepEqual(pick(LIST, '19.1c', '19.1b', '18.7', 'any', 'quatsch'), Array(5).fill('current'));
});

test('uebersprungener Kurz-Patch bleibt waehlbar', () => {
  const list = [p('18.3b', '2026-09-12', '2026-09-20', 18), p('18.3', '2026-09-11', '2026-09-11', 18), p('18.2b', '2026-09-01', '2026-09-10', 18)];
  assert.equal(patchChoices(list).previous.patch, '18.2b');
  assert.deepEqual(pick(list, '18.3', '18.2b', 'previous'), ['18.3', 'previous', 'previous']);
});

test('Set-Start ohne Vorpatch, leere Liste', () => {
  const start = [p('19.1', '2026-12-01', '2026-12-01')];
  assert.deepEqual(pick(start, 'previous', '19.1', '18.7'), ['current', 'current', 'current']);
  assert.deepEqual(pick([], '19.1c', 'previous'), ['19.1c', 'previous']);
});

test('Mount: alter Patch aus Adresse und Speicher wird current', () => {
  const BASE = { patch: 'current', bucket: 'all', days: 3, region: 'all', velocity: 0 };
  const fix = (x) => selectablePatch(x, LIST);
  const old = globalThis.window;
  try {
    globalThis.window = { localStorage: { getItem: () => JSON.stringify({ ...BASE, patch: '19.1c', region: 'kr' }) } };
    assert.deepEqual(resolveMountFilters(BASE, new URLSearchParams('patch=19.1c'), fix), { filters: BASE, change: null });
    const stored = resolveMountFilters(BASE, new URLSearchParams(''), fix);
    assert.equal(stored.filters.patch, 'current');
    assert.equal(stored.filters.region, 'kr');
    assert.equal(resolveMountFilters(BASE, new URLSearchParams('patch=19.1c')).filters.patch, '19.1c');
  } finally { globalThis.window = old; }
});
