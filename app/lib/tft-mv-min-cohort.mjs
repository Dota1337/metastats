// Mindestgroesse einer Vergleichsgruppe (tft_mv_population_stats) fuer den
// TFT-Marktwert. Darunter ist der Skill-Faktor zu ungenau, die Spieler bekommen
// den reinen Rang-Wert (Faktor 1,0), und eine so kleine Gruppe wird weder
// gespeichert noch gelesen.
//
// Gemessen an Set 18 (03.12.2026, mittlere Abweichung des Faktors gegen den
// spaeteren Stand, nach Gruppengroesse): unter 25 → +0,18, 25–99 → +0,08,
// 100–199 → +0,03, ab 200 → ±0,03; Streuung ueberall ~0,30. User-Entscheid
// 03.12.2026: 100.
//
// Eine Quelle fuer Box (scripts/lib/tft-mv-population-guard.mjs,
// tft-marketvalue-pipeline.mjs) und Seite (app/api/tft/marktwert/route.ts).
// Steht im Pfad-Filter von deploy-hetzner.yml.

export const MV_MIN_COHORT = 100;

/** Reicht eine gespeicherte Gruppe mit dieser Spielerzahl zum Rechnen? */
export function usablePopulationCount(playerCount, min = MV_MIN_COHORT) {
  const n = Number(playerCount);
  return playerCount != null && Number.isFinite(n) && n >= min;
}
