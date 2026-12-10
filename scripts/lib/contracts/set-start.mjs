// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Set-Start-Ruhe und Ruhe-Zustand.
// Importiert nie contracts.mjs (kein Ring).

import { daysSinceSetStart } from '../current-set.mjs';
import { readCurrentSet, REPO_ROOT } from './core.mjs';

// --- Set-Start-Ruhe (04.12.2026) -------------------------------------------
// Nach einem Set-Start sind Listen tagelang gemessen leer: niemand ist Master,
// kein Marktwert, keine Lobbys, keine Patch-Gewinner. Das ist der richtige
// Stand, kein Ausfall — vorher liefen zehn Vertraege rot und legten Aufgaben
// an. Drei Formen, alle nur in den ersten N Tagen nach dem Set-Start
// (tft-set.json setStartDate), Notschalter CONTRACT_SET_START_QUIET=0:
//  - `setStartQuietDays`: rot/gelb → skipped, bis der Vertrag im neuen Set
//    einmal erfuellt war (metOnce, contracts-quiet.json neben der Status-Datei).
//  - `emptyField` + `emptyCountsDays` (Endpunkt): gemessen leere Ansichten
//    der Route-Spiegel zaehlen zu minEntries; die Frische bleibt scharf.
//  - `setStartQuietPaths` (http-status): nur diese Seiten ruhen, der Rest der
//    Seitenpruefung bleibt scharf.
// Die Obergrenze verhindert, dass ein toter Sammler ewig schweigt.

/**
 * Tag seit Set-Start fuer die Ruhe; null = keine Ruhe (Notschalter, kein
 * Startdatum, Datum in der Zukunft).
 */
export function setStartDay(env = process.env, days = () => daysSinceSetStart(REPO_ROOT)) {
  if (env.CONTRACT_SET_START_QUIET === '0') return null;
  const d = days();
  return Number.isInteger(d) && d >= 0 ? d : null;
}

/** Liegt `day` im Fenster der ersten `maxDays` Tage? */
export function inSetStartWindow(day, maxDays) {
  return Number.isInteger(day) && day >= 0 && Number(maxDays) > 0 && day <= Number(maxDays);
}

/**
 * Rot/gelb wird zur Set-Start-Ruhe, solange der Vertrag im neuen Set noch nie
 * erfuellt war. `error` (nicht pruefbar) bleibt: das ist kein Datenstand.
 */
export function applySetStartQuiet(c, res, { day = null, metOnce = false } = {}) {
  if (!c.setStartQuietDays || metOnce || !inSetStartWindow(day, c.setStartQuietDays)) return res;
  if (res.status !== 'broken' && res.status !== 'warn') return res;
  return {
    ...res,
    status: 'skipped',
    detail: `Set-Start-Ruhe (Tag ${day} von ${c.setStartQuietDays}, bis erstmals erfuellt) — waere ${res.status}: ${res.detail}`,
  };
}

/** Seiten, die gerade ruhen (`setStartQuietPaths`: Pfad → Tage). */
export function quietPathsFor(c, day) {
  return new Set(Object.entries(c.setStartQuietPaths || {})
    .filter(([, n]) => inSetStartWindow(day, n))
    .map(([path]) => path));
}

/** Gruene Laeufe in Folge, ab denen ein Vertrag im neuen Set als erfuellt gilt. */
export const QUIET_MET_STREAK = 2;

/**
 * Merk-Stand „im neuen Set erfuellt“: gilt nur fuer dasselbe Set, ein neues
 * Set beginnt leer. Erfuellt erst nach QUIET_MET_STREAK gruenen Laeufen in
 * Folge — ein einzelnes Gruen kann noch an Zeilen des Vorsets haengen
 * (04.12.2026: tft/ladder-daily zaehlte die Set-18-Zeilen vom 02.12.). Rot
 * (waehrend der Ruhe: skipped) setzt die Folge zurueck, error laesst sie stehen.
 * `results` sind die fertigen Ergebnisse dieses Laufs.
 */
export function nextQuietState(prev, set, contracts, results, at) {
  const same = prev && prev.set === set;
  const met = same && prev.met && typeof prev.met === 'object' ? { ...prev.met } : {};
  const streak = same && prev.streak && typeof prev.streak === 'object' ? { ...prev.streak } : {};
  const byId = new Map(results.map(x => [x.id, x]));
  for (const c of contracts) {
    if (!c.setStartQuietDays || met[c.id]) continue;
    const status = byId.get(c.id)?.status;
    if (status === 'ok') {
      streak[c.id] = (streak[c.id] || 0) + 1;
      if (streak[c.id] >= QUIET_MET_STREAK) { met[c.id] = at; delete streak[c.id]; }
    } else if (status === 'skipped' || status === 'broken' || status === 'warn') {
      delete streak[c.id];
    }
  }
  return { set, met, streak };
}

/** Set-Nummer fuer den Merk-Stand (tft-set.json), null ohne Datei. */
export function quietStateSet() {
  return readCurrentSet();
}
