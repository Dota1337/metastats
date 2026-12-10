// Gemeinsame Import-Suche fuer Waechter, die wissen muessen, welche Dateien ein
// Einstieg MIT WERT erreicht: deploy-filter.test.mjs (welche app/-Dateien die
// Box laedt) und check-box-imports.mjs (ob die Box sie auch laden KANN).
// Eine Suche statt einer je Waechter (architect 10.12.2026) — sonst zaehlt jeder
// Waechter etwas anderes als „erreicht".
//
// Bewusst ohne Parser: Zeilen, die mit // oder * beginnen, zaehlen nicht;
// `import type` / `export type` und `{ type X }` fallen beim Ausfuehren weg und
// zaehlen deshalb nicht als Wert-Import. Rein (nur fs), keine Seiteneffekte.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const IDENT = '[A-Za-z_$][\\w$]*';
// Klausel zwischen import/export und from: Bezeichner, {}, Komma, *, Leerraum —
// nie ein weiteres import/export (sonst liefe ein `export class A {}` bis zum
// naechsten from durch).
const CLAUSE = '((?:(?!\\b(?:import|export)\\b)[\\w$\\s{},*])*?)';
const RE_STATIC = new RegExp(
  `^[ \\t]*(import|export)\\s+(type\\s+)?${CLAUSE}\\s*from\\s*(['"])([^'"\\n]+)\\4([ \\t]*(?:with|assert)\\s*\\{[^}\\n]*\\})?`,
  'gm',
);
const RE_BARE = /^[ \t]*import\s*(['"])([^'"\n]+)\1/gm;
const RE_DYNAMIC = /\bimport\(\s*(['"])([^'"\n]+)\1\s*\)/g;

/** Kommentar-Zeilen leeren (Zeilenzahl bleibt), damit Beispiele in Kommentaren nicht zaehlen. */
function blankCommentLines(src) {
  return src.replace(/\r\n/g, '\n').split('\n')
    .map((l) => (/^\s*(\/\/|\*|\/\*)/.test(l) ? '' : l))
    .join('\n');
}

/** Namen, die eine Klausel aus dem Ziel holt: Quellnamen, 'default', '*'. Typ-Namen fallen weg. */
function namesOf(kind, clause) {
  const c = clause.trim();
  if (!c) return [];
  const names = [];
  const brace = c.match(/\{([\s\S]*)\}/);
  if (brace) {
    for (const part of brace[1].split(',')) {
      const p = part.trim();
      if (!p || /^type\s/.test(p)) continue;
      const m = p.match(new RegExp(`^(${IDENT})(?:\\s+as\\s+${IDENT})?$`));
      if (m) names.push(m[1]);
    }
  }
  const outside = c.replace(/\{[\s\S]*\}/, '').trim();
  if (/\*/.test(outside)) names.push('*');
  if (kind === 'import' && new RegExp(`^${IDENT}`).test(outside) && !/^\*/.test(outside)) names.push('default');
  return names;
}

/**
 * Importe einer Quelldatei.
 * @returns {{spec:string, typeOnly:boolean, names:string[]|null, dynamic:boolean, attrs:string|null, line:number}[]}
 *   names null = unbekannt (dynamisch, nackter Import); [] bei reinen Typ-Klauseln.
 */
export function parseImports(src) {
  const text = blankCommentLines(src);
  const lineAt = (i) => text.slice(0, i).split('\n').length;
  const out = [];
  for (const m of text.matchAll(RE_STATIC)) {
    const [, kind, typeKw, clause, , spec, attrs] = m;
    const names = namesOf(kind, clause);
    // `import { type A, type B } from` ist ebenfalls reiner Typ-Import.
    const allTypes = !typeKw && /^\s*\{[\s\S]*\}\s*$/.test(clause) && names.length === 0
      && /\btype\s/.test(clause);
    out.push({
      spec, typeOnly: Boolean(typeKw) || allTypes, names, dynamic: false,
      attrs: attrs ? attrs.trim() : null, line: lineAt(m.index),
    });
  }
  for (const m of text.matchAll(RE_BARE)) {
    out.push({ spec: m[2], typeOnly: false, names: null, dynamic: false, attrs: null, line: lineAt(m.index) });
  }
  for (const m of text.matchAll(RE_DYNAMIC)) {
    out.push({ spec: m[2], typeOnly: false, names: null, dynamic: true, attrs: null, line: lineAt(m.index) });
  }
  return out;
}

export const isRelative = (spec) => spec.startsWith('./') || spec.startsWith('../');

/**
 * Relativen Import zu einem Pfad aufloesen. Wie der Bundler: mit Endung wie
 * angegeben, ohne Endung .ts/.tsx/.mjs/.js nacheinander — damit die Suche auch
 * endungslosen Importen folgt (die Box kann sie nicht laden; das meldet
 * check-box-imports, nicht diese Suche). null = nicht relativ oder nicht da.
 */
export function resolveSpec(fromAbs, spec) {
  if (!isRelative(spec)) return null;
  const base = resolve(dirname(fromAbs), spec);
  const cands = /\.[cm]?[jt]sx?$|\.json$/i.test(spec) ? [base] : [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`];
  for (const c of cands) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

const FOLLOW_EXT = /\.(?:[cm]?js|tsx?)$/;

/**
 * Alle mit Wert erreichten Dateien ab den Einstiegen (Einstiege selbst nicht).
 * @param {string[]} entries absolute Pfade
 * @param {{ read?: (abs:string)=>string }} [opts]
 * @returns {Map<string, {by:string, spec:string}>} abs -> erster Importeur
 */
export function reach(entries, { read = (p) => readFileSync(p, 'utf8') } = {}) {
  const found = new Map();
  const queue = [...entries];
  const visited = new Set();
  while (queue.length) {
    const file = queue.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    if (!FOLLOW_EXT.test(file)) continue;
    let src;
    try { src = read(file); } catch { continue; }
    for (const imp of parseImports(src)) {
      if (imp.typeOnly) continue;
      const target = resolveSpec(file, imp.spec);
      if (!target) continue;
      if (!found.has(target)) found.set(target, { by: file, spec: imp.spec });
      queue.push(target);
    }
  }
  return found;
}

/**
 * Box-Einstiege: alle scripts/**\/*.mjs ohne Tests und ohne node_modules.
 * Bewusst weit (auch Werkzeuge, die nur lokal laufen): lieber ein Box-Deploy
 * zu viel als eine Box mit altem Code.
 */
export function scriptEntries(root) {
  const dir = join(root, 'scripts');
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      if (name === 'node_modules') continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.mjs') && !name.endsWith('.test.mjs')) out.push(p);
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

export const relPath = (root, abs) => relative(root, abs).split('\\').join('/');
