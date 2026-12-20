// Ab wann eine Auffrischung bei Riot nach Spielen eines TFT-Spielers fragt.
// Ohne Importe: Vercel (tft-player-cache.ts) und Box (tft-match-cache-pg.mjs) teilen die Regel.
//
// User 20.12.2026: nur das laufende Set, und davon nur die neuen Spiele. Nie vor dem Set-Start;
// danach ab der letzten lueckenlosen Durchsicht (tft_player_fetch_state.checked_until, 0139).
// Eine Woche Ueberlappung: fuehrt Riot ein Spiel verspaetet auf oder liefert es zuerst mit 404,
// geht es nicht verloren. Was davon schon gespeichert ist, wird nicht noch einmal geladen.

export const HISTORY_OVERLAP_SEC = 7 * 24 * 3600;

/**
 * @param {number|null|undefined} setStartSec Set-Start in Sekunden, null = unbekannt
 * @param {string|Date|null|undefined} checkedUntil
 * @returns {number|null} Sekunden fuer Riots `startTime`; null = keine Grenze
 */
export function historyStartSec(setStartSec, checkedUntil) {
  const checked = checkedUntil ? Math.floor(new Date(checkedUntil).getTime() / 1000) : NaN;
  const since = Number.isFinite(checked) ? checked - HISTORY_OVERLAP_SEC : null;
  if (since === null) return setStartSec ?? null;
  return Math.max(setStartSec ?? 0, since);
}
