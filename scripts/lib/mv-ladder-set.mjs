// Zu welchem Set gehoert ein Marktwert? (02.12.2026)
//
// Bis heute nahm die Marktwert-Rechnung das Set aus public/tft-set.json. Riot
// startet ein neues Set aber nicht ueberall gleichzeitig, und die Rangliste
// (league-v1) laeuft nach dem Start noch Tage im alten Set weiter. Am 02.12.
// rechnete vn2 nach dem Set-Wechsel (02:20 UTC) seine Set-18-Rangliste
// (Ø 322 Spiele, 600 Challenger) als Set 19: 58.558 Zeilen, 58.512 falsche
// Set-19-Hoechstwerte, bei 9.718 Spielern ein zu niedriger Set-18-Hoechstwert.
//
// Regel: Ein Marktwert gehoert erst zum neuen Set, wenn die Rangliste wirklich
// neu begonnen hat. Erkennbar am Spielzaehler (wins + losses): laeuft das alte
// Set weiter, waechst er gegenueber dem letzten Wert des alten Sets oder bleibt
// gleich; nach dem Neustart faellt er.

/** Mindestzahl Spieler mit altem Wert und frischem Eintrag fuer eine Aussage. */
export const LADDER_MIN_PAIRS = 5;
/** Ab diesem Anteil weiterzaehlender Spieler laeuft die Rangliste im alten Set. */
export const LADDER_CONTINUE_SHARE = 0.5;

const finite = v => v != null && v !== '' && Number.isFinite(Number(v));

/**
 * Set einer ganzen Region fuer den naechtlichen Lauf.
 * @param {{ currentSet: number,
 *           players: Array<{ puuid: string, lastSet?: number|null, gamesPlayed?: number|null }>,
 *           entries: Map<string, { games?: number|null }>,
 *           entriesLoaded: boolean }} o
 *   players: faellige Spieler mit Set und Spielzaehler ihres letzten Snapshots
 *   (VOR dem Ueberschreiben mit dem frischen Stand). entries: frische
 *   Liga-Eintraege der Region. entriesLoaded=false: Abruf gescheitert.
 * @returns {{ set: number, pairs: number, continuing: number, reason: string }}
 */
export function regionLadderSet({ currentSet, players, entries, entriesLoaded }) {
  const oldSet = currentSet - 1;
  if (!entriesLoaded) {
    // Ohne frische Eintraege keine Aussage: beim zuletzt geschriebenen Set
    // bleiben. Hat die Region schon Zeilen im neuen Set, gilt das neue.
    const sets = players.map(p => Number(p.lastSet)).filter(Number.isFinite);
    const newest = sets.length ? Math.max(...sets) : currentSet;
    return { set: newest === oldSet ? oldSet : currentSet, pairs: 0, continuing: 0, reason: 'no-entries' };
  }
  let pairs = 0;
  let continuing = 0;
  for (const p of players) {
    if (Number(p.lastSet) !== oldSet || !finite(p.gamesPlayed)) continue;
    const e = entries.get(p.puuid);
    if (!e || !finite(e.games)) continue;
    pairs++;
    if (Number(e.games) >= Number(p.gamesPlayed)) continuing++;
  }
  if (pairs < LADDER_MIN_PAIRS) return { set: currentSet, pairs, continuing, reason: 'few-pairs' };
  return continuing / pairs >= LADDER_CONTINUE_SHARE
    ? { set: oldSet, pairs, continuing, reason: 'ladder-continues' }
    : { set: currentSet, pairs, continuing, reason: 'ladder-reset' };
}

/**
 * Set eines einzelnen Spielers (Aktualisieren-Knopf).
 * @param {{ currentSet: number, lastSet?: number|null, lastGames?: number|null, games?: number|null }} o
 *   lastSet/lastGames: letzter bewerteter Snapshot; games: frisches wins + losses.
 */
export function playerLadderSet({ currentSet, lastSet, lastGames, games }) {
  const oldSet = currentSet - 1;
  if (Number(lastSet) !== oldSet || !finite(lastGames) || !finite(games)) return currentSet;
  return Number(games) >= Number(lastGames) ? oldSet : currentSet;
}
