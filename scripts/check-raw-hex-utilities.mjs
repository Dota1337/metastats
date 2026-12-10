#!/usr/bin/env node
// Waechter gegen Rueckfall auf Roh-Hex-Utilities im Markup (Welle 2).
//
// Zwei Stufen, weil die Migration in Wellen laeuft:
//
//   1. HARTE NULL fuer die in Commit A migrierten 10 neutralen Farben. Diese
//      Hexe haben ein Token und duerfen im Markup nicht mehr auftauchen --
//      hier gibt es keine Toleranz und damit auch kein Schlupfloch, bei dem
//      man eine Stelle entfernt und dafuer eine neue einbaut.
//
//   2. RATSCHE fuer alles andere (Accent, Win/Loss, Einzelfarben). Die sind
//      noch nicht migriert; ein Deckel auf der Gesamtzahl verhindert, dass die
//      Menge weiter waechst, ohne den offenen Rest zu blocken. Wenn Commit B
//      oder C landet, sinkt die Zahl, und der pre-push senkt den Deckel seit
//      10.12.2026 selbst (--lower, gemeinsamer Ablauf mit dem ESLint-Deckel in
//      scripts/lib/cap-ratchet.mjs). Der Deckel steht in infra/raw-hex-budget.json.
//
// Nur *.tsx: das Markup. In *.ts stehen Hexe als Datenwerte (Chart-Farben,
// Sprite-Paletten) und haben dort nichts mit Utilities zu tun.

import { execFileSync, execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateBudget, runLower } from './lib/cap-ratchet.mjs';

// Deckel fuer Stufe 2: infra/raw-hex-budget.json (Verlauf im note-Feld).
// Bis 10.12.2026 stand er hier als Konstante, und das Skript meldete nur
// „senken“ — er lag dann 13 ueber dem Ist-Wert (259 gegen 246).
//
// Warum die Accent-Familie NICHT in MIGRATED (harte Null) steht, obwohl sie
// jetzt Tokens hat: es bleiben bewusst Roh-Hexe stehen, die kein Token
// bekommen duerfen -- Gold im Root-Chrome (Nav/Footer, 43x) und zwei
// Fundstellen in Dateien, die keine Route erreicht. Eine harte Null wuerde
// genau die melden. Sie kommt, wenn diese Reste geklaert sind.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUDGET_FILE = join(ROOT, 'infra', 'raw-hex-budget.json');
const RULE = 'roh-hex-utilities';
const LOWER = process.argv.includes('--lower');
const budget = JSON.parse(readFileSync(BUDGET_FILE, 'utf8'));
const BASELINE = budget.rules?.[RULE]?.cap;
if (!Number.isInteger(BASELINE) || BASELINE < 0) {
  console.error(`infra/raw-hex-budget.json: rules["${RULE}"].cap fehlt oder ist keine Zahl >= 0.`);
  process.exit(1);
}

// Die Farben aus app/globals.css, die ein Token haben (10 seit Commit A, 3 Textgraus seit 2026-09-27).
const MIGRATED = new Set([
  '0a0e1a', '0e1525', '0d1526', '141c2e', '1e2a3a',
  '2a3a50', 'a0b0c5', '7a8aa0', '5a6a80', 'cdd6e0',
  // Textgrau seit 2026-09-27; die alten Werte bleiben verboten.
  'b9c4d6', '93a0b8', '76859b',
  // Flaechen/Raender/Grau seit 2026-09-27 (seitenweit heller).
  '19233a', '212c4a', '2a3a52', '384a68', '38476a', '9eabc1', '8a99ae',
  // Textgrau seit 2026-10-25 (alle vier eine Stufe heller).
  'c3cddc', 'b3bfd1', 'a6b3c8', 'dbe2ea',
  // Kontrast-Tokens seit 2026-10-25: Fuell-Lila (+Hover) fuer weisse Schrift, Rot als Schrift.
  '6c4fff', '5b3cf5', 'ff6467',
]);

// Anker ist "-[#" -- der Klammer-Ausdruck trennt Tailwind-Utilities von
// nackten JS-Strings ('#141c2e'), die legitim sind und nicht mitzaehlen.
const RE = /-\[#([0-9a-fA-F]{3,8})\]/g;

const files = execSync('git ls-files app', { cwd: ROOT, encoding: 'utf8' })
  .split('\n')
  .filter((f) => f.endsWith('.tsx'));

const violations = [];
let rest = 0;

for (const file of files) {
  const lines = readFileSync(join(ROOT, file), 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const m of line.matchAll(RE)) {
      if (MIGRATED.has(m[1].toLowerCase())) {
        violations.push(`${file}:${i + 1}  #${m[1]}`);
      } else {
        rest += 1;
      }
    }
  });
}

let failed = false;

if (violations.length > 0) {
  console.error(`Roh-Hex-Utility fuer eine migrierte Farbe (${violations.length}x):`);
  for (const v of violations.slice(0, 20)) console.error('  ' + v);
  if (violations.length > 20) console.error(`  ... und ${violations.length - 20} weitere`);
  console.error('');
  console.error('Diese Farben haben Tokens. Statt -[#hex] die Token-Utility nutzen,');
  console.error('Namen stehen im @theme-inline-Block in app/globals.css.');
  failed = true;
}

if (rest > BASELINE) {
  console.error(`Roh-Hex-Utilities gestiegen: ${rest} > Deckel ${BASELINE}.`);
  console.error('Neue Farben gehoeren als Token nach app/globals.css, nicht ins Markup.');
  failed = true;
}

if (failed) process.exit(1);

if (rest === BASELINE) {
  console.log(`Roh-Hex-Utilities: ${rest} (= Deckel), migrierte Farben: 0.`);
  process.exit(0);
}
console.log(`Roh-Hex-Utilities: ${rest} (Deckel ${BASELINE}).`);
if (!LOWER) {
  console.log(`Deckel senkbar auf ${rest} (der pre-push senkt selbst, infra/raw-hex-budget.json).`);
  process.exit(0);
}
// Gezaehlt werden versionierte app/**/*.tsx aus dem Arbeitsverzeichnis — ist
// davon etwas ungesichert, entspricht die Zahl nicht dem Commit.
const counts = { [RULE]: rest };
if (evaluateBudget(counts, budget.rules).unknown.length) process.exit(1);
process.exit(runLower({
  budget, counts, label: 'Roh-Hex', file: 'infra/raw-hex-budget.json',
  relevant: (p) => p.startsWith('app/') && p.endsWith('.tsx'),
  today: new Date().toISOString().slice(0, 10),
  status: () => execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }),
  write: (text) => writeFileSync(BUDGET_FILE, text),
  log: (m) => console.log(m),
  warn: (m) => console.error(m),
}));
