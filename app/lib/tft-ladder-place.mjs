// Platz eines TFT-Spielers in der Rangliste seiner Region (Spielerkopf).
// Ohne Importe: Box (Sammler) und Vercel (/api/tft/summoner) teilen die Datei.
//
// Gespeichert werden keine Spieler, nur Zaehlwerte (Tabelle tft_ladder_counts,
// Migration 0137), je Region in drei Teilen, weil sie verschieden oft kommen:
//   apex  Challenger–Master    alle 15 min  scripts/collect-tft-apex.mjs
//   high  Diamant–Smaragd      alle 8 h     scripts/collect-tft-low.mjs --count
//   low   Platin–Eisen         alle 8 h     scripts/collect-tft-low.mjs --count
// Reihenfolge Stufe → Division → LP wie /api/tft/leaderboard. Bei gleichen LP
// bekommen alle denselben Platz; die Rangliste zaehlt dort einfach weiter.

const DIVISIONS = ['I', 'II', 'III', 'IV'];
const APEX = ['CHALLENGER', 'GRANDMASTER', 'MASTER'];
const withDivisions = (tiers) => tiers.flatMap(t => DIVISIONS.map(d => `${t}_${d}`));

/** Stufen je Teil, von oben nach unten. @type {Record<string, string[]>} */
export const LADDER_PARTS = {
  apex: APEX,
  high: withDivisions(['DIAMOND', 'EMERALD']),
  low: withDivisions(['PLATINUM', 'GOLD', 'SILVER', 'BRONZE', 'IRON']),
};
export const PART_ORDER = ['apex', 'high', 'low'];

/** Aelter gilt ein Teil nicht mehr: lieber kein Platz als ein falscher.
 *  apex kommt alle 15 min, die anderen alle 8 h (ein Ausfall ist erlaubt).
 *  @type {Record<string, number>} */
export const PART_MAX_AGE_MS = { apex: 6 * 3_600_000, high: 20 * 3_600_000, low: 20 * 3_600_000 };

/** So lange nach dem Start des Sets gibt es unter Master keinen Platz und keine Gesamtzahl: die
 *  Rangliste fuellt sich schneller, als gezaehlt wird. EUW ab Smaragd im Dezember 2026: am 10.12.
 *  +27 % in einem Tag, am 14.12. +18 %, am 20.12. +10 %. Am ersten Tag waere jeder Platz falsch. */
export const LADDER_FILLING_MS = 10 * 24 * 3_600_000;

/** 'EMERALD_I' bzw. 'MASTER'; null, wenn der Rang keine Stufe ergibt.
 *  @param {string|null|undefined} tier @param {string|null|undefined} rank */
export function ladderStep(tier, rank) {
  const t = String(tier ?? '').toUpperCase();
  if (APEX.includes(t)) return t;
  const step = `${t}_${String(rank ?? '').toUpperCase()}`;
  return LADDER_PARTS.high.includes(step) || LADDER_PARTS.low.includes(step) ? step : null;
}

/** Zaehlt Eintraege ({tier, rank, lp}) fortlaufend; behaelt keine Spieler.
 *  @param {string} part */
export function createLadderCounter(part) {
  const steps = new Map(LADDER_PARTS[part].map(s => [s, new Map()]));
  return {
    /** @param {{ tier?: string|null, rank?: string|null, lp?: number|null }} e */
    add(e) {
      const lps = steps.get(ladderStep(e?.tier, e?.rank) ?? '');
      const lp = Number(e?.lp ?? NaN);
      if (!lps || !Number.isFinite(lp)) return false;
      lps.set(lp, (lps.get(lp) ?? 0) + 1);
      return true;
    },
    /**
     * counts: Stufe → { a: Spieler in hoeheren Stufen dieses Teils, n: Spieler der
     * Stufe, lp: [[LP, Spieler der Stufe mit mehr LP], …] absteigend }.
     */
    result() {
      /** @type {Record<string, {a: number, n: number, lp: number[][]}>} */
      const counts = {};
      let players = 0;
      for (const [step, lps] of steps) {
        let n = 0;
        const lp = [...lps].sort((x, y) => y[0] - x[0]).map(([v, c]) => { const row = [v, n]; n += c; return row; });
        counts[step] = { a: players, n, lp };
        players += n;
      }
      return { players, counts };
    },
  };
}

/** Spieler der Stufe mit mehr LP. @param {{n: number, lp: number[][]}} step @param {number} lp */
function aboveInStep(step, lp) {
  const hit = step.lp.find(([v]) => v <= lp);
  return hit ? hit[1] : step.n;
}

/**
 * Platz und Zahl aller Spieler mit Rang.
 * @param {{ parts: Array<{part: string, set_number: number, players: number, counted_at: string,
 *   step: {a: number, n: number, lp: number[][]} | null}>, tier?: string|null,
 *   rank?: string|null, lp?: number|null, setNumber: number, setStartMs: number|null, now?: number }} o
 *   parts: Zeilen der Region; step = counts der Stufe des Spielers (nur in seinem Teil gesetzt)
 *   setStartMs: Beginn des Sets in dieser Region; null = unbekannt, gilt wie gerade begonnen
 * @returns {{ place: number, total: number|null } | null}
 *   null = kein Rang oder ein noetiger Teil fehlt; total null = Summe unbekannt.
 */
export function placeOf({ parts, tier, rank, lp, setNumber, setStartMs, now = Date.now() }) {
  const key = ladderStep(tier, rank);
  if (!key) return null;
  const filling = setStartMs === null || now - setStartMs < LADDER_FILLING_MS;
  if (filling && !APEX.includes(key)) return null;
  const fresh = new Map();
  for (const p of parts) {
    const age = now - Date.parse(p.counted_at);
    if (Number(p.set_number) === Number(setNumber) && age <= PART_MAX_AGE_MS[p.part]) fresh.set(p.part, p);
  }
  const own = PART_ORDER.find(p => LADDER_PARTS[p].includes(key));
  let above = 0;
  for (const part of PART_ORDER) {
    const row = fresh.get(part);
    if (!row) return null;
    if (part !== own) { above += Number(row.players); continue; }
    if (!row.step) return null;
    above += row.step.a + aboveInStep(row.step, Number(lp ?? 0));
    break;
  }
  const complete = !filling && PART_ORDER.every(p => fresh.has(p));
  const total = complete ? PART_ORDER.reduce((sum, p) => sum + Number(fresh.get(p).players), 0) : null;
  // Wer gerade erst seinen ersten Rang hat, fehlt in der Zaehlung noch.
  return { place: above + 1, total: total === null ? null : Math.max(total, above + 1) };
}

/** Anteil „Top x %", nie 0: unter 0,1 % zwei, unter 10 % eine Nachkommastelle.
 *  @param {number} place @param {number} total */
export function topPercent(place, total) {
  const pct = (place / total) * 100;
  const digits = pct < 0.1 ? 2 : pct < 10 ? 1 : 0;
  return Math.min(100, Math.max(0.01, Number(pct.toFixed(digits))));
}
