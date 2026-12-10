// Waechter fuer das Woerterbuch der Website (app/lib/i18n-dict.ts, seit 10.12.2026).
//
// 1. Rein: das Woerterbuch und alles, was es mit Wert laedt, kommt ohne React,
//    Next, 'use client', node: und process.env aus. Nur so koennen Server,
//    Tests und Bau-Skripte es laden (Grundlage fuer „eine Sprache je Datei").
//    Geprueft ueber alle Umwege (jede relativ erreichte Datei), nicht nur die
//    erste Ebene.
// 2. Keine Texte der Overwolf-App (companion.*): die Website nutzt keinen davon.
//    Sie stehen nur in i18n-companion.ts, das die App direkt bundelt.
// 3. Jeder Eintrag traegt alle sechs Sprachen als Text.
// 4. Eine Sprache im Browser (seit 10.12.2026): layout.tsx gibt dictFor(lang)
//    an den Provider; dictFor muss Wert fuer Wert translate entsprechen. Mit
//    Wert laden duerfen das Woerterbuch nur layout.tsx (Server) und Tests,
//    per import() nur i18n.tsx (Wechsel ohne Neuladen). Jeder andere Import
//    zoege alle sechs Sprachen (151 KB br) wieder in jede Seite.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import { parseImports, isRelative, resolveSpec } from '../../scripts/lib/import-graph.mjs';
import { dictFor, translations, translate } from './i18n-dict.ts';

const DICT = fileURLToPath(new URL('./i18n-dict.ts', import.meta.url));
const LANGS = ['de', 'en', 'ko', 'zh', 'es', 'fr'];

/** Probleme einer Quelle: Direktive, verbotene Importe, process.env. */
export function purityProblems(name, src) {
  const out = [];
  if (/^\s*['"]use (client|server)['"]/m.test(src)) out.push(`${name}: 'use client/server'`);
  if (/\bprocess\.env\b/.test(src.replace(/^\s*(\/\/|\*).*$/gm, ''))) out.push(`${name}: process.env`);
  for (const imp of parseImports(src)) {
    if (imp.typeOnly) continue;
    if (!isRelative(imp.spec)) out.push(`${name}: importiert ${imp.spec}`);
  }
  return out;
}

/** Alle mit Wert erreichten Dateien ab dem Woerterbuch, mit ihren Problemen. */
function walk(entry, { read = (p) => readFileSync(p, 'utf8'), resolve = resolveSpec } = {}) {
  const seen = new Set();
  const problems = [];
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const src = read(file);
    problems.push(...purityProblems(file.split(/[\\/]/).slice(-2).join('/'), src));
    for (const imp of parseImports(src)) {
      if (imp.typeOnly || !isRelative(imp.spec)) continue;
      const target = resolve(file, imp.spec);
      if (!target) problems.push(`${file}: ${imp.spec} nicht aufloesbar`);
      else queue.push(target);
    }
  }
  return { files: [...seen], problems };
}

/** Schluessel der Overwolf-App im Woerterbuch. */
export const companionKeys = (dict) => Object.keys(dict).filter((k) => k.startsWith('companion.'));

/** Eintraege, denen eine Sprache fehlt oder die keinen Text tragen. */
export function shapeProblems(dict) {
  const out = [];
  for (const [k, v] of Object.entries(dict)) {
    for (const l of LANGS) if (typeof v?.[l] !== 'string') out.push(`${k}.${l}`);
    const extra = Object.keys(v || {}).filter((l) => !LANGS.includes(l));
    if (extra.length) out.push(`${k}: ${extra.join(',')}`);
  }
  return out;
}

test('Woerterbuch ist rein, ueber alle erreichten Dateien', () => {
  const { files, problems } = walk(DICT);
  assert.ok(files.length >= 4, files.join(', '));
  assert.deepEqual(problems, []);
});

test('Gegenprobe: React-Import, use client, process.env und Paket-Import fallen auf', () => {
  assert.equal(purityProblems('x', "import { useState } from 'react';\n").length, 1);
  assert.equal(purityProblems('x', "'use client';\nexport const a = 1;\n").length, 1);
  assert.equal(purityProblems('x', 'export const a = process.env.X;\n').length, 1);
  assert.equal(purityProblems('x', "import { readFileSync } from 'node:fs';\n").length, 1);
  assert.equal(purityProblems('x', "import type { T } from 'react';\nimport { b } from './b';\n").length, 0);
});

test('Gegenprobe: React ueber einen Umweg (zweite Ebene) faellt auf', () => {
  const fake = {
    'dict.ts': "import { X } from './x';\nexport const translations = { ...X };\n",
    'x.ts': "import { Y } from './y';\nexport const X = { ...Y };\n",
    'y.ts': "import { useState } from 'react';\nexport const Y = {};\n",
  };
  const { files, problems } = walk('dict.ts', { read: (p) => fake[p], resolve: (_from, spec) => spec.slice(2) + '.ts' });
  assert.deepEqual(files, ['dict.ts', 'x.ts', 'y.ts']);
  assert.ok(problems.some((p) => /y\.ts: importiert react/.test(p)), problems.join('\n'));
});

test('keine Texte der Overwolf-App im Woerterbuch der Website', () => {
  assert.deepEqual(companionKeys(translations), []);
  assert.deepEqual(companionKeys({ 'companion.tab.comps': {}, 'nav.search': {} }), ['companion.tab.comps']);
});

test('jeder Eintrag traegt sechs Sprachen als Text', () => {
  assert.ok(Object.keys(translations).length > 2000);
  assert.deepEqual(shapeProblems(translations), []);
  assert.deepEqual(shapeProblems({ a: { de: 'x', en: 'y', ko: 'z', zh: 'w', es: 'v' } }), ['a.fr']);
});

test('translate: Sprache, leeres Absicht-Feld bleibt leer, unbekannter Schluessel bleibt', () => {
  assert.equal(translate('champ.noDataFor', 'de'), translations['champ.noDataFor'].de);
  assert.equal(translate('champ.noDataFor', 'ko'), '');
  assert.equal(translate('champ.noDataFor', 'zh'), '');
  assert.equal(translate('nav.search', 'ko'), translations['nav.search'].ko);
  assert.equal(translate('gibt.es.nicht', 'ko'), 'gibt.es.nicht');
  assert.equal(translate('nav.search', 'xx'), translations['nav.search'].en);
  // jeder Schluessel, jede Sprache: genau der eingetragene Text
  for (const [k, v] of Object.entries(translations)) {
    for (const l of LANGS) assert.equal(translate(k, l), v[l], `${k}.${l}`);
  }
});

test('leere Felder nur ko/zh (Satzbau), Deutsch und Englisch nie leer', () => {
  const empty = [];
  for (const [k, v] of Object.entries(translations)) {
    for (const l of LANGS) if (v[l] === '') empty.push(`${k}.${l}`);
  }
  assert.deepEqual(empty.filter((e) => !/\.(ko|zh)$/.test(e)), []);
  assert.ok(empty.length <= 8, `leere Felder: ${empty.join(', ')}`);
});

// ---------- 4. Eine Sprache im Browser ----------

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const rel = (abs) => relative(ROOT, abs).split('\\').join('/');
const STATIC_OK = new Set(['app/layout.tsx']);
const DYNAMIC_OK = new Set(['app/lib/i18n.tsx']);

/** Wer laedt i18n-dict.ts mit Wert? files: [{ abs, src }]. Tests zaehlen nicht. */
export function dictImportProblems(files, { resolve = resolveSpec } = {}) {
  const out = [];
  for (const { abs, src } of files) {
    const name = rel(abs);
    if (/\.test\.m?[jt]sx?$/.test(name)) continue;
    for (const imp of parseImports(src)) {
      if (imp.typeOnly || !isRelative(imp.spec)) continue;
      if (resolve(abs, imp.spec) !== DICT) continue;
      if (imp.dynamic ? !DYNAMIC_OK.has(name) : !STATIC_OK.has(name)) {
        out.push(`${name}:${imp.line} laedt i18n-dict ${imp.dynamic ? 'per import()' : 'mit Wert'}`);
      }
    }
  }
  return out;
}

test('dictFor: jede Sprache, jeder Schluessel gleich translate; je Sprache einmal gebaut', () => {
  const keys = Object.keys(translations);
  for (const l of LANGS) {
    const d = dictFor(l);
    assert.equal(Object.keys(d).length, keys.length, l);
    const off = keys.filter((k) => d[k] !== translate(k, l));
    assert.deepEqual(off, [], l);
  }
  assert.equal(dictFor('de'), dictFor('de'));
  assert.equal(dictFor('ko')['champ.noDataFor'], translate('champ.noDataFor', 'ko'), 'leeres Absicht-Feld bleibt leer');
  assert.notEqual(dictFor('fr')['nav.search'], dictFor('de')['nav.search']);
});

test('Woerterbuch mit Wert nur aus layout.tsx, per import() nur aus i18n.tsx', () => {
  const listed = execFileSync('git', ['ls-files', '-z', '--', 'app', 'middleware.ts', 'lib', 'components'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter((f) => /\.(?:tsx?|mjs|js)$/.test(f));
  const files = listed.map((f) => ({ abs: join(ROOT, f), src: readFileSync(join(ROOT, f), 'utf8') }));
  assert.ok(files.length > 500, `nur ${files.length} Dateien gelesen`);
  assert.deepEqual(dictImportProblems(files), []);
});

test('Gegenprobe: Wert-Import aus einer Komponente und import() ausserhalb i18n.tsx fallen auf', () => {
  const at = (p) => join(ROOT, p);
  const files = [
    { abs: at('app/components/Foo.tsx'), src: "'use client';\nimport { translations } from '../lib/i18n-dict';\n" },
    { abs: at('app/lib/bar.ts'), src: "const m = await import('./i18n-dict');\n" },
    { abs: at('app/lib/i18n.tsx'), src: "import { translate } from './i18n-dict';\n" },
    { abs: at('app/lib/ok.ts'), src: "import type { TranslationKey } from './i18n-dict';\n" },
    { abs: at('app/lib/ok2.ts'), src: "import { type Dict, type TranslationKey } from './i18n-dict';\n" },
    { abs: at('app/layout.tsx'), src: "import { dictFor } from './lib/i18n-dict';\n" },
  ];
  const problems = dictImportProblems(files, { resolve: (from, spec) => (spec.endsWith('i18n-dict') ? DICT : null) });
  assert.deepEqual(problems, [
    'app/components/Foo.tsx:2 laedt i18n-dict mit Wert',
    'app/lib/bar.ts:1 laedt i18n-dict per import()',
    'app/lib/i18n.tsx:1 laedt i18n-dict mit Wert',
  ]);
});
