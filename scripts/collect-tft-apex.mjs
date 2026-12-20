#!/usr/bin/env node
// Master, Grandmaster und Challenger aller Regionen, alle 15 Minuten.
//
// WOZU: Riot gibt keinen Hoechststand heraus, nur den jetzigen. Eine Messung am
// Tag traf ihn bei 57 zufaelligen Master+ nur 13-mal (sonst im Median 41 LP zu
// niedrig, Gegenprobe dak.gg, 02.12.2026); an Spielverlaeufen nachgerechnet
// treffen 15 Minuten 100 %, 30 Minuten 99,3 %, eine Stunde 85,8 %.
//
// Ablauf je Region: drei Listen holen, Zustand des Sets pruefen (Reset?), dann
// in tft_player_set_rank eintragen (Migration 0126). Waehrend eines Verdachts
// auf Reset wird nichts geschrieben. Supabase bekommt nach jedem Lauf den
// Zustand aller Regionen und die neuen Hoechststaende.
//
// GRENZE: Riots Master-Liste endet bei 10.000 Spielern (kr, vn2, euw1). Wer
// darueber hinaus faellt, fehlt hier — das ist nie ein Abstieg.
//
// Nebenbei: Zaehlwerte Challenger–Master fuer den Platz im Spielerkopf
// (tft_ladder_counts, 0137).
//
// Schalter: SET_RANK_WRITE=0 (Zustand wird gefuehrt, Raenge nicht geschrieben),
//           LADDER_COUNTS=0 (keine Zaehlwerte).
// Flags: --regions kr,euw1   --dry (nichts schreiben)

import { resolve } from 'node:path';
import pg from 'pg';
import { BOX_ENV_FILE, fillProcessEnv } from './lib/env-file.mjs';

fillProcessEnv([BOX_ENV_FILE, resolve(process.cwd(), '.env.local')]);

const { createRiotClient } = await import('./lib/riot-client.mjs');
const { leagueWindow } = await import('./lib/riot-limits.mjs');
const { __testables: { normalize, APEX_TIERS } } = await import('./lib/tft-league-entries.mjs');
const { ACTIVE_REGIONS } = await import('./lib/active-regions.mjs');
const { CURRENT_SET } = await import('./lib/current-set.mjs');
const {
  endPlausible, leadingRow, loadSetStates, needsProbes, nextState, observationRows, observeRanks, signalOf,
} = await import('./lib/tft-set-state.mjs');
const { countEntries, ladderCountsRow, saveLadderCounts } = await import('./lib/tft-ladder-counts.mjs');

const API_KEY = process.env.RIOT_API_KEY_TFT;
const DATABASE_URL = process.env.DATABASE_URL;
const SUPA_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || null;
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || null;
if (!API_KEY) { console.error('RIOT_API_KEY_TFT fehlt'); process.exit(1); }
if (!DATABASE_URL) { console.error('DATABASE_URL fehlt'); process.exit(1); }
if (!CURRENT_SET) { console.error('Aktuelles Set unbekannt'); process.exit(1); }

const args = process.argv.slice(2);
const argVal = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const REGIONS = argVal('--regions')
  ? argVal('--regions').split(',').map(s => s.trim()).filter(Boolean)
  : ACTIVE_REGIONS;
for (const r of REGIONS) {
  if (!ACTIVE_REGIONS.includes(r)) { console.error(`Unbekannte Region: ${r}`); process.exit(1); }
}
const DRY = args.includes('--dry');
const WRITE = !DRY && process.env.SET_RANK_WRITE !== '0';
const PARALLEL = 5;
const SUPA_CHUNK = 2000;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: PARALLEL, statement_timeout: 120_000 });
pool.on('error', (e) => console.error(`DB-Verbindung verworfen: ${e.message}`));

/** Grenze, die Riot fuer diese Abfrage meldet (einmal je Lauf im Log). */
let methodLimit = null;

async function fetchApex(region, league) {
  const entries = new Map();
  let apexLoaded = 0;
  let masterCapped = false;
  for (const tier of APEX_TIERS) {
    const at = new Date();
    try {
      const res = await league.fetch(`https://${region}.api.riotgames.com/tft/league/v1/${tier}`);
      methodLimit ??= res.headers.get('x-method-rate-limit');
      if (!res.ok) { console.log(`[${region}] ${tier}: HTTP ${res.status}`); continue; }
      const data = await res.json();
      // Ohne Liste (z. B. Fehlertext) zaehlt die Stufe als nicht geladen.
      if (!Array.isArray(data?.entries)) { console.log(`[${region}] ${tier}: keine Liste`); continue; }
      for (const e of data.entries) {
        // Wer waehrend des Abrufs aufsteigt, steht in zwei Listen: die hoehere zuerst.
        if (e?.puuid && !entries.has(e.puuid)) entries.set(e.puuid, { ...normalize(e, tier.toUpperCase()), at });
      }
      if (tier === 'master' && data.entries.length >= 10_000) masterCapped = true;
      apexLoaded++;
    } catch (err) {
      console.log(`[${region}] ${tier}: ${err.message}`);
    }
  }
  return { entries, apexLoaded, masterCapped };
}

async function firstPage(region, league, tier) {
  try {
    const data = await league.fetchJson(`https://${region}.api.riotgames.com/tft/league/v1/entries/${tier}/I?page=1`);
    return Array.isArray(data) ? data.length : null;
  } catch {
    return null;
  }
}

async function comparePairs(region, set, entries) {
  const list = [...entries.values()];
  if (list.length === 0) return { pairs: 0, dropped: 0 };
  const { rows: [r] } = await pool.query(
    `select count(*)::int as pairs, count(*) filter (where u.games * 2 < t.last_games)::int as dropped
       from unnest($1::text[], $2::int[]) as u(puuid, games)
       join tft_player_set_rank t on t.puuid = u.puuid and t.region = $3 and t.set_number = $4
      where t.last_games >= 10`,
    [list.map(e => e.puuid), list.map(e => e.games), region, set],
  );
  return r;
}

/**
 * Zaehlwerte der Region, oder null: nur aus drei geladenen Listen und nie waehrend
 * eines Verdachts auf Reset. Ist die Master-Liste gekappt, kommen die Spieler
 * dahinter aus unserem letzten Stand je Spieler dazu (Set 18 vn2: 33.814 Master).
 */
async function ladderPart(region, set, seen, next, entries, capped) {
  if (DRY || !next.write || seen.apexLoaded !== 3) return null;
  const counter = countEntries('apex', entries.values());
  if (capped) {
    const { rows } = await pool.query(
      `select last_lp as lp from tft_player_set_rank
        where region = $1 and set_number = $2 and last_tier = 'MASTER' and puuid <> all($3::text[])`,
      [region, set, [...entries.keys()]],
    );
    for (const r of rows) counter.add({ tier: 'MASTER', lp: r.lp });
  }
  return ladderCountsRow({ region, set, part: 'apex', at: seen.now, counter, capped });
}

async function saveState(row, next, seen, run) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const full = seen.signal === 'full' && seen.apexLoaded === 3 && seen.total > 0;
    const upd = await client.query(
      `update tft_set_region_state
          set state = $3, first_empty_at = $4,
              ended_at = case when $5 then $4 else ended_at end,
              apex_count = case when $6 then $7 else apex_count end,
              last_full_at = case when $6 then $8 else last_full_at end,
              last_run_at = case when $9 then $8 else last_run_at end,
              last_run = $10, note = coalesce(nullif($11, ''), note), updated_at = now()
        where set_number = $1 and region = $2 and state = $12`,
      [row.set_number, row.region, next.state, next.first_empty_at, next.ended, full, seen.total, seen.now,
        seen.apexLoaded === 3, JSON.stringify(run), next.note, row.state],
    );
    if (upd.rowCount !== 1) throw new Error('Zustand inzwischen geaendert');
    if (next.ended) {
      await client.query(
        `insert into tft_set_region_state (set_number, region, state, note)
         values ($1, $2, 'open', 'nach dem Ende des Vorsets') on conflict (set_number, region) do nothing`,
        [Number(row.set_number) + 1, row.region],
      );
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function collectRegion(region, states) {
  const now = new Date();
  const own = states.filter(s => s.region === region);
  const row = leadingRow(own);
  if (!row) { console.log(`[${region}] kein eindeutiger Zustand — uebersprungen`); return { region, ok: false }; }
  const set = Number(row.set_number);
  const league = createRiotClient({ ...leagueWindow(), apiKey: API_KEY, log: m => { if (/429/.test(m)) console.log(`[${region}]${m}`); } });
  const { entries, apexLoaded, masterCapped } = await fetchApex(region, league);
  const before = own.find(s => Number(s.set_number) === set - 1);
  const plausible = endPlausible({ set, currentSet: CURRENT_SET, openedAt: before?.ended_at ?? null, now });
  const seen = { now, apexLoaded, total: entries.size };
  let probes = null;
  if (needsProbes({ total: entries.size, apexLoaded, apexCount: row.apex_count, plausible })) {
    probes = { diamond: await firstPage(region, league, 'DIAMOND'), emerald: await firstPage(region, league, 'EMERALD') };
  }
  const { pairs, dropped } = await comparePairs(region, set, entries);
  seen.signal = signalOf({
    total: entries.size, apexLoaded, apexCount: row.apex_count, probes, pairs, dropped, plausible,
    nextSetKnown: CURRENT_SET > set,
  });
  const next = nextState(row, seen.signal, now);
  if (next.note) console.log(`[${region}] Set ${set}: ${next.note}`);

  const prevRun = row.last_run ?? {};
  const run = {
    signal: seen.signal, total: entries.size, pairs, dropped, probes, capped: masterCapped || undefined,
    supaFrom: prevRun.supaFrom ?? undefined,
  };
  // Erst der Zustand, dann die Raenge: ein Uebergang muss stehen, bevor jemand schreibt.
  if (!DRY) await saveState(row, next, seen, run);
  let peaks = [];
  if (WRITE && next.write && entries.size > 0) {
    const r = await observeRanks(pool, observationRows(region, entries.values()), { peaks: true });
    peaks = r.peaks;
    Object.assign(run, { written: r.written, behind: r.behind, copied: r.copied, peaks: peaks.length });
    if (r.no_set) console.log(`[${region}] ${r.no_set} Zeilen ohne offenes Set`);
  }
  const ladder = await ladderPart(region, set, seen, next, entries, masterCapped).catch((err) => {
    console.log(`[${region}] Zaehlwerte: ${err.message}`);
    return null;
  });
  const ok = apexLoaded === 3;
  console.log(`[${region}] Set ${set} ${next.state}: ${entries.size} Spieler (${seen.signal}), ${run.written ?? 0} geaendert, ${peaks.length} neue Hoechststaende`
    + `${run.behind ? `, ${run.behind} aelter` : ''}${run.copied ? `, ${run.copied} Altstaende abgewiesen` : ''}${masterCapped ? ', Master-Liste gekappt' : ''}`);
  return { region, ok, set, run, peaks, ladder, startedAt: now, ended: next.ended };
}

async function supa(path, body, extra = {}) {
  const res = await fetch(`${SUPA_URL}/rest/v1/${path}`, {
    method: 'POST',
    headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}`, 'Content-Type': 'application/json', ...extra },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 120)}`);
  return res;
}

/** Zustand ganz und neue Hoechststaende nach Supabase. Fehlgeschlagenes merkt sich last_run.supaFrom. */
async function copyToSupabase(results) {
  if (!SUPA_URL || !SUPA_KEY) { console.log('[supabase] Zugang fehlt — nicht kopiert'); return; }
  const states = await loadSetStates(pool);
  let stateOk = false;
  try {
    await supa('tft_set_region_state?on_conflict=set_number,region', states, { Prefer: 'resolution=merge-duplicates,return=minimal' });
    stateOk = true;
  } catch (err) {
    console.log(`[supabase] Zustand: ${err.message}`);
  }
  let sent = 0;
  for (const r of results) {
    if (!r.set || !r.run) continue;
    let rows = r.peaks ?? [];
    if (r.run.supaFrom) {
      // Ein frueherer Lauf kam nicht durch: alles seit damals noch einmal.
      const q = await pool.query(
        `select puuid, region, last_tier as tier, last_rank as rank, last_lp as lp, last_games as games, last_at as at, last_src as src,
                peak_tier, peak_rank, peak_lp, peak_at, peak_src
           from tft_player_set_rank where region = $1 and set_number = $2 and peak_at >= $3::timestamptz order by puuid`,
        [r.region, r.set, r.run.supaFrom],
      );
      rows = q.rows;
    }
    let failed = !stateOk && rows.length > 0;
    for (let i = 0; i < rows.length && !failed; i += SUPA_CHUNK) {
      try {
        await supa('rpc/tft_set_rank_observe', { p_rows: rows.slice(i, i + SUPA_CHUNK), p_set: r.set });
        sent += Math.min(SUPA_CHUNK, rows.length - i);
      } catch (err) {
        console.log(`[supabase] ${r.region}: ${err.message}`);
        failed = true;
      }
    }
    const supaFrom = failed ? (r.run.supaFrom ?? r.startedAt.toISOString()) : null;
    await pool.query(
      `update tft_set_region_state set last_run = case when $3::text is null then $4::jsonb - 'supaFrom' else $4::jsonb || jsonb_build_object('supaFrom', $3::text) end
        where set_number = $1 and region = $2`,
      [r.set, r.region, supaFrom, JSON.stringify(r.run)],
    );
  }
  console.log(`[supabase] Zustand ${stateOk ? states.length : 0} Zeilen, ${sent} Hoechststaende`);
}

async function main() {
  const t0 = Date.now();
  const states = await loadSetStates(pool);
  const queue = [...REGIONS];
  const results = [];
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      results.push(await collectRegion(r, states).catch(err => {
        console.log(`[${r}] Fehler: ${err.message}`);
        return { region: r, ok: false };
      }));
    }
  }));
  if (!DRY) await copyToSupabase(results);
  const counted = results.map(r => r.ladder).filter(Boolean);
  const saved = await saveLadderCounts(counted, { retries: 2 }).catch((err) => { console.log(`[supabase] Zaehlwerte: ${err.message}`); return 0; });
  if (counted.length) console.log(`[supabase] Zaehlwerte ${saved} Regionen`);
  const failed = results.filter(r => !r.ok).map(r => r.region);
  console.log(`=== Apex: ${results.length - failed.length}/${REGIONS.length} Regionen vollstaendig in ${Math.round((Date.now() - t0) / 1000)} s, Riot-Grenze ${methodLimit ?? 'unbekannt'}${failed.length ? `, unvollstaendig: ${failed.join(' ')}` : ''} ===`);
  await pool.end();
  if (failed.length > REGIONS.length / 2) process.exit(1);
}

main().catch(async (err) => {
  console.error(err.message);
  try { await pool.end(); } catch { /* beendet sich ohnehin */ }
  process.exit(1);
});
