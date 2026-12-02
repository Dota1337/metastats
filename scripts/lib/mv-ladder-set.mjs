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
 * Darf der naechtliche Lauf diese Region anfassen? Nein, wenn kein einziger
 * Liga-Eintrag da ist (Rangliste zurueckgesetzt und noch leer, oder Abruf
 * gescheitert) und die Region noch keinen Wert im neuen Set hat: er wuerde
 * sonst den alten Rang unter heutigem Datum noch einmal als altes Set
 * schreiben — und die staerksten Spieler als "nicht bewertet" markieren, weil
 * eine leere Liste als vollstaendig geladen gilt (Pruefung 02.12.2026).
 * @param {{ regionSet: number, currentSet: number, entryCount: number }} o
 */
export function skipRegionRun({ regionSet, currentSet, entryCount }) {
  return Number(entryCount) === 0 && Number(regionSet) !== Number(currentSet);
}

/**
 * Duerfen bei bekanntem Regionszustand Werte gerechnet werden? Nein, wenn die
 * Listen geladen und leer sind (zurueckgesetzt, der 15-Minuten-Sammler hat es
 * noch nicht bemerkt, oder das neue Set hat noch niemanden ab Diamant II) —
 * und nein, wenn sie nicht geladen sind und es nur Staende eines aelteren Sets
 * gibt: die duerfen nie als neues Set geschrieben werden.
 * @param {{ regionSet: number, entryCount: number, entriesLoaded: boolean, lastSets: Array<number|null|undefined> }} o
 */
export function skipEmptyLists({ regionSet, entryCount, entriesLoaded, lastSets }) {
  if (Number(entryCount) > 0) return false;
  if (entriesLoaded) return true;
  const sets = lastSets.filter(v => v != null).map(Number).filter(Number.isFinite);
  return sets.length === 0 || Math.max(...sets) < Number(regionSet);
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

/**
 * Set der Rangliste einer Region fuer den Tagesstand (collect-tft-ladder.mjs,
 * /tft/rising). Am 02.12. schrieb der Sammler 180.364 Set-18-Zeilen als Set 19,
 * weil euw1/na1/br1/la1/la2 noch nicht zurueckgesetzt waren.
 *
 * Verglichen wird mit dem AELTESTEN gespeicherten Tag des alten Sets, nicht mit
 * dem letzten: stempelt der Sammler einmal einen schon neuen Stand als altes
 * Set (Set-Erkennung zu spaet), vergliche er sonst jede Nacht neu gegen neu und
 * bliebe fuer immer im alten Set. Hat die Region schon einen Tag im neuen Set,
 * gilt das neue. Aufbewahrung 10 Tage (Sammler) — danach gibt es keine alten
 * Zeilen mehr und es bleibt bei der kleinen Abfrage.
 *
 * DB-Fehler werden geworfen: lieber kein Stand der Region als ein falscher.
 * @param {{ query: (sql: string, params: unknown[]) => Promise<{ rows: any[] }> }} db
 * @param {{ region: string, today: string, currentSet: number,
 *           entries: Map<string, { games?: number|null }> }} o
 * @returns {Promise<{ set: number, pairs: number, continuing: number, reason: string }>}
 */
export async function ladderSetFromDb(db, { region, today, currentSet, entries }) {
  const oldSet = currentSet - 1;
  const keepNew = reason => ({ set: currentSet, pairs: 0, continuing: 0, reason });
  if (entries.size === 0) return keepNew('empty');
  const { rows: [d] } = await db.query(
    `select (select min(day) from tft_ladder_daily
              where set_number = $1 and region = $2 and day < $4::date)::text as old_day,
            exists (select 1 from tft_ladder_daily
                     where set_number = $3 and region = $2 and day < $4::date) as has_new`,
    [oldSet, region, currentSet, today],
  );
  if (d.has_new) return keepNew('already-new');
  if (!d.old_day) return keepNew('no-old');
  const { rows } = await db.query(
    `select puuid, wins + losses as games from tft_ladder_daily
      where set_number = $1 and region = $2 and day = $3::date`,
    [oldSet, region, d.old_day],
  );
  return regionLadderSet({
    currentSet, entries, entriesLoaded: true,
    players: rows.map(r => ({ puuid: r.puuid, lastSet: oldSet, gamesPlayed: r.games })),
  });
}
