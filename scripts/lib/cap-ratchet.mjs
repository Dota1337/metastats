// Deckel-Ratsche fuer zaehlende Waechter: ESLint (scripts/check-eslint-budget.mjs,
// infra/eslint-budget.json) und Roh-Hex-Utilities (scripts/check-raw-hex-utilities.mjs,
// infra/raw-hex-budget.json). Reine Logik plus der Senk-Ablauf mit eingespeisten
// Seiteneffekten, damit beides ohne Git und ohne Dateien testbar ist.
//
// Grundsatz: ein Deckel senkt sich selbst, er hebt sich nie selbst. Seit
// 10.12.2026 senkt der pre-push (--lower): vorher meldeten die Waechter nur
// „Deckel senken“, und no-explicit-any stand vom 24.10. bis 10.12. bei 556,
// obwohl der Ist-Wert darunter lag — jede neue `any` bis zum alten Deckel kam
// unbemerkt durch. Roh-Hex stand am 10.12. bei 259 gegen 246 Ist.
// Ausnahme-Listen (npm-audit, Schreib-Routen, Kontrast) sind keine Deckel und
// schreiben sich nie selbst: dort ist jeder Eintrag eine Entscheidung.

export const LINT_EXT = /\.(?:[cm]?[jt]sx?)$/;

/** Deckel-Dateien gelten nie als „ungesichert“: sonst verhinderte die erste Senkung die zweite. */
export const BUDGET_SUFFIX = '-budget.json';

/** Ist-Werte gegen Deckel: zu viele, unbekannte Regeln, senkbare Deckel. */
export function evaluateBudget(counts, rules) {
  const over = [];
  const unknown = [];
  for (const [rule, n] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
    const cap = rules[rule]?.cap;
    if (cap === undefined) unknown.push({ rule, n });
    else if (n > cap) over.push({ rule, n, cap });
  }
  const lowered = Object.entries(rules)
    .filter(([rule, r]) => (counts[rule] || 0) < r.cap)
    .map(([rule, r]) => ({ rule, cap: r.cap, n: counts[rule] || 0 }));
  return { over, unknown, lowered };
}

/** Neue Fassung der Deckel-Datei: nur senken, nie anheben; Notizen bleiben. */
export function lowerBudget(budget, counts, today) {
  let changed = false;
  const rules = {};
  for (const [rule, r] of Object.entries(budget.rules)) {
    const n = counts[rule] || 0;
    if (n < r.cap) { rules[rule] = { ...r, cap: n }; changed = true; } else rules[rule] = r;
  }
  return changed ? { ...budget, updated: today, rules } : budget;
}

/**
 * Pfade aus `git status --porcelain` (geaendert, vorgemerkt oder neu), die
 * `relevant(pfad)` erfuellen. Liegen solche vor, zaehlt der Waechter einen
 * anderen Stand als den Commit — ein daraus gesenkter Deckel waere fuer den
 * Commit zu niedrig und die CI rot.
 */
export function dirtyPaths(porcelain, relevant) {
  return String(porcelain || '').split(/\r?\n/)
    .filter((l) => l.length > 3)
    .map((l) => l.slice(3).split(' -> ').pop().replace(/^"|"$/g, ''))
    .filter((p) => !p.endsWith(BUDGET_SUFFIX) && relevant(p));
}

/** Was ESLint mitzaehlt (ESLint lintet auch neue, noch nicht versionierte Dateien). */
export function lintDirtyPaths(porcelain) {
  return dirtyPaths(porcelain, (p) => LINT_EXT.test(p));
}

/**
 * Der Senk-Ablauf fuer `--lower`. Rueckgabe = Exit-Code: 0 nichts gesenkt
 * (nichts senkbar oder Dateien ungesichert), 3 Deckel-Datei geschrieben — der
 * pre-push haelt dann an, damit die Senkung mitcommittet wird.
 * Seiteneffekte kommen herein: status() liefert `git status --porcelain`,
 * write(text) schreibt die Deckel-Datei, log/warn geben aus.
 */
export function runLower({ budget, counts, relevant, label, file, today, status, write, log, warn }) {
  const { lowered } = evaluateBudget(counts, budget.rules);
  if (!lowered.length) return 0;
  const dirty = dirtyPaths(status(), relevant);
  if (dirty.length) {
    log(`${label}: Deckel nicht gesenkt, ${dirty.length} Datei(en) ungesichert (z.B. ${dirty[0]}) — gezaehlt wurde dann nicht der Commit.`);
    return 0;
  }
  write(`${JSON.stringify(lowerBudget(budget, counts, today), null, 2)}\n`);
  warn(`${label}: Deckel gesenkt in ${file}:`);
  for (const { rule, cap, n } of lowered) warn(`  ${rule}: ${cap} -> ${n}`);
  return 3;
}
