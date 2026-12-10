// Reine Logik der ESLint-Ratsche (scripts/check-eslint-budget.mjs), getrennt
// vom ESLint-Lauf testbar. Die Deckel stehen in infra/eslint-budget.json.
//
// Seit 10.12.2026 senkt sich ein Deckel selbst (--lower im pre-push): vorher
// meldete die Ratsche nur „Deckel senken“, und no-explicit-any stand vom 24.10.
// bis 10.12. bei 556, obwohl der Ist-Wert darunter lag — jede neue `any` bis
// zum alten Deckel kam unbemerkt durch.

export const LINT_EXT = /\.(?:[cm]?[jt]sx?)$/;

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
 * Pfade aus `git status --porcelain`, die ESLint mitzaehlt (geaendert oder neu).
 * Liegen solche vor, zaehlt ESLint einen anderen Stand als den Commit — ein
 * daraus gesenkter Deckel waere fuer den Commit zu niedrig und die CI rot.
 */
export function lintDirtyPaths(porcelain) {
  return String(porcelain || '').split(/\r?\n/)
    .filter((l) => l.length > 3)
    .map((l) => l.slice(3).split(' -> ').pop().replace(/^"|"$/g, ''))
    .filter((p) => LINT_EXT.test(p));
}
