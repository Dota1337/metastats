// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Mindestzahl aus Bezug (minRowsRef) und die Messungen dafuer.
// Importiert nie contracts.mjs (kein Ring).

import { isOnBox, readCurrentSet } from './core.mjs';
import { hetznerPool } from './pg.mjs';

// --------------------------------------------------- Mindestzahl aus Bezug

/**
 * Optionale Mindestzahl aus einer Bezugsgroesse (06.12.2026):
 *   `"minRowsRef": {"source": "ladder-d2plus", "factor": 0.5}`       Tageszaehlung
 *   `"minRowsRef": {"source": "marketvalue-rated", "factor": 0.3}`   Fenster (windowDays)
 *   `"minRowsRef": {"source": "ladder-d2plus", "minPlayers": 3}`     Abdeckung je Region
 *
 * Anlass Set-19-Start (02.12.2026): Riot leert die Ranglisten, die
 * Marktwert-Vertraege verlangten aber weiter 2.000 bewertete Zeilen am Tag und
 * jede der 15 Regionen binnen 2 Tagen. Gemessen (Box, 06.12.): Diamant-II+-Spieler
 * in tft_ladder_daily 28.11.–01.12. 89.493–89.657 je Tag, nach dem Start 04.12. 1,
 * 05.12. 38, 06.12. 168; bewertete Marktwerte an denselben Tagen 5 / 53 / 209.
 * Die Rechnung lief richtig, nur die Waechter nicht.
 *
 * Wirksam ist min(minRows, ceil(factor x Bezug)): mitten im Set greift die feste
 * Schwelle wie bisher, am Set-Start die Bezugszahl. Der Bezug kommt IMMER aus
 * Hetzner und nur aus dem laufenden Set (public/tft-set.json) — am 02.12. trug die
 * Rangliste noch 30.595 Diamant-II+-Spieler aus Set 18, fuer die es keinen
 * Marktwert mehr geben konnte. Fehlt die Rangliste des Tages ganz oder ist der
 * Bezug nicht messbar (Workstation, DB-Fehler), gilt die feste Schwelle — nie 0.
 * Benannte Quellen statt SQL im JSON; die Grenze Diamant II steht in
 * scripts/lib/tft-marketvalue.mjs, nach der auch der Treiber auswaehlt.
 */
export const MIN_ROWS_REF_SOURCES = Object.freeze(['ladder-d2plus', 'marketvalue-rated']);

/** Liest und prueft `minRowsRef`; null ohne Feld, wirft bei ungueltigem Feld. */
export function minRowsRefParts(c) {
  const f = c.minRowsRef;
  if (f == null) return null;
  if (!MIN_ROWS_REF_SOURCES.includes(f.source)) {
    throw new Error(`minRowsRef.source unbekannt: ${JSON.stringify(f.source)}`);
  }
  if (c.type === 'coverage') {
    if (!Number.isInteger(f.minPlayers) || f.minPlayers < 1) {
      throw new Error('minRowsRef.minPlayers muss eine ganze Zahl >= 1 sein');
    }
    return { source: f.source, minPlayers: f.minPlayers };
  }
  if (!Number.isFinite(f.factor) || f.factor <= 0 || f.factor > 1) {
    throw new Error('minRowsRef.factor muss groesser 0 und hoechstens 1 sein');
  }
  if (!Number.isFinite(c.minRows) || c.minRows < 0) {
    throw new Error('minRowsRef braucht minRows als Obergrenze');
  }
  return { source: f.source, factor: f.factor };
}

/**
 * Wertet der Pruefpfad dieses Vertrags `minRowsRef` mit dieser Quelle aus?
 * Tagesquelle (ladder-d2plus) nur am Standard-Frischecheck und an der
 * Abdeckung ohne Spiegelvergleich, Fensterquelle (marketvalue-rated) nur am
 * windowDays-Pfad. Alles andere lehnt runCheck laut ab, statt das Feld still
 * zu ignorieren.
 */
export function minRowsRefSupported(c) {
  const source = c.minRowsRef?.source;
  if (c.type === 'coverage') return !c.compareTo && source === 'ladder-d2plus';
  if (c.type) return false;
  if (c.totalRowsMin != null && !c.dateColumn) return false;
  if (c.noGapsInDays) return false;
  if (c.windowDays) return source === 'marketvalue-rated';
  return Boolean(c.dateColumn) && source === 'ladder-d2plus';
}

/**
 * Wirksame Mindestzahl. Reine Funktion, damit der Test ohne DB auskommt.
 * @param {number} minRows feste Schwelle, zugleich Obergrenze
 * @param {number} factor
 * @param {null | {count: number, label: string} | {missing: string} | {error: string}} ref
 *   gemessener Bezug; `missing` = Quelle hat fuer den Tag keine Zeilen,
 *   `error` = nicht messbar. Beides → feste Schwelle.
 * @returns {{min: number, fromRef: boolean, note: string}}
 */
export function effectiveMinRows(minRows, factor, ref) {
  if (!ref || ref.missing || ref.error || !Number.isFinite(Number(ref.count))) {
    const why = ref?.missing || ref?.error || 'kein Bezug';
    return { min: minRows, fromRef: false, note: `${why} — feste Schwelle` };
  }
  const count = Math.max(0, Number(ref.count));
  // -1e-9: 0,3 x 10 ist in Gleitkomma 3,0000000000000004 und wuerde sonst 4.
  const scaled = Math.ceil(factor * count - 1e-9);
  const min = Math.max(0, Math.min(minRows, scaled));
  return { min, fromRef: true, note: `Bezug ${count} ${ref.label} × ${factor}` };
}

/**
 * Volumen-Urteil am Zaehltag. Ohne Bezug (`eff.note` leer) dieselben Texte wie
 * vor dem 06.12.2026.
 * @param {{where: string, n: number, eff: {min: number, note?: string}, lag: number, extra?: string}} o
 * @returns {{status: 'ok'|'broken', detail: string}}
 */
export function dayVolumeVerdict({ where, n, eff, lag, extra = '' }) {
  if (n < eff.min) {
    return { status: 'broken', detail: `${where}: nur ${n} Rows, erwartet mindestens ${eff.min}${eff.note ? ` (${eff.note})` : ''}${extra}` };
  }
  return { status: 'ok', detail: `${where}: ${n} Rows (min ${eff.min}${eff.note ? `, ${eff.note}` : ''}, Lag ${lag}d)${extra}` };
}

/**
 * Frische aussetzen? Nur wenn die Rangliste des laufenden Sets nach dem
 * neuesten Marktwert-Tag gelaufen ist und dabei keinen einzigen
 * Diamant-II+-Spieler gelistet hat — dann gab es nichts zu bewerten. Fehlt die
 * Rangliste ganz, bleibt die Frische scharf: sonst schwiege der Vertrag genau
 * dann, wenn beide Dienste stehen.
 * @param {null | {error: string} | {latest: string, set: number, days: number, d2plus: number}} q
 * @returns {{paused: boolean, note: string}}
 */
export function freshnessPause(q) {
  if (!q || q.error) return { paused: false, note: q?.error ? `Rangliste nicht messbar: ${q.error}` : '' };
  if (!(Number(q.days) > 0)) return { paused: false, note: `seit ${q.latest} keine Rangliste von Set ${q.set}` };
  if (Number(q.d2plus) > 0) {
    return { paused: false, note: `seit ${q.latest} ${q.d2plus} Diamant-II+-Eintraege in der Rangliste (Set ${q.set})` };
  }
  return {
    paused: true,
    note: `Frische ausgesetzt: seit ${q.latest} ${q.days} Ranglisten-Tag(e) von Set ${q.set} ohne Diamant-II+-Spieler`,
  };
}

/**
 * Regionen, die die Abdeckung auslaesst: die Rangliste des laufenden Sets hat
 * fuer sie Zeilen, aber an keinem der gemessenen Tage `minPlayers`
 * Diamant-II+-Spieler. Eine Region ganz ohne Ranglisten-Zeilen wird normal
 * geprueft (nicht still ausgenommen) — dann ist die Rangliste das Problem.
 * Reine Funktion.
 * @param {string[]} groups
 * @param {{region: string, day?: string, n: number, d2p: number}[]} rows je Region und Tag
 * @returns {{group: string, max: number}[]} ausgenommene Regionen mit Tageshoechstwert
 */
export function coverageExemptions(groups, rows, minPlayers) {
  const by = new Map();
  for (const x of rows || []) {
    const g = String(x.region);
    const cur = by.get(g) ?? { n: 0, max: 0 };
    cur.n += Number(x.n) || 0;
    cur.max = Math.max(cur.max, Number(x.d2p) || 0);
    by.set(g, cur);
  }
  const out = [];
  for (const g of groups) {
    const s = by.get(g);
    if (!s || s.n === 0) continue;
    if (s.max < minPlayers) out.push({ group: g, max: s.max });
  }
  return out;
}

/**
 * Fehlertext bleibt im Journal: `detail` roter Vertraege geht als Grund in
 * oeffentliche Aufgaben (contracts-alert.mjs, redactReport), und err.message
 * kann Host/Port enthalten.
 */
function refFailed(err) {
  console.error(`[contracts] Bezug fuer minRowsRef nicht messbar: ${err.message}`);
  return { error: 'Bezug nicht messbar (Fehler im Journal)' };
}

/** Grund, warum der Bezug hier nicht messbar ist, sonst null. */
function refUnavailable() {
  if (!isOnBox()) return 'Bezug nur auf der Box messbar';
  if (readCurrentSet() == null) return 'public/tft-set.json ohne Set-Nummer';
  return null;
}

/** Diamant-II+-Bedingung fuer tft_ladder_daily, aus derselben Quelle wie der Treiber. */
async function ladderD2PlusSql() {
  const { diamond2PlusSql } = await import('../tft-marketvalue.mjs');
  return diamond2PlusSql('tier', 'rank');
}

/** Bezug am Zaehltag: Diamant-II+-Spieler der Rangliste des laufenden Sets an `day`. */
export async function measureLadderRefOnDay(day) {
  const why = refUnavailable();
  if (why) return { error: why };
  const set = readCurrentSet();
  try {
    const pool = await hetznerPool();
    const q = await pool.query(
      `select count(*)::int as n, count(*) filter (where ${await ladderD2PlusSql()})::int as d2p
         from tft_ladder_daily where set_number = $1 and day = $2::date`,
      [set, day],
    );
    const { n, d2p } = q.rows[0];
    if (!n) return { missing: `Rangliste fehlt fuer ${day} (Set ${set})` };
    return { count: d2p, label: `Diamant-II+-Spieler in der Rangliste ${day} (Set ${set})` };
  } catch (err) {
    return refFailed(err);
  }
}

/** Ranglisten-Tage des laufenden Sets NACH `latest` und ihre Diamant-II+-Eintraege. */
export async function measureLadderSince(latest) {
  const why = refUnavailable();
  if (why) return { error: why };
  const set = readCurrentSet();
  try {
    const pool = await hetznerPool();
    const q = await pool.query(
      `select count(distinct day)::int as days, count(*) filter (where ${await ladderD2PlusSql()})::int as d2p
         from tft_ladder_daily where set_number = $1 and day > $2::date`,
      [set, latest],
    );
    return { latest, set, days: q.rows[0].days, d2plus: q.rows[0].d2p };
  } catch (err) {
    return refFailed(err);
  }
}

/** Diamant-II+-Spieler je Region und Tag (laufendes Set) fuer die Abdeckungs-Ausnahme. */
export async function measureLadderByRegion(days) {
  const why = refUnavailable();
  if (why) return { error: why };
  const set = readCurrentSet();
  try {
    const pool = await hetznerPool();
    const q = await pool.query(
      `select region, day::text as day, count(*)::int as n,
              count(*) filter (where ${await ladderD2PlusSql()})::int as d2p
         from tft_ladder_daily where set_number = $1 and day = any($2::date[])
        group by region, day`,
      [set, days],
    );
    return { set, rows: q.rows };
  } catch (err) {
    return refFailed(err);
  }
}

/**
 * Bezug im Fenster: bewertete Marktwert-Zeilen des laufenden Sets, angelegt seit
 * `since` — dasselbe rollierende Fenster wie die gezaehlten Zeilen. Die
 * snapshot_date-Grenze ist nur fuer den Index da: eine Zeile entsteht hoechstens
 * einen Tag nach ihrem snapshot_date (gemessen 06.12.2026 seit 01.10., Maximum 1).
 * Gemessen: die letzten 2 Tage von Set 18 = 219.016 Zeilen in 4,6 s.
 */
export async function measureMarketvalueRatedSince(since, windowDays) {
  const why = refUnavailable();
  if (why) return { error: why };
  const set = readCurrentSet();
  try {
    const pool = await hetznerPool();
    const q = await pool.query(
      `select count(*)::int as c from tft_player_marketvalue_snapshots
        where rated and set_number = $1 and created_at >= $2::timestamptz
          and snapshot_date >= (($2::timestamptz at time zone 'UTC')::date - 2)`,
      [set, since],
    );
    return { count: q.rows[0].c, label: `bewertete Marktwerte in ${windowDays}d (Set ${set})` };
  } catch (err) {
    return refFailed(err);
  }
}
