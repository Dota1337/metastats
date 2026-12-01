// Welche Spieler fragt ein 3-Stunden-Stueck neu ab? (Teil 3, Weg B2)
//
// Riot liefert im Liga-Eintrag wins + losses = Zahl der gewerteten Spiele. Hat
// sie sich seit dem letzten Stueck nicht geaendert, hat der Spieler kein neues
// Ranglisten-Spiel — und nur die zaehlt der Sammler (queue 1100,
// tft-build-aggregator.mjs). Dann reicht die gespeicherte ID-Liste.
//
// Drei Sicherungen (data-skeptic 01.12.2026):
//  1. Die Spielzahl wird erst nach einem sauberen Abruf gemerkt — ein Fehler
//     laesst den Spieler fuer das naechste Stueck markiert.
//  2. Zaehlt Riot mehr neue Spiele, als die ID-Liste hergibt (Riot traegt
//     Spiele manchmal verspaetet nach), bleibt der Spieler markiert: gemerkt
//     wird nur die Zahl, die durch gefundene Spiele gedeckt ist. Nach
//     MAX_PENDING_TRIES Stuecken wird die volle Zahl uebernommen (sonst fragt
//     ein Spieler mit nie auftauchendem Spiel jedes Stueck neu an).
//  3. Spiele, deren Daten nicht geholt werden konnten, zaehlen nicht als
//     gefunden.

export const MAX_PENDING_TRIES = 3;

/**
 * Grund fuer eine neue Abfrage oder null (gespeicherte Liste reicht).
 * @param {{ count: number|null, pending?: boolean } | undefined} prev
 * @param {{ count: number|null }} entry
 */
export function queryReason(prev, entry) {
  if (!prev) return 'new';
  if (prev.pending) return 'pending';
  if (entry.count == null || prev.count == null) return 'no-count';
  if (entry.count !== prev.count) return 'changed';
  return null;
}

/**
 * Neuer Stand eines Spielers nach dem Stueck.
 * @param {object} o
 * @param {{ count: number|null, ids: string[], pending?: boolean, tries?: number } | undefined} o.prev
 * @param {{ count: number|null }} o.entry
 * @param {{ ok: boolean, ids?: string[] } | null} o.fetched  null = nicht abgefragt
 * @param {(id: string) => boolean | null} o.rankedOf true = gewertetes Spiel, false = anderes, null = Daten fehlen
 */
export function nextPlayerState({ prev, entry, fetched, rankedOf }) {
  if (!fetched) return prev ? { ...prev } : { count: entry.count ?? null, ids: [], pending: true, tries: 0 };
  if (!fetched.ok) {
    return { count: prev?.count ?? null, ids: prev?.ids ?? [], pending: true, tries: (prev?.tries ?? 0) + 1 };
  }
  const ids = fetched.ids ?? [];
  const known = new Set(prev?.ids ?? []);
  let newRanked = 0;
  let unknown = 0;
  for (const id of ids) {
    if (known.has(id)) continue;
    const r = rankedOf(id);
    if (r === true) newRanked++;
    else if (r === null) unknown++;
  }
  const count = entry.count ?? null;
  const dCount = prev && prev.count != null && count != null ? count - prev.count : null;
  const tries = prev?.tries ?? 0;
  if (dCount != null && dCount > newRanked && tries < MAX_PENDING_TRIES) {
    return { count: prev.count + newRanked, ids, pending: true, tries: tries + 1 };
  }
  return { count, ids, pending: unknown > 0, tries: unknown > 0 ? tries + 1 : 0 };
}
