/**
 * Waechter: Die Overwolf-App (apps/overwolf-app) bundelt Dateien aus app/lib
 * direkt. Jede Datei, die sie mit Wert erreicht (auch ueber Umwege), muss ohne
 * Server- und React-Teile auskommen — sonst bricht der App-Bau (tsc) oder das
 * Paket zieht Website-Code mit (Plan Phase 2, architect 05.12.2026:
 * process in lang-path/tft-cdragon/tft-trait-desc).
 *
 * `import type` / `export type` zaehlt nicht: das faellt beim Bauen weg.
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const APP_SRC = join(ROOT, 'apps/overwolf-app/src');
const LIB = join(ROOT, 'app/lib');

// Verbotene Ziele in erreichten Dateien (Wert-Importe).
const FORBIDDEN_SPEC = [
  /^react(\/|$)/, /^react-dom/, /^next(\/|$)/, /^node:/,
  /(^|\/)i18n$/, /(^|\/)i18n\.tsx$/, /(^|\/)tft-cdragon(\.ts)?$/, /(^|\/)lang-path(\.ts)?$/,
];

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.ts$/.test(name)) out.push(p);
  }
  return out;
}

// Wert-Importe einer Datei (ohne `import type` / `export type`).
function valueImports(src) {
  const specs = [];
  const re = /^\s*(import|export)\s+(type\s+)?([^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm;
  for (const m of src.matchAll(re)) {
    if (m[2]) continue;
    specs.push(m[4]);
  }
  return specs;
}

function resolveLocal(from, spec) {
  const base = resolve(dirname(from), spec);
  for (const c of [base, `${base}.ts`, `${base}.tsx`]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

function reachedLibFiles() {
  const seen = new Set();
  const queue = [];
  for (const f of walk(APP_SRC)) {
    if (f.endsWith('.test.ts')) continue;
    for (const spec of valueImports(readFileSync(f, 'utf8'))) {
      if (!spec.includes('app/lib/')) continue;
      const target = resolveLocal(f, spec);
      assert.ok(target, `${relative(ROOT, f)}: ${spec} nicht gefunden`);
      queue.push(target);
    }
  }
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    for (const spec of valueImports(readFileSync(f, 'utf8'))) {
      if (!spec.startsWith('.')) continue;
      const target = resolveLocal(f, spec);
      if (target) queue.push(target);
    }
  }
  return [...seen];
}

test('App-Importe aus app/lib: ohne process.env, React, Next, node:, i18n.tsx, tft-cdragon, lang-path', () => {
  const files = reachedLibFiles();
  assert.ok(files.length >= 3, `nur ${files.length} Dateien erreicht — Suche kaputt?`);
  const problems = [];
  for (const f of files) {
    const rel = relative(ROOT, f).replace(/\\/g, '/');
    if (!f.startsWith(LIB)) { problems.push(`${rel}: ausserhalb von app/lib`); continue; }
    if (f.endsWith('.tsx')) problems.push(`${rel}: .tsx`);
    const src = readFileSync(f, 'utf8');
    if (/^\s*['"]use client['"]/m.test(src)) problems.push(`${rel}: 'use client'`);
    if (/process\.env/.test(src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''))) problems.push(`${rel}: process.env`);
    for (const spec of valueImports(src)) {
      if (FORBIDDEN_SPEC.some(re => re.test(spec))) problems.push(`${rel}: importiert ${spec}`);
    }
  }
  assert.deepEqual(problems, []);
});

test('Waechter erkennt Verstoesse (Selbsttest)', () => {
  assert.deepEqual(valueImports("import type { A } from './tft-cdragon';\nexport type { B } from './lang-path';"), []);
  assert.deepEqual(valueImports("import { x } from './tft-cdragon';\nexport { y } from './lang-path';"), ['./tft-cdragon', './lang-path']);
  assert.ok(FORBIDDEN_SPEC.some(re => re.test('./tft-cdragon')));
  assert.ok(FORBIDDEN_SPEC.some(re => re.test('./i18n')));
  assert.ok(!FORBIDDEN_SPEC.some(re => re.test('./i18n-companion')));
  assert.ok(!FORBIDDEN_SPEC.some(re => re.test('./i18n-tables')));
});
