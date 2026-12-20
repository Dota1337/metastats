// Wann endet ein Set in einer Region? (02.12.2026, Migration 0126)
//
// Riot setzt die Ranglisten je Region zu verschiedenen Zeiten zurueck, beim
// Wechsel auf Set 19 ueber mehr als 18 Stunden verteilt. Welches Set ein Rang
// traegt, haengt deshalb am Zustand der Region (tft_set_region_state), nicht an
// public/tft-set.json. Zustaende:
//
//   open           das Set laeuft, Beobachtungen werden geschrieben
//   reset_pending  Verdacht auf Reset: nichts wird geschrieben
//   ended          bestaetigt (zweite Beobachtung >= 6 h spaeter); ended_at ist
//                  die erste. Die Zeile (Set+1, open) entsteht genau hier.
//   closing/closed setzt nur der Abschluss-Job (close-tft-set.mjs)
//
// Ein einzelner Spieler entscheidet nie: Abfaelle zaehlen nur als Mehrheit.

import { rankScore } from '../../app/lib/tft-rank-score.mjs';
import { leadingRow, openSet, runningSet, setEndedAt, setEndWindow, setIsOver } from '../../app/lib/tft-set-state.mjs';

export { leadingRow, openSet, runningSet, setEndedAt, setEndWindow, setIsOver };

export const PENDING_MS = 6 * 3600_000;
export const MIN_SET_DAYS = 60;
/** Ab so vielen Apex-Spielern im Vorstand ist eine leere Liste ein Signal. */
export const MIN_APEX = 20;
/** Ab so vielen Spielern mit altem und neuem Stand zaehlt ein Abfall. */
export const MIN_PAIRS = 20;

/**
 * Kann das laufende Set dieser Region ueberhaupt schon zu Ende sein?
 * Ja, wenn das naechste Set bekannt ist oder das laufende alt genug ist.
 */
export function endPlausible({ set, currentSet, openedAt, now }) {
  if (Number(currentSet) > Number(set)) return true;
  if (!openedAt) return false;
  return now.getTime() - new Date(openedAt).getTime() >= MIN_SET_DAYS * 86_400_000;
}

/**
 * Signal aus einer Beobachtung.
 * @param {{ total: number, apexLoaded: number, apexCount: number|null,
 *           probes: { diamond: number|null, emerald: number|null } | null,
 *           pairs: number, dropped: number, plausible: boolean, nextSetKnown: boolean }} o
 *   total: Spieler der drei Apex-Listen; apexCount: letzter voller Stand;
 *   probes: Eintraege auf Seite 1 von Diamant I / Smaragd I (null = nicht geladen);
 *   pairs/dropped: Spieler mit gespeichertem Stand / davon unter der halben Spielzahl.
 * @returns {'full' | 'empty' | 'drop' | 'unclear'}
 */
export function signalOf(o) {
  // Eine Liste fehlt (504 kommt vor): kein Urteil ueber das Set-Ende, aber schreiben,
  // solange die uebrigen Spieler weiterzaehlen oder ein Ende gar nicht moeglich ist.
  if (o.apexLoaded < 3) {
    return !o.plausible || (o.pairs >= MIN_PAIRS && o.dropped * 2 <= o.pairs) ? 'full' : 'unclear';
  }
  if (o.plausible && o.pairs >= MIN_PAIRS && o.dropped * 2 > o.pairs) return 'drop';
  if (o.pairs >= MIN_PAIRS) return 'full';
  if (o.total === 0) {
    const before = Number(o.apexCount ?? 0);
    const enough = before >= MIN_APEX || (before > 0 && o.nextSetKnown);
    if (!o.plausible || !enough) return before > 0 ? 'unclear' : 'full';
    return o.probes && o.probes.diamond === 0 && o.probes.emerald === 0 ? 'empty' : 'unclear';
  }
  // Wenige Spieler, kaum Vergleich: nach einem Reset fuellt sich die Liste langsam.
  return o.plausible && Number(o.apexCount ?? 0) >= MIN_APEX && o.total * 10 < Number(o.apexCount) ? 'unclear' : 'full';
}

/** Braucht die Beobachtung die Gegenprobe (Diamant I / Smaragd I)? Nur im Verdachtsfall. */
export function needsProbes({ total, apexLoaded, apexCount, plausible }) {
  return plausible && apexLoaded === 3 && total === 0 && Number(apexCount ?? 0) > 0;
}

/**
 * Uebergang der Zeile. row = Zustand des Sets, das der Sammler fuehrt (leadingRow).
 * @returns {{ state: string, first_empty_at: Date|null, ended: boolean, write: boolean, note: string }}
 *   write: Beobachtungen duerfen geschrieben werden.
 */
export function nextState(row, signal, now) {
  const first = row.first_empty_at ? new Date(row.first_empty_at) : null;
  const keep = (extra = {}) => ({ state: row.state, first_empty_at: first, ended: false, write: false, note: '', ...extra });
  if (row.state === 'open') {
    if (signal === 'empty' || signal === 'drop') {
      return keep({ state: 'reset_pending', first_empty_at: now, note: `Verdacht auf Reset (${signal})` });
    }
    return keep({ write: signal === 'full' });
  }
  if (row.state !== 'reset_pending') return keep();
  if (signal === 'full') return keep({ state: 'open', first_empty_at: null, write: true, note: 'Verdacht zurueckgenommen, Rangliste zaehlt weiter' });
  if ((signal === 'empty' || signal === 'drop') && first && now.getTime() - first.getTime() >= PENDING_MS) {
    return keep({ state: 'ended', ended: true, note: `Set beendet (${signal})` });
  }
  return keep();
}

/**
 * Welches Set darf ein Schreiber (Marktwert, Aktualisieren-Knopf, Tages-
 * Rangliste) in dieser Region jetzt schreiben?
 * @returns {{ known: boolean, set: number|null, skip: string|null }}
 *   known=false: kein Zustand gefuehrt → der Aufrufer nimmt die alte Heuristik.
 *   skip: Text, warum gerade nichts geschrieben werden darf.
 */
export function writableSet(allRows, region, fileSet) {
  const rows = allRows.filter(r => r.region === region);
  if (rows.length === 0) return { known: false, set: null, skip: null };
  const lead = leadingRow(rows);
  if (!lead) return { known: true, set: null, skip: 'kein eindeutiger Zustand' };
  if (lead.state === 'reset_pending') return { known: true, set: null, skip: 'Rangliste gerade zurueckgesetzt' };
  const set = Number(lead.set_number);
  // Riot war schneller als unsere Set-Erkennung: die Stammdaten kennen das Set noch nicht.
  if (set > Number(fileSet)) return { known: true, set: null, skip: `Set ${set} laeuft schon, Stammdaten noch Set ${fileSet}` };
  return { known: true, set, skip: null };
}

/** Wie loadSetStates, aber leer statt Fehler, wenn Migration 0126 (noch) fehlt. */
export async function loadSetStatesIfAny(db) {
  try {
    return await loadSetStates(db);
  } catch (err) {
    if (err?.code === '42P01') return [];
    throw err;
  }
}

/**
 * Laeuft `set` in der Region noch, JETZT? Der gespeicherte Zustand haengt dem
 * 15-Minuten-Sammler hinterher; eine leere Challenger-Liste zeigt den Reset
 * sofort (nur gefragt, wo es vorher genug Spitzenspieler gab).
 * @param {{query: Function}} db
 * @param {{ region: string, set: number, fetchJson: (url: string) => Promise<any> }} o
 */
export async function rankingLive(db, { region, set, fetchJson }) {
  const rows = (await loadSetStates(db)).filter(s => s.region === region);
  if (openSet(rows) !== set) return false;
  const apex = Number(rows.find(r => Number(r.set_number) === set)?.apex_count ?? 0);
  if (apex < MIN_APEX) return true;
  const list = await fetchJson(`https://${region}.api.riotgames.com/tft/league/v1/challenger`);
  return Array.isArray(list?.entries) && list.entries.length > 0;
}

/** Alle Zustandszeilen. @param {{query: Function}} db */
export async function loadSetStates(db) {
  const { rows } = await db.query(
    `select set_number, region, state, hold, apex_count, last_full_at, first_empty_at, ended_at, closed_at, last_run_at, last_run, note, low_run
       from tft_set_region_state order by set_number, region`,
  );
  return rows;
}

/** Liga-Eintraege (tft-league-entries.mjs) → Zeilen fuer tft_set_rank_observe. */
export function observationRows(region, entries, at = null) {
  const out = [];
  for (const e of entries) {
    if (!e?.puuid || rankScore(e.tier, e.rank, e.lp) === null) continue;
    const when = e.at ?? at;
    out.push({
      puuid: e.puuid, region, tier: e.tier, rank: e.rank ?? null, lp: e.lp, games: e.games,
      at: when instanceof Date ? when.toISOString() : when,
    });
  }
  out.sort((a, b) => (a.puuid < b.puuid ? -1 : a.puuid > b.puuid ? 1 : 0));
  return out;
}

/**
 * Beobachtungen in Portionen eintragen (Box). Das Set bestimmt die Datenbank.
 * Bei einem Konflikt mit einem anderen Schreiber (40P01/40001) einmal wiederholen.
 */
export async function observeRanks(db, rows, { peaks = false, chunk = 5000 } = {}) {
  const sum = { in: 0, written: 0, no_set: 0, behind: 0, copied: 0, peaks: [] };
  for (let i = 0; i < rows.length; i += chunk) {
    const part = JSON.stringify(rows.slice(i, i + chunk));
    let res;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await db.query('select tft_set_rank_observe($1::jsonb, null, $2) as r', [part, peaks]);
        break;
      } catch (err) {
        if (attempt < 2 && (err.code === '40P01' || err.code === '40001')) continue;
        throw err;
      }
    }
    const r = res.rows[0].r;
    for (const k of ['in', 'written', 'no_set', 'behind', 'copied']) sum[k] += Number(r[k] ?? 0);
    if (Array.isArray(r.peaks)) sum.peaks.push(...r.peaks);
  }
  return sum;
}
