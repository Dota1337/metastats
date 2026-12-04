// Split-Pruefung der LoL-Saison, als reine Funktion aus scripts/detect-season.mjs
// herausgeloest: detect-season startet beim Laden main(), holt die Versionsliste
// aus dem Netz und schreibt public/seasons.json — ein Test darf es nie importieren.
//
// Splits (Abschnitte innerhalb einer Saison) sind aus der Versionsliste NICHT
// ableitbar — Riot legt sie redaktionell fest, es gibt keinen Marker im Patch.
// Beobachtete Abstaende: 2026 16.1 -> 16.9 -> 16.15, 2025 15.1 -> 15.9 -> 15.17.
// Deshalb meldet diese Pruefung nur "schau nach", genau wie der Saison-Bump eine
// manuelle Bestaetigung per GitHub-Issue ausloest. Sie erfindet keine Grenze.

export const SPLIT_REVIEW_AFTER_MINORS = 6;

// '16.15.1' -> 15
export function minorOf(patch) {
  const m = String(patch).match(/^\d+\.(\d+)/);
  return m ? Number(m[1]) : null;
}

// Gibt einen Grund zurueck, warum die Split-Liste geprueft werden sollte — sonst null.
//
// Ausnahme `runsToSeasonEnd: true` am NEUESTEN Split: von Hand gesetzt, wenn Riot
// belegt, dass dieser Split bis zum Saisonende laeuft (2026: Split 3 ab 26.15,
// am 07.10. nur ein neuer Battle-Pass-Abschnitt, Saisonende 05.01.2027). Der
// Vermerk gilt nur fuer diese Saison: der Saisonwechsel legt eine neue
// currentSeason ohne ihn an. Steht er an einem aelteren Split, zaehlt er nicht.
export function splitReviewReason(season, latestPatch) {
  if (!season) return null;
  const splits = Array.isArray(season.splits) ? season.splits : null;
  if (!splits || splits.length === 0) {
    return `Saison ${season.id} hat keine splits-Liste in public/seasons.json`;
  }
  const latestMinor = minorOf(latestPatch);
  const newestSplit = splits.reduce(
    (acc, sp) => ((minorOf(sp.startPatch) ?? -1) > (minorOf(acc.startPatch) ?? -1) ? sp : acc),
    splits[0],
  );
  if (newestSplit?.runsToSeasonEnd === true) return null;
  const newestMinor = minorOf(newestSplit.startPatch);
  if (latestMinor == null || newestMinor == null) return null;
  if (latestMinor - newestMinor >= SPLIT_REVIEW_AFTER_MINORS) {
    return `aktueller Patch ${latestPatch} liegt ${latestMinor - newestMinor} Minor-Patches hinter ${newestSplit.id} (ab ${newestSplit.startPatch}) — neuer Split?`;
  }
  return null;
}
