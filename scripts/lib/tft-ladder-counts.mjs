// Zaehlwerte der TFT-Rangliste nach Supabase (tft_ladder_counts, Migration 0137).
// Form und Rechnung: app/lib/tft-ladder-place.mjs. Geschrieben von drei Laeufen:
// collect-tft-apex (apex), collect-tft-ladder (high), collect-tft-low --count (low).
//
// Ein Teil wird nur ersetzt, wenn er vollstaendig geladen wurde — sonst bleibt der
// letzte gute Stand stehen und verfaellt nach PART_MAX_AGE_MS.
// Schalter: LADDER_COUNTS=0 (nichts schreiben; die Seite zeigt dann keinen Platz).

import { createLadderCounter } from '../../app/lib/tft-ladder-place.mjs';

/**
 * @param {{ region: string, set: number, part: 'apex'|'high'|'low', at: Date,
 *   counter: ReturnType<typeof createLadderCounter>, capped?: boolean }} o
 */
export function ladderCountsRow({ region, set, part, at, counter, capped = false }) {
  return { set_number: Number(set), region, part, ...counter.result(), capped, counted_at: at.toISOString() };
}

/** Zaehlt fertige Eintraege auf einmal. @param {string} part @param {Iterable<object>} entries */
export function countEntries(part, entries) {
  const counter = createLadderCounter(part);
  for (const e of entries) counter.add(e);
  return counter;
}

/**
 * Schreibt Zeilen, wiederholt bei Fehlern. Wirft erst nach dem letzten Versuch.
 * @param {object[]} rows
 * @returns {Promise<number>} geschriebene Zeilen; 0 ohne Zeilen oder bei LADDER_COUNTS=0
 */
export async function saveLadderCounts(rows, {
  env = process.env, fetchImpl = fetch, retries = 3, sleep = (ms) => new Promise(r => setTimeout(r, ms)),
} = {}) {
  if (!rows.length || env.LADDER_COUNTS === '0') return 0;
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase-Zugang fehlt');
  for (let i = 1; ; i++) {
    try {
      const res = await fetchImpl(`${url}/rest/v1/tft_ladder_counts?on_conflict=set_number,region,part`, {
        method: 'POST',
        headers: {
          apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(rows),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 120)}`);
      return rows.length;
    } catch (err) {
      if (i >= retries) throw err;
      await sleep(5000 * i);
    }
  }
}
