/**
 * Kopie der Comp-Tagesdaten Supabase → Box-Datenbank (Schema supa_copy,
 * Migration 0133) und die Pruefungen, bevor die Vorabrechnung dort rechnet.
 * Plan + Verdicts: .claude/plan-current.md (11.12.2026).
 *
 * Warum: die Vorabrechnung der grossen Comp-Listen liess die Besucher-DB
 * (Supabase) siebenmal in sieben Tagen abstuerzen (05.–11.12.2026, jedes Mal
 * mitten in einer Liste ueber alle Regionen). Jetzt liest Supabase nur noch die
 * geaenderten Region×Tage aus und nimmt das fertige Ergebnis an; gerechnet wird
 * auf der Box mit wortgleichen Funktionen.
 *
 * Regeln (Reviewer 11.12.2026):
 *  - Kopiert wird je Region×Tag, immer ganz (alle Sets, Raenge, Patches, jede
 *    Zeile ungefiltert — Jedes Spiel zaehlt), nur wenn sich sein Fingerabdruck
 *    (tft_daily_crawl_meta + tft_daily_slice_meta) geaendert hat.
 *  - Nur unter der gemeinsamen Schreib-Sperre der Sammler (TFT_WRITE_LOCK) und
 *    nur, wenn sie frei ist; Fingerabdruck vor und nach dem Lesen gleich —
 *    sonst wird nichts als aktuell markiert.
 *  - Daten und Zustand in EINER Box-Transaktion, Zaehlprobe vor dem Commit.
 *  - Je Lauf ein paar Region×Tage gegen Summen auf Supabase nachpruefen: das
 *    faengt Nachzaehlen mit gleichem Katalog (recount-comp-day) und Hand-SQL,
 *    die den Fingerabdruck nicht aendern.
 * Alle Abfragen laufen ueber hineingegebene Verbindungen ({ query }) — testbar.
 */

import { tryAcquire, releaseLock } from './advisory-lock.mjs';

export const COPY_SCHEMA = 'supa_copy';
export const COPY_TABLE = `${COPY_SCHEMA}.tft_daily_comp_stats`;
export const STATE_TABLE = `${COPY_SCHEMA}.copy_state`;
/** Genau die Spalten, die get_tft_comp_stats_list_v2 (0103) und get_tft_comp_totals (0130) lesen, plus run_id. */
export const COPY_COLUMNS = Object.freeze([
  'region', 'bucket', 'patch', 'set_number', 'day', 'cluster_key',
  'games', 'sum_placement', 'top4', 'top1', 'sum_level', 'sum_last_round',
  'typical_units', 'carry_items', 'run_id',
]);
const JSONB_COLUMNS = new Set(['typical_units', 'carry_items']);
export const GUARD_FUNCTIONS = Object.freeze(['get_tft_comp_stats_list_v2', 'get_tft_comp_totals']);
/** Session-Sperre auf der Box: nie zwei Abgleiche zugleich (Doppelzeilen, logic-flow A3). */
export const BOX_LOCK_KEY = 'metastats-precompute-box-copy';
export const HEAL_PER_RUN = 15;
export const INSERT_BATCH = 400;
export const DEFAULT_WRITE_LOCK = '/run/lock/metastats-tft-write.lock';
export const META_TABLE = `${COPY_SCHEMA}.meta`;

/**
 * Sitzung der Box fuer Abgleich und Rechnen (logic-flow A4, perf 11.12.2026):
 * Fristen, keine haengende Transaktion, Zwischenergebnisse auf die grosse
 * Platte, Namen loesen auf die Kopie auf (in der Sitzung, nicht an der
 * Funktion — sonst kann Postgres die SQL-Funktion nicht einbetten).
 */
export function boxSessionSql({ statementMs }) {
  return [
    `set statement_timeout = ${Math.round(statementMs)}`,
    "set lock_timeout = '5s'",
    "set idle_in_transaction_session_timeout = '60s'",
    "set client_connection_check_interval = '10s'",
    "set temp_tablespaces = 'tft_cold'",
    `set search_path = ${COPY_SCHEMA}, pg_catalog`,
  ];
}

export async function getMeta(box, key) {
  const { rows } = await box.query(`select value from ${META_TABLE} where key = $1`, [key]);
  return rows[0]?.value ?? null;
}
export async function setMeta(box, key, value) {
  await box.query(`insert into ${META_TABLE} (key, value, updated_at) values ($1, $2, now())
    on conflict (key) do update set value = excluded.value, updated_at = now()`, [key, String(value)]);
}

/**
 * Funktionsrumpf zum Vergleichen: ohne \r, ohne reine Kommentarzeilen, ohne
 * Leerzeilen und Leerzeichen am Zeilenende. Supabase speichert die Ruempfe von
 * 0103 ohne Kommentarzeilen (gemessen 11.12.2026: sonst zeichengleich).
 */
export function normalizeFnBody(src) {
  return String(src ?? '').replace(/\r/g, '').split('\n')
    .map(l => l.replace(/\s+$/, ''))
    .filter(l => l.trim() !== '' && !/^\s*--/.test(l))
    .join('\n');
}

/** Abweichungen zwischen den Funktionen auf Supabase und ihren Zwillingen auf der Box. */
export function compareFunctions(supaRows, boxRows, names = GUARD_FUNCTIONS) {
  const bad = [];
  const pick = (rows, side) => {
    const m = new Map();
    for (const r of rows) {
      if (m.has(r.proname)) bad.push(`${r.proname}: mehrdeutig (${side})`);
      m.set(r.proname, r);
    }
    return m;
  };
  const s = pick(supaRows, 'Supabase');
  const b = pick(boxRows, 'Box');
  for (const n of names) {
    const x = s.get(n);
    const y = b.get(n);
    if (!x) { bad.push(`${n}: fehlt auf Supabase`); continue; }
    if (!y) { bad.push(`${n}: fehlt auf der Box`); continue; }
    for (const k of ['args', 'res', 'provolatile', 'lanname']) {
      if (String(x[k]) !== String(y[k])) bad.push(`${n}: ${k} ungleich`);
    }
    if (normalizeFnBody(x.prosrc) !== normalizeFnBody(y.prosrc)) bad.push(`${n}: Rumpf ungleich`);
  }
  return bad;
}

/** Abweichende Spaltentypen der kopierten Spalten (gleicher Rumpf ueber anders typisierter Tabelle ist nicht dasselbe). */
export function compareColumns(supaCols, boxCols, columns = COPY_COLUMNS) {
  const s = new Map(supaCols.map(r => [r.attname, r.typ]));
  const b = new Map(boxCols.map(r => [r.attname, r.typ]));
  const bad = [];
  for (const c of columns) {
    if (!s.has(c)) bad.push(`Spalte ${c}: fehlt auf Supabase`);
    else if (!b.has(c)) bad.push(`Spalte ${c}: fehlt auf der Box`);
    else if (s.get(c) !== b.get(c)) bad.push(`Spalte ${c}: ${s.get(c)} ≠ ${b.get(c)}`);
  }
  return bad;
}

export const regionDayKey = (region, day) => `${region}|${day}`;
export const splitKey = k => { const i = k.indexOf('|'); return [k.slice(0, i), k.slice(i + 1)]; };

/**
 * Was ist zu tun? supaFps: Map key→Fingerabdruck (Fenster [from, to]),
 * state: Map key→{ fp }. copy: neu oder geaendert (neueste Tage zuerst),
 * drop: im Zustand und im Fenster, aber auf Supabase nicht mehr vorhanden.
 * Zustand ausserhalb des Fensters bleibt unberuehrt.
 */
export function planSync({ supaFps, state, from, to, force = false }) {
  const copy = [...supaFps.entries()]
    .filter(([k, fp]) => force || state.get(k)?.fp !== fp)
    .map(([k]) => k)
    .sort((a, b) => {
      const [ra, da] = splitKey(a);
      const [rb, db] = splitKey(b);
      return db.localeCompare(da) || ra.localeCompare(rb);
    });
  const drop = [...state.keys()].filter(k => {
    const d = splitKey(k)[1];
    return d >= from && d <= to && !supaFps.has(k);
  });
  return { copy, drop };
}

/** Nachpruefen: aktuelle Region×Tage mit der aeltesten Pruefung zuerst. */
export function pickHeal(state, supaFps, { exclude = new Set(), limit = HEAL_PER_RUN } = {}) {
  return [...state.entries()]
    .filter(([k, st]) => supaFps.get(k) === st.fp && !exclude.has(k))
    .sort((a, b) => (a[1].verifiedMs ?? 0) - (b[1].verifiedMs ?? 0) || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([k]) => k);
}

/** Bereit? missing: nie bzw. nicht aktuell kopiert; staleOld: alte Kopie, weil gerade ein Sammler schrieb. */
export function readiness({ supaFps, state, busy = new Set() }) {
  const missing = [];
  const staleOld = [];
  for (const [k, fp] of supaFps) {
    const st = state.get(k);
    if (st && st.fp === fp) continue;
    if (st && busy.has(k)) staleOld.push(k);
    else missing.push(k);
  }
  return { missing, staleOld };
}

/** Zaehlprobe aus gelesenen Zeilen — dieselbe Form wie SUMS_SQL (alles als Text). */
export function rowsSums(rows) {
  let games = 0n;
  let sp = 0n;
  const runs = new Set();
  for (const r of rows) {
    games += BigInt(r.games);
    sp += BigInt(r.sum_placement);
    runs.add(r.run_id ?? '-');
  }
  // Byte-Ordnung wie collate "C" in SUMS_SQL (run_ids sind ASCII).
  return { n: String(rows.length), games: String(games), sp: String(sp), runs: [...runs].sort().join(',') };
}
export function normSums(r) {
  return { n: String(r?.n ?? '0'), games: String(r?.games ?? '0'), sp: String(r?.sp ?? '0'), runs: String(r?.runs ?? '') };
}
export const sumsEqual = (a, b) => a.n === b.n && a.games === b.games && a.sp === b.sp && a.runs === b.runs;
const fmtSums = s => `${s.n} Zeilen/${s.games} Spiele/${s.sp}`;

// --- SQL ---------------------------------------------------------------------

/** Fingerabdruck je Region×Tag ($1 von, $2 bis, $3 Region oder null). Epoch statt Text: unabhaengig von Zeitzone/Datumsstil. */
export const FP_SQL = `
with m as (
  select region, day, string_agg(concat_ws(':', bucket, set_number::text, coalesce(patch, ''),
           coalesce(extract(epoch from finished_at)::text, ''), coalesce(catalog_id::text, ''),
           coalesce(participants::text, ''), coalesce(matches_analyzed::text, '')), '|'
           order by bucket collate "C", set_number, patch collate "C") as fp
    from tft_daily_crawl_meta
   where day between $1::date and $2::date and ($3::text is null or region = $3::text)
   group by region, day
), s as (
  select region, day, string_agg(concat_ws(':', bucket, set_number::text, coalesce(patch, ''),
           coalesce(extract(epoch from slice_at)::text, ''), coalesce(run_id, ''),
           coalesce(participants::text, ''), coalesce(matches_analyzed::text, '')), '|'
           order by bucket collate "C", set_number, patch collate "C") as fp
    from tft_daily_slice_meta
   where day between $1::date and $2::date and ($3::text is null or region = $3::text)
   group by region, day
)
select coalesce(m.region, s.region) as region, coalesce(m.day, s.day)::text as day,
       coalesce(m.fp, '') || '#' || coalesce(s.fp, '') as fp
  from m full join s on s.region = m.region and s.day = m.day`;

export const ROWS_SQL = `select ${COPY_COLUMNS.map(c => (JSONB_COLUMNS.has(c) ? `${c}::text as ${c}` : c === 'day' ? 'day::text as day' : c)).join(', ')}
  from tft_daily_comp_stats where region = $1 and day = $2::date`;

const sumsSql = table => `select count(*)::text as n, coalesce(sum(games), 0)::text as games,
       coalesce(sum(sum_placement), 0)::text as sp,
       coalesce(string_agg(distinct coalesce(run_id, '-') collate "C", ',' order by coalesce(run_id, '-') collate "C"), '') as runs
  from ${table} where region = $1 and day = $2::date`;
export const SUPA_SUMS_SQL = sumsSql('tft_daily_comp_stats');
export const BOX_SUMS_SQL = sumsSql(COPY_TABLE);

export const STATE_SQL = `select region, day::text as day, fp, n::text as n, games::text as games, sp::text as sp, runs,
       (extract(epoch from verified_at) * 1000)::float8 as verified_ms
  from ${STATE_TABLE}`;
const UPSERT_STATE_SQL = `insert into ${STATE_TABLE} (region, day, fp, n, games, sp, runs, copied_at, verified_at)
  values ($1, $2::date, $3, $4::bigint, $5::bigint, $6::bigint, $7, now(), now())
  on conflict (region, day) do update set fp = excluded.fp, n = excluded.n, games = excluded.games, sp = excluded.sp,
    runs = excluded.runs, copied_at = now(), verified_at = now()`;

/** Mehrzeiliges INSERT fuer einen Block gelesener Zeilen (jsonb als Text, day als Text). */
export function insertSql(batch) {
  const values = [];
  const n = COPY_COLUMNS.length;
  const tuples = batch.map((r, i) => `(${COPY_COLUMNS.map((c, j) => {
    values.push(r[c] ?? null);
    const p = `$${i * n + j + 1}`;
    return JSONB_COLUMNS.has(c) ? `${p}::jsonb` : c === 'day' ? `${p}::date` : p;
  }).join(', ')})`);
  return { text: `insert into ${COPY_TABLE} (${COPY_COLUMNS.join(', ')}) values ${tuples.join(', ')}`, values };
}

export const FN_SQL = schema => `select p.proname, p.prosrc, pg_get_function_identity_arguments(p.oid) as args,
       pg_get_function_result(p.oid) as res, p.provolatile::text as provolatile, l.lanname
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
 where n.nspname = '${schema}' and p.proname = any($1::text[])`;
export const COLS_SQL = `select a.attname::text as attname, format_type(a.atttypid, a.atttypmod) as typ
  from pg_attribute a where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped`;

// --- Ablauf ------------------------------------------------------------------

/**
 * Ist die Kopie eingerichtet, und rechnen die Zwillinge wie Supabase?
 * installed false = Migration 0133 fehlt (dann bleibt alles wie vor dem Umbau).
 */
export async function checkBoxGuard({ supa, box }) {
  const { rows: [ns] } = await box.query(`select to_regclass('${COPY_TABLE}') is not null and to_regclass('${STATE_TABLE}') is not null as ok`);
  if (!ns?.ok) return { installed: false, problems: ['Schema supa_copy fehlt (Migration 0133)'] };
  const [sf, bf, sc, bc] = [
    await supa.query(FN_SQL('public'), [GUARD_FUNCTIONS]),
    await box.query(FN_SQL(COPY_SCHEMA), [GUARD_FUNCTIONS]),
    await supa.query(COLS_SQL, ['public.tft_daily_comp_stats']),
    await box.query(COLS_SQL, [COPY_TABLE]),
  ];
  return { installed: true, problems: [...compareFunctions(sf.rows, bf.rows), ...compareColumns(sc.rows, bc.rows)] };
}

/** Haelt die Box-Session die Abgleich-Sperre? (session-weit, faellt mit der Verbindung) */
export async function lockBox(box) {
  const { rows: [r] } = await box.query('select pg_try_advisory_lock(hashtext($1)) as ok', [BOX_LOCK_KEY]);
  return r?.ok === true;
}

async function readState(box) {
  const { rows } = await box.query(STATE_SQL);
  return new Map(rows.map(r => [regionDayKey(r.region, r.day), {
    fp: r.fp, sums: normSums(r), verifiedMs: Number(r.verified_ms) || 0,
  }]));
}

async function fpOne(supa, region, day) {
  const { rows } = await supa.query(FP_SQL, [day, day, region]);
  return rows[0]?.fp ?? null;
}

/** Ein Region×Tag: 'copied' | 'busy' (Sammler schreibt) | 'changed' (Fingerabdruck lief weg). */
export async function copyRegionDay({ supa, box, region, day, lockPath = DEFAULT_WRITE_LOCK, acquire = tryAcquire, release = releaseLock }) {
  if (!acquire(lockPath)) return { status: 'busy' };
  try {
    const fp1 = await fpOne(supa, region, day);
    const { rows } = await supa.query(ROWS_SQL, [region, day]);
    const fp2 = await fpOne(supa, region, day);
    if (fp1 == null || fp1 !== fp2) return { status: 'changed' };
    const sums = rowsSums(rows);
    await box.query('begin');
    try {
      await box.query(`delete from ${COPY_TABLE} where region = $1 and day = $2::date`, [region, day]);
      for (let i = 0; i < rows.length; i += INSERT_BATCH) {
        const { text, values } = insertSql(rows.slice(i, i + INSERT_BATCH));
        await box.query(text, values);
      }
      const got = normSums((await box.query(BOX_SUMS_SQL, [region, day])).rows[0]);
      if (!sumsEqual(got, sums)) throw new Error(`Zaehlprobe ${region} ${day}: Box ${fmtSums(got)} ≠ Supabase ${fmtSums(sums)}`);
      await box.query(UPSERT_STATE_SQL, [region, day, fp1, sums.n, sums.games, sums.sp, sums.runs]);
      await box.query('commit');
    } catch (e) {
      await box.query('rollback').catch(() => {});
      throw e;
    }
    return { status: 'copied', fp: fp1, sums };
  } finally {
    release(lockPath);
  }
}

/**
 * Abgleich fuer das Fenster [from, to]. Rueckgabe { ready, missing, staleOld,
 * copied, dropped, healChecked, healMismatch, busy, budgetSkipped, regionDays }.
 * ready = jeder Region×Tag des Fensters ist aktuell oder nur deshalb alt, weil
 * gerade ein Sammler schreibt (staleOld — dann rechnen, aber nicht bestaetigen).
 */
export async function syncBoxCopy({
  supa, box, from, to, lockPath = DEFAULT_WRITE_LOCK, budgetMs = Infinity, force = false, prune = true,
  healLimit = HEAL_PER_RUN, pauseMs = 0, now = Date.now, log = console.log, sleep = null,
  acquire = tryAcquire, release = releaseLock,
}) {
  const t0 = now();
  const supaFps = new Map((await supa.query(FP_SQL, [from, to, null])).rows
    .map(r => [regionDayKey(r.region, r.day), r.fp]));
  const state = await readState(box);
  const { copy, drop } = planSync({ supaFps, state, from, to, force });

  // Aufraeumen: Region×Tage, die es auf Supabase im Fenster nicht mehr gibt,
  // und (nur bei vollen Laeufen, prune) Tage vor dem Fenster. Neuere Tage
  // bleiben (ein Lauf mit --end darf die Kopie des Regel-Laufs nicht wegwerfen).
  await box.query('begin');
  try {
    if (drop.length) {
      const regions = drop.map(k => splitKey(k)[0]);
      const days = drop.map(k => splitKey(k)[1]);
      for (const t of [COPY_TABLE, STATE_TABLE]) {
        await box.query(`delete from ${t} where (region, day) in (select r, d from unnest($1::text[], $2::date[]) as u(r, d))`, [regions, days]);
      }
    }
    if (prune) for (const t of [COPY_TABLE, STATE_TABLE]) await box.query(`delete from ${t} where day < $1::date`, [from]);
    await box.query('commit');
  } catch (e) {
    await box.query('rollback').catch(() => {});
    throw e;
  }
  for (const k of drop) state.delete(k);
  if (prune) for (const k of [...state.keys()]) if (splitKey(k)[1] < from) state.delete(k);

  // Nachpruefen gegen Supabase-Summen.
  const heal = pickHeal(state, supaFps, { exclude: new Set(copy), limit: healLimit });
  let healMismatch = 0;
  for (const k of heal) {
    const [region, day] = splitKey(k);
    const s = normSums((await supa.query(SUPA_SUMS_SQL, [region, day])).rows[0]);
    if (sumsEqual(s, state.get(k).sums)) {
      await box.query(`update ${STATE_TABLE} set verified_at = now() where region = $1 and day = $2::date`, [region, day]);
    } else {
      healMismatch++;
      log(`[box-copy] ${region} ${day}: Supabase ${fmtSums(s)} ≠ Kopie ${fmtSums(state.get(k).sums)} — wird neu kopiert`);
      state.set(k, { ...state.get(k), fp: null });
      copy.push(k);
    }
  }

  const busy = new Set();
  let copied = 0;
  let budgetSkipped = 0;
  let changed = 0;
  for (const k of copy) {
    if (now() - t0 > budgetMs) { budgetSkipped++; continue; }
    const [region, day] = splitKey(k);
    if (pauseMs && sleep && copied + changed + busy.size > 0) await sleep(pauseMs);
    const r = await copyRegionDay({ supa, box, region, day, lockPath, acquire, release });
    if (r.status === 'copied') {
      copied++;
      state.set(k, { fp: r.fp, sums: r.sums, verifiedMs: now() });
      // Lief der Fingerabdruck seit dem Gesamt-Abruf weiter, gilt der neue.
      supaFps.set(k, r.fp);
    } else if (r.status === 'busy') {
      busy.add(k);
    } else {
      changed++;
      busy.add(k);
    }
  }
  const { missing, staleOld } = readiness({ supaFps, state, busy });
  return {
    ready: missing.length === 0, missing, staleOld, copied, dropped: drop.length, healChecked: heal.length,
    healMismatch, busy: busy.size, changed, budgetSkipped, regionDays: supaFps.size, ms: now() - t0,
  };
}
