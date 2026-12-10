#!/usr/bin/env node
// Ratsche auf die ESLint-Fehler. Laeuft in der CI (.github/workflows/ci.yml)
// UND seit 28.09.2026 im pre-push (Gate 14). Vorher nur in der CI, weil ein
// voller Lauf 43,7 s kostete — mit ESLint-Zwischenspeicher (--cache, nach
// Dateiinhalt) gemessen 15,9 s beim ersten und 1,8 s ab dem zweiten Lauf.
// Anlass: zwei Wochen rote CI-Mails, weil neue Fehler erst nach dem Push auffielen.
//
// Warum ueberhaupt: ESLint lief bis 02.09.2026 an KEINER Stelle. Nicht in der
// CI, nicht im Hook, und Next 16 lintet beim Build nicht mehr. Die 748 Fehler
// haben also nichts geblockt und niemand hat gemerkt, wenn welche dazukamen.
//
// Warum ein Deckel je Regel statt „0 Fehler": der Bestand sind 645x
// no-explicit-any plus 103 Fehler in 8 weiteren Regeln. Ein hartes Null waere
// ein Refactor von 103 Stellen, darunter 33x react-hooks/set-state-in-effect —
// das aendert Effekt-Verhalten und gehoert nicht in einen Waechter-Commit.
// Der Deckel friert den Bestand ein: kein neuer Fehler kommt durch, jede
// unbekannte Regel ist sofort rot, und wenn eine Zahl faellt, sagt der Check
// selbst, auf welchen Wert der Deckel zu senken ist.
//
// Warum ESLint selbst zaehlt und kein eigener Regex: eine zweite Messquelle
// driftet. Probe 02.09.2026 — Regex ueber `git ls-files '*.ts' '*.tsx'` fand
// 628 `any` in 111 Dateien, ESLint 645 in 110. Zwei Waechter, die sich
// widersprechen, sind schlimmer als einer.
//
// Aufruf: node scripts/check-eslint-budget.mjs           (CI: nur pruefen)
//         node scripts/check-eslint-budget.mjs --lower   (pre-push: Deckel selbst senken)
//
// Deckel stehen seit 10.12.2026 in infra/eslint-budget.json (vorher hier im
// Code; unter scripts/ loeste jede Senkung einen Box-Deploy aus). Mit --lower
// senkt das Skript jeden Deckel, ueber dem der Ist-Wert liegt, schreibt die
// Datei und endet mit Exit 3 — der pre-push bricht dann ab, damit die Senkung
// mitcommittet wird. Nicht gesenkt wird, solange Lint-Dateien ungesichert sind:
// ESLint zaehlt das Arbeitsverzeichnis, nicht den Commit.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateBudget, lowerBudget, lintDirtyPaths } from './lib/eslint-budget.mjs';

// Nicht ueber `npx`: Node startet auf Windows seit der .cmd-Haertung keine
// Batch-Datei mehr ohne Shell (gemessen: `spawnSync npx.cmd EINVAL`). Wir
// starten stattdessen die ESLint-Datei direkt mit demselben Node — das
// funktioniert auf der CI (Linux) und lokal (Windows) gleich.
const require_ = createRequire(import.meta.url);
const ESLINT_BIN = join(dirname(require_.resolve('eslint/package.json')), 'bin', 'eslint.js');

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUDGET_FILE = join(ROOT, 'infra', 'eslint-budget.json');
const LOWER = process.argv.includes('--lower');
const budget = JSON.parse(readFileSync(BUDGET_FILE, 'utf8'));

// ESLint beendet sich mit Code 1, SOBALD ein einziger Fehler existiert — und
// das ist hier der Normalfall. Der Exit-Code taugt also nicht als Signal, wir
// muessen die JSON-Ausgabe lesen. Genau deshalb ist der naechste Absatz
// wichtig: kaputte oder leere Ausgabe MUSS hart scheitern, sonst waere
// „ESLint abgestuerzt" nicht von „alles sauber" zu unterscheiden.
let raw;
try {
  raw = execFileSync(
    process.execPath,
    // Zwischenspeicher nach Dateiinhalt: unveraenderte Dateien werden nicht neu
    // gelintet. Die CI hat kein Cache-Verzeichnis und lintet deshalb alles.
    [ESLINT_BIN, '.', '--format', 'json', '--cache', '--cache-strategy', 'content',
      '--cache-location', 'node_modules/.cache/eslint-budget'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] },
  );
} catch (e) {
  // Exit 1 = Lint-Fehler gefunden, stdout ist trotzdem gueltiges JSON.
  // Exit 2 = ESLint selbst kaputt (Config, Parser) — dann ist stdout leer.
  raw = e.stdout ? String(e.stdout) : '';
  if (!raw.trim()) {
    console.error(`ESLint lieferte keine Ausgabe (Exit ${e.status}). Das ist ein Werkzeug-Fehler, kein sauberer Lauf.`);
    process.exit(1);
  }
}

let report;
try {
  report = JSON.parse(raw);
} catch {
  console.error('ESLint-Ausgabe ist kein gueltiges JSON. Abbruch statt gruen.');
  process.exit(1);
}

if (!Array.isArray(report) || report.length === 0) {
  console.error('ESLint hat 0 Dateien geprueft. Das ist ein Konfigurations-Fehler, kein sauberes Ergebnis.');
  process.exit(1);
}

const counts = {};
const samples = {};
for (const file of report) {
  for (const m of file.messages || []) {
    if (m.severity !== 2) continue;
    const rule = m.ruleId || '(fatal)';
    counts[rule] = (counts[rule] || 0) + 1;
    if (!samples[rule]) samples[rule] = `${file.filePath}:${m.line} — ${m.message}`;
  }
}

const { over, unknown, lowered } = evaluateBudget(counts, budget.rules);
for (const { rule, n } of unknown) {
  console.error(`Neue Fehler-Regel ohne Deckel: ${rule} (${n}x)`);
  console.error(`  z.B. ${samples[rule]}`);
}
for (const { rule, n, cap } of over) {
  console.error(`${rule}: ${n} > Deckel ${cap}`);
  console.error(`  z.B. ${samples[rule]}`);
}
if (over.length || unknown.length) {
  console.error('');
  console.error('Neue Lint-Fehler beheben — oder, wenn sie bewusst sind, den Deckel in');
  console.error('infra/eslint-budget.json mit Begruendung (note) anheben.');
  process.exit(1);
}

const total = Object.values(counts).reduce((a, b) => a + b, 0);
console.log(`ESLint-Fehler: ${total} (alle unter/auf Deckel), Dateien geprueft: ${report.length}.`);
if (lowered.length === 0) process.exit(0);
const lines = lowered.map(({ rule, cap, n }) => `  ${rule}: ${cap} -> ${n}`);
if (!LOWER) {
  console.log('Deckel senkbar (der pre-push senkt selbst, infra/eslint-budget.json):');
  for (const l of lines) console.log(l);
  process.exit(0);
}
const dirty = lintDirtyPaths(execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }));
if (dirty.length) {
  console.log(`Deckel nicht gesenkt: ${dirty.length} Lint-Datei(en) ungesichert (z.B. ${dirty[0]}) — ESLint zaehlt dann nicht den Commit.`);
  process.exit(0);
}
const next = lowerBudget(budget, counts, new Date().toISOString().slice(0, 10));
writeFileSync(BUDGET_FILE, `${JSON.stringify(next, null, 2)}\n`);
console.error('Deckel gesenkt in infra/eslint-budget.json:');
for (const l of lines) console.error(l);
process.exit(3);
