#!/usr/bin/env node
// Lade-Waechter fuer die Box: kann ein reines Node (ohne Test-Hook) jede
// app/-Datei laden, die ein Box-Skript erreicht — und gibt es jeden Namen, den
// die Skripte daraus holen?
//
// Warum: npm test laedt TS ueber scripts/lib/ts-test-hook.mjs, der endungslose
// Importe und JSON ohne Attribut aufloest. Ein Fehler, der die Box beim Start
// jedes Skripts stoppt, bliebe dort gruen (Plan TS/MJS 10.12.2026). Seit die
// Box .ts direkt laedt (Weiterleitungen scripts/lib/x.mjs → app/lib/x.ts),
// prueft dieser Waechter das an zwei Stellen:
//   - npm test (pre-push + CI): statische Regeln + Ladeprobe + Namen.
//   - remote-deploy.sh nach dem Code-Sync (--runtime-only): scheitert die
//     Ladeprobe, geht die Box auf den vorigen Stand zurueck und der Deploy wird
//     rot, statt dass Dienste mit kaputtem Code neu starten.
//
// Statische Regeln fuer jede erreichte app/-.ts (Node entfernt nur Typen):
//   R0 Kopfvermerk „box-geladen" in den ersten 12 Zeilen — wer die Datei fuer
//      die Seite bearbeitet, sieht, dass die Box daran haengt
//   R1 relative Wert-Importe mit Endung (.ts/.mjs/.js/.json)
//   R2 kein @/-Alias
//   R3 JSON nur mit `with { type: 'json' }`
//   R5 kein enum, kein namespace, keine Parameter-Properties, kein .tsx
//   R6 kein next/react/server-only/client-only, kein 'use client'/'use server'
//   R7 kein process.env (NEXT_PUBLIC_* haette auf der Box still einen anderen Wert)
// R4 (Namen) prueft die Ladeprobe: jeder benannte Import aus einer geladenen
// Datei muss als Export existieren (Fall classifierBundleReady).
//
// Die Ladeprobe importiert NUR erreichte app/-Dateien und Weiterleitungen in
// scripts/lib (Dateien, die eine app/-.ts mit Wert importieren) — nie Treiber
// mit main(). Ein Kind-Prozess, process.execPath ohne execArgv, Umgebung ohne
// NODE_OPTIONS und NODE_TEST_CONTEXT.
//
// Aufruf:
//   node scripts/check-box-imports.mjs                 alles, Exit 1 bei Fehler
//   node scripts/check-box-imports.mjs --runtime-only  nur Ladeprobe + Namen (Box)
//   --root <dir>  anderes Wurzelverzeichnis (Tests)   --quiet  nur Fehler

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isRelative, parseImports, reach, relPath, resolveSpec, scriptEntries } from './lib/import-graph.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);

const FORBIDDEN_PKG = /^(?:next|react|react-dom|server-only|client-only)(?:\/|$)/;

function stripLineComments(src) {
  return src.replace(/\r\n/g, '\n').split('\n')
    .map((l) => (/^\s*(\/\/|\*|\/\*)/.test(l) ? '' : l.replace(/\s\/\/\s.*$/, '')))
    .join('\n');
}

/** Statische Regeln fuer eine box-geladene .ts/.tsx. Liefert Fehlertexte. */
export function staticProblems(rel, src) {
  const out = [];
  if (rel.endsWith('.tsx')) out.push(`${rel}: .tsx kann Node nicht laden (R5)`);
  if (!/box-geladen/.test(src.split(/\r?\n/).slice(0, 12).join('\n'))) {
    out.push(`${rel}: Kopfvermerk „box-geladen" fehlt (ersten 12 Zeilen) — die Box laedt diese Datei (R0)`);
  }
  const code = stripLineComments(src);
  for (const imp of parseImports(src)) {
    if (imp.typeOnly) continue;
    const at = `${rel}:${imp.line}`;
    if (imp.spec.startsWith('@/')) out.push(`${at}: Alias ${imp.spec} — Node kennt @/ nicht (R2)`);
    else if (isRelative(imp.spec) && !/\.(?:[cm]?js|ts|json)$/.test(imp.spec)) {
      out.push(`${at}: Import ${imp.spec} ohne Endung — auf der Box ERR_MODULE_NOT_FOUND (R1)`);
    }
    if (/\.json$/.test(imp.spec) && !imp.dynamic && !/type\s*:\s*['"]json['"]/.test(imp.attrs ?? '')) {
      out.push(`${at}: JSON ${imp.spec} ohne with { type: 'json' } (R3)`);
    }
    if (FORBIDDEN_PKG.test(imp.spec)) out.push(`${at}: importiert ${imp.spec} — nur fuer Next, nicht fuer die Box (R6)`);
  }
  if (/^\s*['"]use (?:client|server)['"]/m.test(code)) out.push(`${rel}: 'use client'/'use server' (R6)`);
  if (/^\s*(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+[A-Za-z_$]/m.test(code)) out.push(`${rel}: enum — Node entfernt nur Typen (R5)`);
  if (/^\s*(?:export\s+)?(?:declare\s+)?namespace\s+[A-Za-z_$]/m.test(code)) out.push(`${rel}: namespace (R5)`);
  if (/constructor\s*\([^)]*\b(?:public|private|protected|readonly)\s+[A-Za-z_$]/.test(code)) out.push(`${rel}: Parameter-Property (R5)`);
  if (/\bprocess\.env\b/.test(code)) out.push(`${rel}: process.env — auf der Box anderer Wert als im Next-Bau (R7)`);
  return out;
}

/** Was die Box laedt: erreichte app/-Dateien + Weiterleitungen in scripts/. */
export function boxGraph(root = ROOT) {
  const entries = scriptEntries(root).filter((p) => p !== SELF);
  const reached = reach(entries);
  const appFiles = [...reached.keys()].filter((p) => relPath(root, p).startsWith('app/'));
  const forwarders = [];
  for (const p of [...entries, ...reached.keys()]) {
    const rel = relPath(root, p);
    if (!rel.startsWith('scripts/') || !rel.endsWith('.mjs')) continue;
    let src;
    try { src = readFileSync(p, 'utf8'); } catch { continue; }
    const viaTs = parseImports(src).some((i) => !i.typeOnly && /\.ts$/.test(i.spec)
      && relPath(root, resolveSpec(p, i.spec) ?? '').startsWith('app/'));
    if (viaTs && !forwarders.includes(p)) forwarders.push(p);
  }
  return { entries, appFiles, forwarders };
}

/**
 * Ladeprobe in einem sauberen Kind-node. Liefert { exports: Map<abs, Set|null>, errors: [text] }.
 * exports null = Laden gescheitert.
 */
export function loadProbe(files, root = ROOT) {
  const exportsByFile = new Map();
  if (!files.length) return { exports: exportsByFile, errors: [] };
  const urls = files.map((f) => pathToFileURL(f).href);
  const code = `const urls = ${JSON.stringify(urls)};
const out = {};
for (const u of urls) {
  try { out[u] = { ok: Object.keys(await import(u)) }; }
  catch (e) { out[u] = { err: String(e && e.code || '') + ' ' + String(e && e.message || e).split('\\n')[0] }; }
}
process.stdout.write('@@BOX@@' + JSON.stringify(out));`;
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: root, env, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
  });
  const at = (r.stdout ?? '').lastIndexOf('@@BOX@@');
  if (at < 0) {
    return { exports: exportsByFile, errors: [`Ladeprobe lief nicht durch (Exit ${r.status}${r.error ? ', ' + r.error.message : ''}): ${(r.stderr ?? '').trim().split('\n').slice(-3).join(' | ')}`] };
  }
  const res = JSON.parse(r.stdout.slice(at + 7));
  const errors = [];
  files.forEach((f, i) => {
    const v = res[urls[i]];
    if (v?.ok) exportsByFile.set(f, new Set(v.ok));
    else { exportsByFile.set(f, null); errors.push(`${relPath(root, f)}: laedt nicht — ${v?.err?.trim() || 'unbekannt'}`); }
  });
  return { exports: exportsByFile, errors };
}

/** R4: jeder benannte Wert-Import aus einer geladenen Datei existiert dort. */
export function nameProblems(importers, exportsByFile, root = ROOT) {
  const out = [];
  for (const file of importers) {
    let src;
    try { src = readFileSync(file, 'utf8'); } catch { continue; }
    for (const imp of parseImports(src)) {
      if (imp.typeOnly || !imp.names?.length) continue;
      const target = resolveSpec(file, imp.spec);
      const ex = target ? exportsByFile.get(target) : undefined;
      if (!ex) continue; // nicht geladen oder Laden gescheitert (dann schon gemeldet)
      for (const n of imp.names) {
        if (n === '*') continue;
        if (!ex.has(n)) out.push(`${relPath(root, file)}:${imp.line}: importiert ${n} aus ${imp.spec}, dort nicht exportiert (R4)`);
      }
    }
  }
  return out;
}

export function checkBoxImports({ root = ROOT, runtimeOnly = false } = {}) {
  const { entries, appFiles, forwarders } = boxGraph(root);
  const errors = [];
  if (!runtimeOnly) {
    for (const f of appFiles) {
      if (!/\.tsx?$/.test(f)) continue;
      errors.push(...staticProblems(relPath(root, f), readFileSync(f, 'utf8')));
    }
  }
  const toLoad = [...new Set([...appFiles.filter((f) => /\.(?:[cm]?js|ts)$/.test(f)), ...forwarders])];
  const { exports: exportsByFile, errors: loadErrors } = loadProbe(toLoad, root);
  errors.push(...loadErrors);
  errors.push(...nameProblems([...new Set([...entries, ...toLoad])], exportsByFile, root));
  return { errors, counts: { app: appFiles.length, ts: appFiles.filter((f) => /\.tsx?$/.test(f)).length, forwarders: forwarders.length, loaded: toLoad.length } };
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  const args = process.argv.slice(2);
  const rootArg = args.indexOf('--root');
  const root = rootArg >= 0 ? resolve(args[rootArg + 1]) : ROOT;
  const { errors, counts } = checkBoxImports({ root, runtimeOnly: args.includes('--runtime-only') });
  for (const e of errors) console.error(`  ${e}`);
  if (!args.includes('--quiet') || errors.length) {
    console.log(`[box-imports] ${counts.loaded} Dateien geladen (${counts.app} app/, davon ${counts.ts} .ts; ${counts.forwarders} Weiterleitungen), ${errors.length} Fehler.`);
  }
  process.exit(errors.length ? 1 : 0);
}
