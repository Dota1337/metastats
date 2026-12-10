// Weiterleitung (seit 10.12.2026): die kuratierte Augment-Liste und
// compDefiningAugmentSlug liegen nur noch in app/lib/tft-comp-defining-augments.ts.
// Node laedt die .ts direkt (Typen werden entfernt); dass das auf der Box
// klappt, prueft scripts/check-box-imports.mjs (npm test + Box-Deploy).
export * from '../../app/lib/tft-comp-defining-augments.ts';
