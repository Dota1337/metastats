// Vertraege rund um abgeschlossene Sets (Migration 0126/0128) — Auswertung ohne
// Datenbank, damit der Test ohne auskommt. Aufruf aus scripts/lib/contracts/set-abschluss.mjs
// (type "set-abschluss", Feld "check").
//
//   sperre        Ausloeser in beiden Datenbanken da und an, Funktionen gleich,
//                 keine neuen Abweisungen
//   zustand       kein Verdacht/Abschluss haengt, offene Regionen werden gelesen
//   unveraendert  Pruefsumme abgeschlossener Regionen wie beim Schliessen
//   eisen-platin  Termin des naechsten Sets bekannt, Erfassung am Starttag komplett

import { LOW_SINCE, nextSetStart } from './tft-low-ranks.mjs';

/** Tabellen mit Sperre je Datenbank; '…#hist' = eigener Ausloeser fuer rank_history. */
export const LOCK_TABLES = {
  box: ['tft_player_set_rank', 'tft_player_marketvalue_snapshots', 'tft_player_season_stats', 'tft_ladder_daily'],
  supa: ['tft_player_set_rank', 'tft_player_marketvalue_snapshots', 'tft_player_marketvalue_peaks', 'tft_player_season_stats', 'tft_player_rank_history'],
};
export const DIGEST_TABLES = {
  box: ['tft_player_set_rank', 'tft_player_marketvalue_snapshots', 'tft_player_season_stats'],
  supa: ['tft_player_set_rank', 'tft_player_marketvalue_snapshots', 'tft_player_marketvalue_peaks', 'tft_player_season_stats'],
};
/** Muessen in beiden Datenbanken denselben Rumpf haben. */
export const LOCK_FUNCTIONS = ['tft_rank_score', 'tft_rank_beats', 'tft_set_closed', 'tft_set_rank_observe', 'tft_set_locked', 'tft_set_lock_note', 'tft_set_lock', 'tft_rank_history_lock', 'tft_set_digest'];

/** Abfrage je Datenbank: Ausloeser, Funktions-Pruefsummen, Abweisungen, Entsperrungen. */
export const LOCK_SQL = `
select
  (select coalesce(json_agg(json_build_object('t', c.relname, 'on', t.tgenabled in ('O', 'A'))), '[]')
     from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and t.tgname in ('tft_set_lock', 'tft_rank_history_lock')) as triggers,
  (select coalesce(json_object_agg(p.proname, md5(replace(p.prosrc, E'\\r', ''))), '{}')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any($1::text[])) as fns,
  (select case when is_called then last_value else 0 end from public.tft_set_lock_rejects)::int as rejects,
  (select count(*)::int from public.tft_set_unlock_log where at > now() - interval '8 days') as unlocks`;

export function evaluateLock({ box, supa, rejectsSeen = {} }) {
  const bad = [];
  for (const [name, got] of Object.entries({ box, supa })) {
    const on = new Set(got.triggers.filter(t => t.on).map(t => t.t));
    const missing = LOCK_TABLES[name].filter(t => !on.has(t));
    if (missing.length) bad.push(`${name}: Sperre fehlt auf ${missing.join(', ')}`);
    const fresh = Number(got.rejects) - Number(rejectsSeen[name] ?? 0);
    if (fresh > 0) bad.push(`${name}: ${fresh} Schreibversuche auf abgeschlossene Sets abgewiesen`);
  }
  const drift = LOCK_FUNCTIONS.filter(f => !box.fns[f] || box.fns[f] !== supa.fns[f]);
  if (drift.length) bad.push(`Funktionen ungleich: ${drift.join(', ')}`);
  return bad.length
    ? { ok: false, detail: bad.join('; ') }
    : { ok: true, detail: `Sperre in beiden Datenbanken an, 0 neue Abweisungen, Entsperrungen letzte 8 Tage: ${Number(box.unlocks) + Number(supa.unlocks)}` };
}

const H = 3_600_000;
export function evaluateStates(rows, now, regions) {
  const bad = [];
  const age = (v) => (v ? (now - new Date(v).getTime()) / H : Infinity);
  for (const region of regions) {
    const own = rows.filter(r => r.region === region);
    const live = own.filter(r => r.state === 'open' || r.state === 'reset_pending');
    if (live.length !== 1) { bad.push(`${region}: ${live.length} laufende Sets`); continue; }
    const r = live[0];
    if (age(r.last_run_at) > 1) bad.push(`${region}: seit ${r.last_run_at ? `${Math.round(age(r.last_run_at))} h` : 'nie'} keine vollstaendige Master-Liste`);
    if (r.state === 'reset_pending' && age(r.first_empty_at) > 24) bad.push(`${region}: Set ${r.set_number} seit ${Math.round(age(r.first_empty_at))} h im Verdacht`);
    if (r.last_run?.supaFrom && age(r.last_run.supaFrom) > 6) bad.push(`${region}: seit ${Math.round(age(r.last_run.supaFrom))} h nicht nach Supabase kopiert`);
  }
  for (const r of rows) {
    const limit = r.hold ? 21 * 24 : 4 * 24;
    if (['ended', 'closing'].includes(r.state) && age(r.ended_at) > limit) {
      bad.push(`Set ${r.set_number} ${r.region}: seit ${Math.round(age(r.ended_at) / 24)} Tagen beendet, nicht abgeschlossen${r.hold ? ' (angehalten)' : ''}`);
    }
  }
  if (bad.length) return { ok: false, detail: `${bad.slice(0, 5).join('; ')}${bad.length > 5 ? ` … +${bad.length - 5}` : ''}` };
  const n = (s) => rows.filter(r => r.state === s).length;
  return { ok: true, detail: `${n('open')} Regionen offen, ${n('reset_pending')} im Verdacht, ${n('ended') + n('closing')} warten, ${n('closed')} abgeschlossen` };
}

/** Ab diesem Set-Alter (Tage) muss der Start des naechsten Sets im Terminplan stehen. */
export const LOW_DATE_KNOWN_DAYS = 80;

export function evaluateLowRun(rows, patchStarts, now) {
  const bad = [];
  let next = null;
  for (const r of rows.filter(x => x.state === 'open')) {
    const own = (patchStarts ?? []).find(p => Number(p.set) === Number(r.set_number) && p.patch === `${r.set_number}.1`)?.from_day;
    const start = nextSetStart(patchStarts, r.set_number);
    const ageDays = own ? (now - Date.parse(`${own}T00:00:00Z`)) / 86_400_000 : 0;
    if (!start || start < LOW_SINCE) {
      if (!start && ageDays >= LOW_DATE_KNOWN_DAYS) bad.push(`${r.region}: kein Termin fuer Set ${Number(r.set_number) + 1}`);
      continue;
    }
    next = start;
    const due = Date.parse(`${start}T12:00:00Z`);
    if (now < due || now > due + 4 * 86_400_000) continue;
    const l = r.low_run;
    if (!(l?.complete && l.phase === 'B' && l.start === start)) bad.push(`${r.region}: Eisen–Platin nicht vollstaendig erfasst`);
  }
  if (bad.length) return { ok: false, detail: `${bad.slice(0, 5).join('; ')}${bad.length > 5 ? ` … +${bad.length - 5}` : ''}` };
  return { ok: true, detail: next ? `naechstes Set ab ${next}` : 'naechstes Set noch ohne Termin' };
}

/** Welche abgeschlossene Zeile ist heute dran? Eine je Tag, reihum. */
export function rowOfDay(rows, now) {
  const closed = rows.filter(r => r.state === 'closed' && r.digest)
    .sort((a, b) => Number(a.set_number) - Number(b.set_number) || (a.region < b.region ? -1 : 1));
  if (!closed.length) return null;
  return closed[Math.floor(new Date(now).getTime() / 86_400_000) % closed.length];
}

/**
 * Marktwert-Zeilen in Supabase: ganze Region nur zaehlen, Inhalt je Nacht EIN Tag
 * gegen die Box (die prueft die Region ganz). Die ganze Region zu lesen riss am
 * 02.12.2026 bei gedrosselter Supabase-Platte die Zeitgrenze (vn2: 1,2 Mio. Zeilen).
 * Beim Schliessen waren beide Seiten zeichengleich (Pruefsumme im Zustand).
 */
export const SNAP = 'tft_player_marketvalue_snapshots';
const SNAP_COLS = 'puuid, region, snapshot_date, tier, rank, lp, games_played, base_value, final_value, rated';
export const SNAP_COUNT_SQL = `select count(*)::int as n from ${SNAP} where set_number = $1 and region = $2`;
export const SNAP_DAYS_SQL = `select distinct snapshot_date::text as d from ${SNAP} where set_number = $1 and region = $2 order by 1`;
export const SNAP_DAY_SQL = `select count(*)::int as n,
  coalesce(sum(('x' || left(md5(jsonb_build_array(${SNAP_COLS})::text), 15))::bit(60)::bigint), 0)::text as h
  from ${SNAP} where set_number = $1 and region = $2 and snapshot_date = $3::date`;

/** Welcher Tag der Region ist heute dran? Jeder Besuch der Region ein anderer. */
export function sliceDay(days, closedCount, now) {
  if (!days.length) return null;
  const visit = Math.floor(Math.floor(new Date(now).getTime() / 86_400_000) / Math.max(1, closedCount));
  return days[visit % days.length];
}

/** @param got { box: {tabelle: {n,h}}, supa: {…}, slice?: {day, box: {n,h}, supa: {n,h}} } */
export function evaluateDigest(row, got) {
  const bad = [];
  for (const db of ['box', 'supa']) {
    for (const t of DIGEST_TABLES[db]) {
      const a = row.digest?.[db]?.[t];
      const b = got[db]?.[t];
      if (!a || !b) { bad.push(`${db}.${t}: keine Pruefsumme`); continue; }
      if (b.h === undefined) { if (Number(a.n) !== Number(b.n)) bad.push(`${db}.${t}: ${a.n} → ${b.n} Zeilen`); continue; }
      if (String(a.h) !== String(b.h) || Number(a.n) !== Number(b.n)) bad.push(`${db}.${t}: ${a.n} → ${b.n} Zeilen${Number(a.n) === Number(b.n) ? ' (Inhalt anders)' : ''}`);
    }
  }
  const sl = got.slice;
  if (sl && (sl.box.n !== sl.supa.n || sl.box.h !== sl.supa.h)) {
    bad.push(`supa.${SNAP} am ${sl.day}: Box ${sl.box.n}, Supabase ${sl.supa.n} Zeilen${sl.box.n === sl.supa.n ? ' (Inhalt anders)' : ''}`);
  }
  const where = `Set ${row.set_number} ${row.region}`;
  return bad.length
    ? { ok: false, detail: `${where} hat sich nach dem Abschluss geaendert: ${bad.join('; ')}` }
    : { ok: true, detail: `${where} unveraendert seit dem Abschluss${sl ? `, Supabase-Stichtag ${sl.day}` : ''}` };
}

/**
 * Marktwert-Rekorde vollstaendig (Vertrag marketvalue/rekorde, seit 10.12.2026).
 * Anlass: die Rekord-Rechnung scheiterte 08./09.12. sechsmal in Folge, und
 * niemand pruefte, ob jeder Spieler seinen Rekord hat.
 * Geprueft werden Regionen, in die noch Marktwerte geschrieben werden duerfen —
 * dieselbe Menge wie die Sperre (Migration 0128): in 'closing' und 'closed'
 * schreibt die Rekord-Rechnung bewusst nicht mehr.
 */
export const PEAK_CHECK_STATES = ['open', 'reset_pending', 'ended'];

/** Welche Paare (Set, Region) der Vertrag prueft, Set aus dem Zustand je Region. */
export function peakCheckTargets(rows) {
  return rows
    .filter(r => PEAK_CHECK_STATES.includes(r.state))
    .map(r => ({ set: Number(r.set_number), region: r.region }))
    .sort((a, b) => a.set - b.set || (a.region < b.region ? -1 : 1));
}

/**
 * @param results [{ set, region, players, missing, low }]
 * Rot ab dem ersten fehlenden oder zu niedrigen Rekord. Nur Zahlen im Text: er
 * landet in einer oeffentlichen GitHub-Aufgabe.
 */
export function evaluatePeakGaps(results, until) {
  const players = results.reduce((s, r) => s + r.players, 0);
  const bad = results.filter(r => r.missing + r.low > 0);
  if (!bad.length) {
    return { ok: true, detail: players
      ? `${players} Spieler in ${results.length} Regionen haben ihren Rekord (Marktwert-Tage bis ${until})`
      : `keine Spieler mit Rekord-Anspruch bis ${until} (${results.length} Regionen)` };
  }
  const parts = bad.map(r => `${r.region}/${r.set}: ${r.missing} fehlen, ${r.low} zu niedrig (von ${r.players})`);
  return {
    ok: false,
    detail: `${parts.slice(0, 6).join('; ')}${parts.length > 6 ? ` … +${parts.length - 6} Regionen` : ''} — Marktwert-Tage bis ${until}`,
  };
}
