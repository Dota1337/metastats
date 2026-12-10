#!/usr/bin/env node
// Prueft infra/kill-switches.json gegen den Code (Regeln: scripts/lib/kill-switches.mjs).
//
//   node scripts/check-kill-switches.mjs            Fehler → Exit 1 (laeuft ueber den Test in npm test)
//   node scripts/check-kill-switches.mjs --remind   nur Hinweis auf faellige Schalter, immer Exit 0 (pre-push)
//   node scripts/check-kill-switches.mjs --list     alle Schalter mit Fundstellen und Faelligkeit
//   node scripts/check-kill-switches.mjs --init     Entwuerfe fuer fehlende Eintraege (Datum aus git log -S)
//
// Blockt (Fehler): Schalter gefunden, aber nicht eingetragen · Eintrag, dessen
// Name im Code nirgends mehr steht · Pflichtfeld fehlt. Nur Hinweis: Pruefdatum
// erreicht — ein verstrichenes Datum darf weder Push noch CI rot machen.
// Faellig heisst entscheiden: Schalter samt AUS-Weg entfernen, oder mit
// verlaengert_grund ein neues pruefen_ab setzen.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { addDays, checkRegistry, dueDate, scanFiles, wordSet } from './lib/kill-switches.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REGISTRY = 'infra/kill-switches.json';

const EXT = /\.(ts|tsx|mjs|js|cjs|sh|service|timer)$/;
const SELF = /^scripts\/(check-kill-switches|lib\/kill-switches)(\.test)?\.mjs$/;

/** Getrackte Dateien, die nach Schaltern durchsucht werden. */
export function scanList(root = ROOT) {
  const all = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64e6 })
    .split('\0').filter(Boolean);
  return all.filter((f) => (EXT.test(f) || f.startsWith('infra/git-hooks/'))
    && !f.startsWith('public/')
    && !f.startsWith('scripts/oneoff/')
    && !f.startsWith('.github/')
    && !/\.test\.(mjs|ts|tsx|js)$/.test(f)
    && !/(^|\/)node_modules\//.test(f)
    && !SELF.test(f));
}

export function readFiles(root = ROOT, list = scanList(root)) {
  const out = [];
  for (const file of list) {
    const p = join(root, file);
    if (!existsSync(p)) continue; // geloescht, aber noch im Index
    out.push({ file, text: readFileSync(p, 'utf8') });
  }
  return out;
}

function readJson(p, fallback) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return fallback; }
}

export function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

export function runCheck({ root = ROOT, today = todayUtc() } = {}) {
  const files = readFiles(root);
  const found = scanFiles(files);
  const words = wordSet(files);
  const registry = readJson(join(root, REGISTRY), null);
  const set = readJson(join(root, 'public/tft-set.json'), null);
  return { found, set, registry, ...checkRegistry({ registry, found, words, today, set }) };
}

function introduced(name, root) {
  try {
    const out = execFileSync('git', ['-C', root, 'log', '-S', name, '--format=%ad', '--date=short', '--reverse'],
      { encoding: 'utf8', maxBuffer: 16e6 });
    return out.split('\n').find(Boolean) ?? null;
  } catch { return null; }
}

function main(argv) {
  const mode = argv.find((a) => a.startsWith('--')) ?? '--check';
  const today = todayUtc();
  const r = runCheck({ today });
  if (mode === '--remind') {
    if (r.due.length) {
      console.log(`[pre-push] Hinweis: ${r.due.length} Notschalter zur Pruefung faellig (entfernen oder mit Grund verlaengern):`);
      console.log(`  ${r.due.map((d) => `${d.name} (seit ${d.faellig_seit})`).join(', ')}`);
      console.log('  Liste: node scripts/check-kill-switches.mjs --list');
    }
    return 0;
  }
  if (mode === '--list') {
    const byName = new Map((r.registry?.schalter ?? []).map((e) => [e.name, e]));
    const names = [...new Set([...byName.keys(), ...r.found.keys()])].sort();
    for (const n of names) {
      const e = byName.get(n);
      const f = r.found.get(n);
      const d = e ? dueDate(e.pruefen_ab, r.set) : null;
      const flag = d && today >= d ? ' FAELLIG' : '';
      console.log(`${n}  [${e?.art ?? 'NICHT EINGETRAGEN'}, ${e?.dauer ?? '-'}, pruefen_ab ${e?.pruefen_ab ?? '-'}${flag}]`);
      if (e?.zweck) console.log(`    ${e.zweck}`);
      if (f) console.log(`    ${[...f.rules].join('+')}: ${f.sites.join(', ')}`);
    }
    console.log(`\n${names.length} Schalter, ${r.errors.length} Fehler, ${r.due.length} faellig.`);
    return r.errors.length ? 1 : 0;
  }
  if (mode === '--init') {
    const known = new Set((r.registry?.schalter ?? []).map((e) => e.name));
    const drafts = [...r.found.keys()].filter((n) => !known.has(n)).sort().map((n) => {
      const info = r.found.get(n);
      const seit = introduced(n, ROOT) ?? today;
      const art = info.rules.has('off-file') ? 'datei' : info.rules.has('const') ? 'konstante' : 'notschalter';
      return { name: n, art, dauer: 'laeuft-ab', zweck: '', eingefuehrt: seit, pruefen_ab: addDays(seit, 60),
        _fundstellen: info.sites, _regeln: [...info.rules] };
    });
    console.log(JSON.stringify(drafts, null, 2));
    return 0;
  }
  for (const e of r.errors) console.error(`FEHLER ${e}`);
  for (const w of r.warnings) console.log(`Hinweis: ${w}`);
  console.log(`[kill-switches] ${r.found.size} Schalter im Code, ${r.registry?.schalter?.length ?? 0} eingetragen, ${r.errors.length} Fehler, ${r.due.length} faellig.`);
  return r.errors.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
