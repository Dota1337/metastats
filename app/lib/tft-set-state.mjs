// Zustand eines Sets je Region (tft_set_region_state, Migration 0126) — die
// reinen Regeln, geteilt von Seite und Box (scripts/lib/tft-set-state.mjs).
//
// Riot setzt die Ranglisten je Region zu verschiedenen Zeiten zurueck. Zu
// welchem Set ein Rang gehoert, sagt deshalb der Zustand der Region und nie
// allein public/tft-set.json.

/**
 * @typedef {{ set_number: number|string, region: string, state: string, hold?: boolean,
 *             ended_at?: string|Date|null, last_full_at?: string|Date|null,
 *             last_run_at?: string|Date|null }} SetStateRow
 */

/**
 * Die Zeile des Sets, das in der Region laeuft: offen oder Verdacht auf Reset.
 * Hoechstens eine — zwei waeren ein Fehler, dann lieber keine.
 * @param {SetStateRow[]} rows Zeilen EINER Region
 * @returns {SetStateRow | null}
 */
export function leadingRow(rows) {
  const live = rows.filter(r => r.state === 'open' || r.state === 'reset_pending');
  return live.length === 1 ? live[0] : null;
}

/**
 * Set, zu dem der jetzige Riot-Rang der Region gehoert; null waehrend eines
 * Verdachts oder ohne eindeutigen Zustand.
 * @param {SetStateRow[]} rows Zeilen EINER Region
 * @returns {number | null}
 */
export function openSet(rows) {
  const r = leadingRow(rows);
  return r && r.state === 'open' ? Number(r.set_number) : null;
}

/**
 * Ist das Set in dieser Region vorbei (beendet oder abgeschlossen)? Ohne Zeile
 * nur vor dem aeltesten gefuehrten Set; ohne jede Zeile: unbekannt = nein.
 * @param {SetStateRow[]} allRows
 * @param {number} set
 * @param {string} region
 */
export function setIsOver(allRows, set, region) {
  const row = allRows.find(r => Number(r.set_number) === Number(set) && r.region === region);
  if (row) return ['ended', 'closing', 'closed'].includes(row.state);
  if (!allRows.length) return false;
  return Number(set) < Math.min(...allRows.map(r => Number(r.set_number)));
}

/**
 * Laufendes Set der Region fuer fremde Quellen (MetaTFT, dak.gg): auch waehrend
 * eines Verdachts noch das alte. Ohne Zustand das uebergebene.
 * @param {SetStateRow[]} allRows
 * @param {string} region
 * @param {number} fallback
 */
export function runningSet(allRows, region, fallback) {
  const r = leadingRow(allRows.filter(x => x.region === region));
  return r ? Number(r.set_number) : fallback;
}

/**
 * Wann endete das Set in der Region (ms)? null = laeuft noch oder unbekannt.
 * @param {SetStateRow[]} allRows
 * @param {number} set
 * @param {string} region
 */
export function setEndedAt(allRows, set, region) {
  const row = allRows.find(r => Number(r.set_number) === Number(set) && r.region === region);
  if (!row || !row.ended_at || !setIsOver(allRows, set, region)) return null;
  const ms = new Date(row.ended_at).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Zeitfenster des Set-Endes (ms): letzte volle Rangliste und erste leere. Davor
 * gehoert ein Eintrag sicher zum Set, danach sicher nicht.
 * @param {SetStateRow[]} allRows
 * @param {number} set
 * @param {string} region
 * @returns {{ lastFull: number|null, ended: number } | null}
 */
export function setEndWindow(allRows, set, region) {
  const ended = setEndedAt(allRows, set, region);
  if (ended === null) return null;
  const row = allRows.find(r => Number(r.set_number) === Number(set) && r.region === region);
  const full = row?.last_full_at ? new Date(row.last_full_at).getTime() : NaN;
  return { lastFull: Number.isFinite(full) ? full : null, ended };
}
