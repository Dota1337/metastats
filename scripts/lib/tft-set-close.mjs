// Ein Set je Region abschliessen (Migration 0126/0128): Hoechst- und Endraenge
// aus Riots Listen zusammensetzen, Box und Supabase abgleichen, Pruefsummen.
// Genutzt von scripts/close-tft-set.mjs (Job nach den Marktwert-Hoechstwerten).
//
// Quellen je Spieler:
//   Hoechststand  tft_ladder_daily (ab Smaragd, 10 Tage) und die Marktwert-Zeilen
//                 des ganzen Sets; nachgetragene Zeilen (signal "estimated")
//                 tragen die Herkunft 'metatft'.
//   letzter Stand die Ranglisten-Zeile mit den meisten Spielen; eine Marktwert-
//                 Zeile nur, wenn sie mehr Spiele hat — oder bei gleich vielen
//                 Spielen SPAETER weniger Punkte zeigt (Abzug fuers Nichtspielen).
//
// GRENZE: Riots Master-Liste endet bei 10.000 Spielern (kr, vn2, euw1). Wer dort
// Master war und in der letzten Liste fehlt, ist weiter Master, aber seine LP
// sind unbekannt: last_tier = MASTER, last_lp leer, last_src = 'master-gekappt'.

import { LOW_TIERS, lowRunIsEnd } from './tft-low-ranks.mjs';
import { PEAK_MIN_SAMPLE } from './mv-peaks-sql.mjs';

export const MASTER_CAP = 10_000;
export const CAPPED_SRC = 'master-gekappt';
/** So frisch muss ein Stand sein, der nicht in der letzten Tagesliste steht. */
export const END_FRESH_HOURS = 36;

const SCORE = 'public.tft_rank_score(tier, rank, lp)';
// tft_ladder_daily traegt am Set-Start auch Platin und tiefer (Rising-Rueckfall,
// collect-tft-ladder.mjs). Hier zaehlt nur Smaragd+, wie vorher: Eisen–Platin
// kommt fuer den Set-Abschluss allein aus collect-tft-low (lowRun).
const LADDER_TIERS_SQL = `('EMERALD','DIAMOND','MASTER','GRANDMASTER','CHALLENGER')`;
const APEX_ORD = `case upper(tier) when 'CHALLENGER' then 3 when 'GRANDMASTER' then 2 when 'MASTER' then 1 else 0 end`;

/** Letzte Tagesliste einer Region und ob die Master-Liste dort abgeschnitten war. */
export async function lastLadderDay(db, set, region) {
  const { rows: [r] } = await db.query(
    `with d as (select max(day) as day from tft_ladder_daily
                 where set_number = $1 and region = $2 and tier in ${LADDER_TIERS_SQL})
     select d.day::text as day, count(l.puuid)::int as players,
            count(*) filter (where l.tier = 'MASTER')::int as masters
       from d left join tft_ladder_daily l on l.set_number = $1 and l.region = $2 and l.day = d.day
                                           and l.tier in ${LADDER_TIERS_SQL}
      group by d.day`, [set, region]);
  return { day: r?.day ?? null, players: Number(r?.players ?? 0), capped: Number(r?.masters ?? 0) >= MASTER_CAP };
}

/**
 * Staende der ganzen Region zusammensetzen und ueber tft_set_rank_observe
 * eintragen (dieselben Regeln wie im laufenden Betrieb). In einer Transaktion
 * des Aufrufers; legt die Temp-Tabelle set_rank_build an.
 */
export async function buildSetRanks(db, { set, region, chunk = 5000 }) {
  const last = await lastLadderDay(db, set, region);
  await db.query('drop table if exists pg_temp.set_rank_build');
  await db.query(
    `create temp table set_rank_build on commit drop as
     with cand as (
       select puuid, tier, rank, lp, fetched_at as at, 'riot'::text as src
         from tft_ladder_daily where set_number = ${Number(set)} and region = '${regionLit(region)}'
                                 and tier in ${LADDER_TIERS_SQL}
       union all
       select puuid, tier, rank, lp, created_at,
              case when agents @> '[{"signal":"estimated"}]' then 'metatft' else 'riot' end
         from tft_player_marketvalue_snapshots where set_number = ${Number(set)} and region = '${regionLit(region)}' and tier is not null
     ), peak as (
       select distinct on (puuid) puuid, tier, rank, lp, at, src
         from cand where ${SCORE} is not null
        order by puuid, ${SCORE} desc, ${APEX_ORD} desc, at
     ), lad as (
       select distinct on (puuid) puuid, tier, rank, lp, wins + losses as games, fetched_at as at
         from tft_ladder_daily where set_number = ${Number(set)} and region = '${regionLit(region)}'
                                 and tier in ${LADDER_TIERS_SQL}
        order by puuid, wins + losses desc, fetched_at desc
     ), snap as (
       -- Faellt ein Master aus der Liste, schreibt der Marktwert-Lauf seinen alten
       -- Stand weiter. Zeitpunkt ist deshalb der erste Tag dieses Standes.
       select distinct on (puuid) puuid, tier, rank, lp, games_played as games, min(created_at) as at
         from tft_player_marketvalue_snapshots
        where set_number = ${Number(set)} and region = '${regionLit(region)}' and tier is not null and games_played is not null
          and not agents @> '[{"signal":"estimated"}]'
        group by puuid, games_played, tier, rank, lp
        order by puuid, games_played desc, min(created_at) desc
     ), pick as (
       select l.puuid, (s.games > l.games or (s.games = l.games and s.at > l.at
                and public.tft_rank_score(s.tier, s.rank, s.lp) < public.tft_rank_score(l.tier, l.rank, l.lp))) as use_snap
         from lad l join snap s using (puuid)
     )
     select p.puuid, '${regionLit(region)}'::text as region,
            case when l.puuid is not null then (case when k.use_snap then s.tier else l.tier end)
                 when ${last.capped} and s.tier = 'MASTER' then 'MASTER' end as tier,
            case when l.puuid is not null then (case when k.use_snap then s.rank else l.rank end) end as rank,
            case when l.puuid is not null then (case when k.use_snap then s.lp else l.lp end) end as lp,
            case when l.puuid is not null then greatest(l.games, s.games)
                 when ${last.capped} and s.tier = 'MASTER' then s.games end as games,
            case when l.puuid is not null then (case when k.use_snap then s.at else l.at end) else s.at end as at,
            case when l.puuid is null then '${CAPPED_SRC}' else 'riot' end as src,
            p.tier as peak_tier, p.rank as peak_rank, p.lp as peak_lp, p.at as peak_at, p.src as peak_src
       from peak p left join lad l using (puuid) left join snap s using (puuid) left join pick k using (puuid)`);
  await db.query('create index on set_rank_build (puuid)');
  const sum = { players: 0, written: 0, day: last.day, capped: last.capped };
  for (let after = ''; ;) {
    const { rows: [r] } = await db.query(
      `with b as (select * from set_rank_build where puuid > $1 order by puuid limit ${Number(chunk)})
       select count(*)::int as n, max(puuid) as last,
              tft_set_rank_observe(coalesce(jsonb_agg(to_jsonb(b)), '[]'::jsonb), $2::int, false) as res from b`, [after, set]);
    if (!r.n) break;
    sum.players += r.n;
    sum.written += Number(r.res.written ?? 0);
    if (Number(r.res.no_set ?? 0) > 0) throw new Error(`${region}: Set ${set} hat keinen offenen Zustand (${r.res.no_set} abgewiesen)`);
    after = r.last;
  }
  return sum;
}

function regionLit(region) {
  if (!/^[a-z0-9]{2,5}$/.test(String(region))) throw new Error(`ungueltige Region: ${region}`);
  return region;
}

/**
 * Wessen letzter Stand ist der Rang am Set-Ende? Wer in der letzten Tagesliste
 * steht, oder danach noch gemessen wurde, oder als Master aus der abgeschnittenen
 * Liste gefallen ist (dann ohne LP). Eisen–Platin: nur nach einem vollstaendigen
 * Lauf von collect-tft-low.mjs kurz vor dem Reset (lowRun = low_run der Region).
 * Alle anderen: kein Endrang von Riot.
 */
export async function markEnd(db, { set, region, endedAt, lowRun = null }) {
  const last = await lastLadderDay(db, set, region);
  if (!last.day || last.players === 0) throw new Error(`${region}: keine Ranglisten-Zeile fuer Set ${set}`);
  const { rows: [r] } = await db.query(
    `with l as (select puuid from tft_ladder_daily where set_number = $1 and region = $2 and day = $3::date
                                                   and tier in ${LADDER_TIERS_SQL}),
     q as (
       select r.puuid,
              exists (select 1 from l where l.puuid = r.puuid) as listed,
              coalesce(r.last_at >= $4::timestamptz - interval '${END_FRESH_HOURS} hours', false) and r.last_src is distinct from '${CAPPED_SRC}' as fresh,
              $5::boolean and r.last_tier = 'MASTER' as capped,
              $6::boolean and r.last_tier = any($7::text[]) as low
         from tft_player_set_rank r
        where r.set_number = $1 and r.region = $2 and r.last_tier is not null
     ), w as (
       update tft_player_set_rank t
          set end_ok = q.listed or q.fresh or q.capped or q.low,
              last_lp = case when q.capped and not q.listed and not q.fresh then null else t.last_lp end,
              last_src = case when q.capped and not q.listed and not q.fresh then '${CAPPED_SRC}' else t.last_src end
         from q
        where t.puuid = q.puuid and t.region = $2 and t.set_number = $1
          and (t.end_ok is distinct from (q.listed or q.fresh or q.capped or q.low)
               or (q.capped and not q.listed and not q.fresh and (t.last_lp is not null or t.last_src is distinct from '${CAPPED_SRC}')))
       returning 1
     )
     select (select count(*) from w)::int as changed,
            count(*) filter (where listed or fresh or capped or low)::int as end_ok,
            count(*) filter (where low)::int as low,
            count(*) filter (where capped and not listed and not fresh)::int as capped,
            count(*) filter (where not listed and fresh)::int as fresh_only,
            count(*)::int as with_last from q`,
    [set, region, last.day, endedAt, last.capped, lowRunIsEnd(lowRun, endedAt), LOW_TIERS]);
  return { ...r, day: last.day };
}

const COPY_COLS = ['puuid', 'region', 'set_number', 'peak_tier', 'peak_rank', 'peak_lp', 'peak_at', 'peak_src',
  'last_tier', 'last_rank', 'last_lp', 'last_games', 'last_at', 'last_src', 'end_ok'];

/** Vergleichstext einer Zeile — gleich in beiden Datenbanken, Zeiten in Millisekunden. */
export function rowKey(r) {
  return COPY_COLS.map(c => {
    const v = r[c];
    if (v === null || v === undefined) return '';
    if (c.endsWith('_at')) return String(new Date(v).getTime());
    return String(v);
  }).join('|');
}

async function rest(fetchFn, url, init, tries = 4) {
  for (let i = 0; ; i++) {
    let status = 0; let text = '';
    try {
      const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(60_000) });
      if (res.ok) return res;
      status = res.status; text = (await res.text()).slice(0, 200);
    } catch (err) {
      text = String(err?.message || err);
    }
    if (i + 1 >= tries || (status >= 400 && status < 500 && status !== 429)) throw new Error(`Supabase HTTP ${status}: ${text}`);
    await new Promise(r => setTimeout(r, 2000 * (i + 1)));
  }
}

/** Alle Supabase-Zeilen einer Region und eines Sets (Schluessel-Blaettern). */
export async function loadSupaRows({ url, key, set, region, fetchFn = fetch, page = 1000 }) {
  const out = [];
  for (let after = ''; ;) {
    const res = await rest(fetchFn,
      `${url}/rest/v1/tft_player_set_rank?set_number=eq.${set}&region=eq.${regionLit(region)}&puuid=gt.${encodeURIComponent(after)}`
      + `&select=${COPY_COLS.join(',')}&order=puuid&limit=${page}`,
      { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    const rows = await res.json();
    out.push(...rows);
    if (rows.length < page) return out;
    after = rows[rows.length - 1].puuid;
  }
}

/** Marktwert-Hoechstwerte des Sets (liegen nur in Supabase): puuid → Wert. */
export async function loadPeakValues(supaDb, set, page = 20_000) {
  const out = new Map();
  for (let after = ''; ;) {
    const { rows } = await supaDb.query(
      'select puuid, final_value from tft_player_marketvalue_peaks where set_number = $1 and puuid > $2 order by puuid limit $3', [set, after, page]);
    if (!rows.length) return out;
    for (const r of rows) out.set(r.puuid, Number(r.final_value));
    after = rows[rows.length - 1].puuid;
  }
}

/**
 * Spieler, deren Hoechstwert fehlt oder zu niedrig ist — auf der Box gerechnet
 * (02.12.2026: 21 s fuer 14 Regionen; dieselbe Rechnung auf Supabase ueber 40 min,
 * wenn deren Platte gedrosselt ist). Hoeher als die Box ist in Ordnung: ein
 * Hoechstwert sinkt nie. Regel wie freeze-marketvalue-peaks (ab minSample Spielen).
 * `until` (YYYY-MM-DD, optional): nur Marktwert-Tage bis einschliesslich diesem
 * Tag — der Vertrag marketvalue/rekorde laesst die juengsten Tage weg, die die
 * Rekord-Rechnung noch nicht gesehen haben kann. Der Set-Abschluss prueft alles.
 */
export async function peakGaps(db, { set, region, peaks, minSample = PEAK_MIN_SAMPLE, until = null }) {
  const { rows } = await db.query(
    `select puuid, max(final_value) as v from tft_player_marketvalue_snapshots
      where set_number = $1 and region = $2 and rated and sample_size >= $3
        and ($4::date is null or snapshot_date <= $4::date) group by puuid`, [set, region, minSample, until]);
  let missing = 0;
  let low = 0;
  for (const r of rows) {
    const have = peaks.get(r.puuid);
    if (have === undefined) missing++;
    else if (Number(r.v) > have) low++;
  }
  return { players: rows.length, gaps: missing + low, missing, low };
}

/** Was Profilaufrufe in Supabase eingetragen haben, auf die Box holen. */
export async function pullToBox(db, { set, supaRows, chunk = 5000 }) {
  let written = 0;
  const rows = supaRows.filter(r => r.peak_tier).map(r => ({
    puuid: r.puuid, region: r.region, tier: r.last_tier, rank: r.last_rank, lp: r.last_lp, games: r.last_games,
    at: r.last_at, src: r.last_src, peak_tier: r.peak_tier, peak_rank: r.peak_rank, peak_lp: r.peak_lp, peak_at: r.peak_at, peak_src: r.peak_src,
  }));
  for (let i = 0; i < rows.length; i += chunk) {
    const { rows: [r] } = await db.query('select tft_set_rank_observe($1::jsonb, $2::int, false) as r', [JSON.stringify(rows.slice(i, i + chunk)), set]);
    written += Number(r.r.written ?? 0);
  }
  return written;
}

/** Box → Supabase: nur Zeilen, die dort fehlen oder anders sind. */
export async function pushToSupa(db, { url, key, set, region, supaRows, fetchFn = fetch, chunk = 1000, pauseMs = 150 }) {
  const have = new Map(supaRows.map(r => [r.puuid, rowKey(r)]));
  let sent = 0; let total = 0;
  for (let after = ''; ;) {
    const { rows } = await db.query(
      `select ${COPY_COLS.join(', ')} from tft_player_set_rank
        where set_number = $1 and region = $2 and puuid > $3 order by puuid limit $4`, [set, region, after, 5000]);
    if (!rows.length) return { total, sent };
    total += rows.length;
    const diff = rows.filter(r => have.get(r.puuid) !== rowKey(r));
    for (let i = 0; i < diff.length; i += chunk) {
      await rest(fetchFn, `${url}/rest/v1/tft_player_set_rank?on_conflict=puuid,region,set_number`, {
        method: 'POST',
        headers: {
          apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(diff.slice(i, i + chunk)),
      });
      sent += Math.min(chunk, diff.length - i);
      await new Promise(r => setTimeout(r, pauseMs));
    }
    after = rows[rows.length - 1].puuid;
  }
}
