// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Pruefart lol-patch-shift.
// Importiert nie contracts.mjs (kein Ring).

import { isOnBox, readCurrentSet, readSetMeta, shiftDay } from './core.mjs';
import { hetznerPool } from './pg.mjs';

// ---------------------------------------------------------------- LoL-Verschiebung

/**
 * Vertrag lol-patch-shift: ging der LoL-Patch, der zum TFT-Patch gehoert,
 * an demselben Fenstertag live, den der Terminplan fuer TFT nennt? TFT und LoL
 * patchen gemeinsam; zeigen die EUW-Ranglistenspiele der Box den LoL-Patch
 * einen Tag frueher oder spaeter in der Mehrheit, stimmt vermutlich der
 * Terminplan nicht — dann waeren alle Patch-Namen ab dort verschoben.
 *
 * Nur Warnung: die LoL-Stichprobe ist klein und schwankt (seit 20.09. deutlich
 * weniger Spiele). Ein Tag unter `minMatchesPerDay` gilt als unvollstaendig,
 * dann ist das Ergebnis "unbekannt", nicht gruen. Mehrheit statt erstem
 * Auftauchen: einzelne Spiele am Rand des Fensters sollen nichts ausloesen.
 */
const LOL_PATCH_SQL = `select ((game_creation at time zone 'UTC') - interval '5 hours')::date::text as day,
       patch_major || '.' || patch_minor as patch,
       count(distinct match_id)::int as matches
  from lol_match_participant_raw
 where region = $1 and queue_id = $2
   and game_creation >= ($3::date + interval '5 hours') at time zone 'UTC'
   and game_creation < ($4::date + interval '5 hours') at time zone 'UTC'
 group by 1, 2`;

/**
 * Reine Auswertung eines Patchstarts (ohne DB, testbar).
 * start: { patch, from_day }, lol: LoL-Patch (z.B. '16.19'),
 * rows: [{ day, patch, matches }] fuer Vortag bis lastDay.
 * Gibt { state: 'ok'|'warn'|'unknown', text } zurueck.
 */
export function evaluateLolPatchShift({ start, lol, rows, lastDay, minMatchesPerDay = 300, minShare = 0.5 }) {
  const byDay = new Map();
  for (const x of rows) {
    const d = String(x.day).slice(0, 10);
    const e = byDay.get(d) ?? { total: 0, hit: 0 };
    const m = Number(x.matches) || 0;
    e.total += m;
    if (String(x.patch) === lol) e.hit += m;
    byDay.set(d, e);
  }
  const info = (d) => {
    const e = byDay.get(d) ?? { total: 0, hit: 0 };
    return { ...e, complete: e.total >= minMatchesPerDay, share: e.total ? e.hit / e.total : 0 };
  };
  const pct = (s) => `${Math.round(s * 100)} %`;
  const label = `${start.patch} (LoL ${lol})`;
  const goLive = start.from_day;
  const prev = shiftDay(goLive, -1);

  const p = info(prev);
  if (!p.complete) return { state: 'unknown', text: `${label}: Vortag ${prev} unvollstaendig (${p.total} Spiele)` };
  if (p.share >= minShare) {
    return { state: 'warn', text: `${label}: LoL-Patch schon am ${prev} in der Mehrheit (${pct(p.share)}), TFT-Go-live laut Terminplan erst ${goLive}` };
  }
  const g = info(goLive);
  if (!g.complete) return { state: 'unknown', text: `${label}: Go-live-Tag ${goLive} unvollstaendig (${g.total} Spiele)` };
  if (g.share >= minShare) return { state: 'ok', text: `${label}: ab ${goLive} in der Mehrheit (${pct(g.share)}), wie im Terminplan` };
  for (let d = shiftDay(goLive, 1); d <= lastDay; d = shiftDay(d, 1)) {
    const x = info(d);
    if (x.complete && x.share >= minShare) {
      return { state: 'warn', text: `${label}: erst am ${d} in der Mehrheit (${pct(x.share)}), TFT-Go-live laut Terminplan ${goLive} (dort ${pct(g.share)})` };
    }
  }
  return { state: 'warn', text: `${label}: am TFT-Go-live ${goLive} nur ${pct(g.share)}, bis ${lastDay} keine Mehrheit` };
}

/** Mehrere Patchstarts zu einem Vertragsergebnis. */
export function combineLolPatchShift(parts) {
  const warn = parts.filter((x) => x.state === 'warn');
  if (warn.length) return { status: 'warn', detail: warn.map((x) => x.text).join('; ') };
  const text = parts.map((x) => x.text).join('; ');
  if (parts.some((x) => x.state === 'ok')) return { status: 'ok', detail: text };
  return { status: 'skipped', detail: `keine Daten — ${text}` };
}

export async function checkLolPatchShift(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box pruefbar');
  const meta = readSetMeta();
  const set = readCurrentSet();
  if (!meta || set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
  const [{ startsFor, lolPatchFor, addDays }, { currentWindowDay }] = await Promise.all([
    import('../tft-patch-day.mjs'), import('../tft-crawl-window.mjs'),
  ]);

  // Nur abgeschlossene Fenstertage. 10 Tage reichen fuer die Entscheidung
  // (spaetestens Go-live + 3) mit Puffer fuer ausgefallene Laeufe, ohne dass zwei
  // Patchstarts (Abstand 14 Tage) gleichzeitig im Fenster liegen — sonst
  // verdeckte eine offene Warnung die naechste mit demselben Grundmuster.
  const lookback = c.lookbackDays ?? 10;
  const cwd = currentWindowDay(new Date());
  const lastDone = addDays(cwd, -1);
  const earliest = addDays(cwd, -lookback);
  const starts = [...startsFor(meta, set), ...startsFor(meta, set + 1)]
    .filter((s) => s.from_day >= earliest && s.from_day <= lastDone);
  if (!starts.length) return r('ok', `kein TFT-Patchstart zwischen ${earliest} und ${lastDone} — nichts zu vergleichen`);

  const pool = await hetznerPool();
  const parts = [];
  for (const s of starts) {
    const lol = lolPatchFor(s.patch);
    if (!lol) { parts.push({ state: 'unknown', text: `${s.patch}: kein LoL-Gegenstueck bekannt` }); continue; }
    const plus3 = addDays(s.from_day, 3);
    const lastDay = plus3 < lastDone ? plus3 : lastDone;
    const q = await pool.query(LOL_PATCH_SQL, [c.region ?? 'euw1', c.queueId ?? 420, addDays(s.from_day, -1), addDays(lastDay, 1)]);
    parts.push(evaluateLolPatchShift({
      start: s, lol, rows: q.rows, lastDay,
      minMatchesPerDay: c.minMatchesPerDay ?? 300, minShare: c.minShare ?? 0.5,
    }));
  }
  const res = combineLolPatchShift(parts);
  return r(res.status, res.detail);
}
