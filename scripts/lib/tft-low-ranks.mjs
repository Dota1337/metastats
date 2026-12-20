// Eisen bis Platin einmal je Set erfassen, kurz vor dem Set-Ende (User 02.12.2026).
// Ab Smaragd sammelt collect-tft-ladder.mjs taeglich; darunter waeren das jeden
// Tag Millionen Zeilen — fuer den Endrang reicht ein Lauf vor dem Reset.
//
// Ausloeser ist Riots Terminplan (tft-set.json patchStarts): der Start von <Set+1>.1.
//   A  zwei Tage davor  (Sicherung, falls Riot frueher zuruecksetzt)
//   B  am Starttag      (gilt als Endstand; Riot setzt die Regionen erst im Lauf des
//                        Tages bis zum naechsten Vormittag zurueck, Set 18: ab 20 Uhr UTC)
// Verschiebt Riot den Termin, gilt der neue (Laeufe haengen am Datum).

export const LOW_TIERS = ['PLATINUM', 'GOLD', 'SILVER', 'BRONZE', 'IRON'];
const DIVISIONS = ['I', 'II', 'III', 'IV'];
/** Erst Set-Wechsel ab hier: der Reset davor (LAN hing hinterher) lief ohne diese Erfassung. */
export const LOW_SINCE = '2026-12-03';
/** Ein B-Lauf muss so lange vor dem Reset fertig sein: der 15-Minuten-Sammler bemerkt ihn erst spaeter. */
export const LOW_MARGIN_MIN = 30;
/** So viele Tage nach dem Termin wird ein fehlender B-Lauf noch nachgeholt. */
export const LATE_DAYS = 3;
/** B gilt als Endstand, wenn er hoechstens so lange vor dem Reset begann. */
export const LOW_FRESH_HOURS = 96;
const PAGE_GUARD = 10_000;

const dayMs = (d) => Date.parse(`${d}T00:00:00Z`);

/** Start des Sets nach `set` laut Terminplan ('YYYY-MM-DD') oder null. */
export function nextSetStart(patchStarts, set) {
  const hit = (patchStarts ?? []).find(p => Number(p.set) === Number(set) + 1 && p.patch === `${Number(set) + 1}.1`);
  return hit?.from_day ?? null;
}

/**
 * Was ist heute fuer eine Region zu tun?
 * @param {{ set: number|null, lowRun: object|null, patchStarts: object[], today: string }} o
 *   set: offenes Set der Region (null = keins/Verdacht); lowRun: tft_set_region_state.low_run
 * @returns {{ phase: 'A'|'B'|null, start: string|null, reason: string }}
 */
export function lowPhase({ set, lowRun, patchStarts, today }) {
  if (set == null) return { phase: null, start: null, reason: 'kein offenes Set' };
  const start = nextSetStart(patchStarts, set);
  if (!start || start < LOW_SINCE) return { phase: null, start: null, reason: `kein Termin fuer Set ${Number(set) + 1}` };
  const days = Math.round((dayMs(start) - dayMs(today)) / 86_400_000);
  const same = lowRun && lowRun.start === start && lowRun.complete;
  if (days >= 1 && days <= 2) {
    return same ? { phase: null, start, reason: 'A schon erfasst' } : { phase: 'A', start, reason: `${days} Tage vor dem Start` };
  }
  if (days <= 0 && days >= -LATE_DAYS) {
    return same && lowRun.phase === 'B' ? { phase: null, start, reason: 'B schon erfasst' } : { phase: 'B', start, reason: 'Starttag' };
  }
  return { phase: null, start, reason: days > 0 ? `noch ${days} Tage` : 'Termin vorbei' };
}

/** Gilt der Lauf als Endstand des Sets? (markEnd in tft-set-close.mjs) */
export function lowRunIsEnd(lowRun, endedAt) {
  if (!lowRun?.complete || lowRun.phase !== 'B' || !lowRun.at || !lowRun.done_at || !endedAt) return false;
  const ended = new Date(endedAt).getTime();
  return ended - Date.parse(lowRun.at) <= LOW_FRESH_HOURS * 3_600_000
    && ended - Date.parse(lowRun.done_at) >= LOW_MARGIN_MIN * 60_000;
}

/**
 * Alle Eintraege einer Region (tiers, Standard Eisen–Platin), gebuendelt an onBatch (nie alles im Speicher).
 * onBatch darf false liefern: dann wird abgebrochen (Reset erkannt).
 * parallel: so viele Divisionen gleichzeitig (die Seiten einer Division nacheinander).
 *
 * Riots Seiten ueberlappen: an jeder Seitengrenze kommen 5–12 Spieler doppelt (20.12.2026,
 * 4 Divisionen: 2,4–2,5 %, immer auf der Nachbarseite). Sie zaehlen einmal.
 * @returns {Promise<{ players: number, calls: number, incomplete: string[], stopped: boolean }>}
 */
export async function fetchLowEntries(region, fetchJson, onBatch, { tiers = LOW_TIERS, log = () => {}, batch = 4000, retries = 3, parallel = 1, sleep = (ms) => new Promise(r => setTimeout(r, ms)) } = {}) {
  const incomplete = [];
  let players = 0;
  let calls = 0;
  let buf = [];
  let stopped = false;
  const flush = async () => {
    if (!buf.length) return true;
    const part = buf;
    buf = [];
    players += part.length;
    return (await onBatch(part)) !== false;
  };
  const division = async (tier, div) => {
    let complete = false;
    let before = new Set();
    for (let page = 1; page <= PAGE_GUARD; page++) {
      const at = new Date();
      let data;
      for (let i = 0; ; i++) {
        try {
          calls++;
          data = await fetchJson(`https://${region}.api.riotgames.com/tft/league/v1/entries/${tier}/${div}?page=${page}`);
          break;
        } catch (err) {
          if (i + 1 >= retries) { log(`[${region}] ${tier} ${div} Seite ${page}: ${err.message}`); data = null; break; }
          await sleep(5000 * (i + 1));
        }
      }
      if (stopped) return;
      if (!Array.isArray(data)) break;
      if (data.length === 0) { complete = true; break; }
      const here = new Set();
      for (const e of data) {
        if (!e?.puuid || here.has(e.puuid)) continue;
        here.add(e.puuid);
        if (before.has(e.puuid)) continue;
        buf.push({
          puuid: e.puuid, tier: String(e.tier || tier).toUpperCase(), rank: e.rank || div, lp: Number(e.leaguePoints ?? 0),
          games: Number(e.wins ?? 0) + Number(e.losses ?? 0), at,
        });
      }
      before = here;
      if (buf.length >= batch && !(await flush())) { stopped = true; return; }
    }
    if (!complete) incomplete.push(`${tier}_${div}`);
  };
  const queue = tiers.flatMap(t => DIVISIONS.map(d => [t, d]));
  await Promise.all(Array.from({ length: parallel }, async () => {
    for (let d = queue.shift(); d && !stopped; d = queue.shift()) await division(d[0], d[1]);
  }));
  if (stopped) return { players, calls, incomplete, stopped: true };
  const ok = await flush();
  return { players, calls, incomplete, stopped: !ok };
}
