// Wann ein Patch-Notes-Lauf (scripts/refresh-patch-notes.mjs) als gelungen gilt.
// Eigene Datei, damit die Regeln ohne Netzabruf testbar sind: das Skript ruft
// beim Start tactics.tools ab und schreibt public/tft-patch-notes-<set>.json.

/** Weniger Eintraege auf einer normalen Patch-Seite = Seitenaufbau geaendert. */
export const MIN_PATCH_ENTRIES = 5;

/**
 * Urteil ueber eine einzelne Patch-Seite.
 * - 'launch-empty': erster Patch eines Sets (z. B. 19.1) ganz ohne Eintraege.
 *   Set-Start: tactics.tools zeigt dort anfangs nur den Link zu Riots Notes,
 *   Aenderungen gegenueber einem Vorpatch gibt es nicht. Kein Fehler (vorher
 *   scheiterte ab Set-Start jeder Datenlauf, 02.12.2026).
 * - 'too-few': jede andere Seite mit weniger als MIN_PATCH_ENTRIES Eintraegen.
 * - 'ok'
 */
export function patchVerdict({ patch, setNumber, totalEntries }) {
  if (totalEntries === 0 && patch === `${setNumber}.1`) return 'launch-empty';
  if (totalEntries < MIN_PATCH_ENTRIES) return 'too-few';
  return 'ok';
}

/**
 * Urteil ueber den ganzen Lauf.
 * - 'ok': mindestens eine Seite gelesen.
 * - 'launch-only': keine gelesen, aber jede war ein leerer Set-Start → Exit 0.
 * - 'fail': sonst → Exit 1.
 */
export function runVerdict({ succeeded, launchOnly, total }) {
  if (succeeded > 0) return 'ok';
  return launchOnly === total ? 'launch-only' : 'fail';
}
