import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateBudget, lowerBudget, lintDirtyPaths } from './eslint-budget.mjs';

const RULES = { a: { cap: 5, note: 'x' }, b: { cap: 0 }, c: { cap: 2 } };

test('ueber dem Deckel, unbekannte Regel, senkbar', () => {
  const v = evaluateBudget({ a: 6, z: 1, c: 1 }, RULES);
  assert.deepEqual(v.over, [{ rule: 'a', n: 6, cap: 5 }]);
  assert.deepEqual(v.unknown, [{ rule: 'z', n: 1 }]);
  assert.deepEqual(v.lowered, [{ rule: 'c', cap: 2, n: 1 }]);
});

test('genau auf dem Deckel: weder rot noch senkbar; fehlende Regel zaehlt 0', () => {
  const v = evaluateBudget({ a: 5, c: 2 }, RULES);
  assert.deepEqual(v, { over: [], unknown: [], lowered: [] });
  assert.deepEqual(evaluateBudget({ a: 5 }, RULES).lowered, [{ rule: 'c', cap: 2, n: 0 }]);
});

test('senken: nur nach unten, Notizen bleiben, Datum nur bei Aenderung', () => {
  const b = { note: 'n', updated: '2026-10-24', rules: RULES };
  const out = lowerBudget(b, { a: 3, c: 2 }, '2026-12-10');
  assert.equal(out.updated, '2026-12-10');
  assert.deepEqual(out.rules.a, { cap: 3, note: 'x' });
  assert.equal(out.rules.c.cap, 2);
  assert.equal(out.note, 'n');
  // nie anheben
  assert.equal(lowerBudget(b, { a: 9 }, '2026-12-10').rules.a.cap, 5);
  // nichts zu senken: dieselbe Fassung
  assert.equal(lowerBudget(b, { a: 5, c: 2 }, '2026-12-10'), b);
});

test('ungesicherte Lint-Dateien aus git status --porcelain', () => {
  const s = [' M app/x.tsx', '?? scripts/neu.mjs', ' M infra/eslint-budget.json', 'R  a.ts -> b.ts', ' M README.md', ''].join('\n');
  assert.deepEqual(lintDirtyPaths(s), ['app/x.tsx', 'scripts/neu.mjs', 'b.ts']);
  assert.deepEqual(lintDirtyPaths(''), []);
});

test('Deckel-Datei: gueltig, jede Regel mit ganzzahligem Deckel >= 0', () => {
  const b = JSON.parse(readFileSync(new URL('../../infra/eslint-budget.json', import.meta.url), 'utf8'));
  assert.match(b.updated, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Object.keys(b.rules).length >= 5);
  for (const [rule, r] of Object.entries(b.rules)) assert.ok(Number.isInteger(r.cap) && r.cap >= 0, rule);
});
