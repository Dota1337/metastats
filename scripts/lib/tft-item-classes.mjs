// Weiterleitung (seit 10.12.2026): die Item-Klassen je Set (Damage/Defensive,
// Build-Stil) liegen nur noch in app/lib/tft-item-classes.ts — dort auch die
// Begruendung der Set-Achse und die gemessenen Traeger je Item.
// Node laedt die .ts direkt (Typen werden entfernt); dass das auf der Box
// klappt, prueft scripts/check-box-imports.mjs (npm test + Box-Deploy).
export * from '../../app/lib/tft-item-classes.ts';
