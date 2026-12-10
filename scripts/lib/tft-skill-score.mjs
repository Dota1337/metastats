// Weiterleitung (seit 10.12.2026): die Spielerbewertung (Skill-Multiplikator
// aus Leistung, Meta-Vergleich, Konstanz, Flexibilitaet, Spielgefuehl und
// Brettstaerke) liegt nur noch in app/lib/tft-marketvalue/skill-score.ts.
// Node laedt die .ts direkt (Typen werden entfernt); dass das auf der Box
// klappt, prueft scripts/check-box-imports.mjs (npm test + Box-Deploy).
export * from '../../app/lib/tft-marketvalue/skill-score.ts';
