-- 0126: Rang je Spieler und Set aus Riots Daten + Zustand je Set und Region.
--
-- BEIDE DATENBANKEN:
--   Supabase: node scripts/apply-migrations.mjs 0126
--   Box:      psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f 0126_tft_set_rank.sql
-- Den Gleichlauf der Funktionen prueft der Vertrag set-abschluss/sperre.
--
-- WARUM (User 02.12.2026): „Sobald ein Set beendet ist, muessen die Daten gespeichert
-- werden und duerfen nicht mehr geaendert werden“ und „in erster Linie die Daten von den
-- API´s holen“. Bis heute kamen 716 von 717 gespeicherten Set-18-Raengen von MetaTFT, und
-- unser eigener Hoechststand war eine Messung am Tag: bei 57 zufaelligen Master+ 44-mal zu
-- niedrig (Median 41 LP, Gegenprobe dak.gg). collect-tft-apex.mjs misst alle 15 Minuten.
--
-- tft_set_region_state: Riot setzt die Ranglisten je Region zu verschiedenen Zeiten zurueck
--   (01./02.12.2026: kr 21:25 UTC, na1 ~13:00 UTC, la1 noch spaeter). Das Set eines Ranges
--   haengt deshalb am Zustand der Region, nie an public/tft-set.json. Die Box fuehrt, der
--   15-Minuten-Lauf kopiert alle Zeilen nach Supabase. Sets unter min(set_number) gelten als
--   geschlossen. hold = true: der Abschluss-Job fasst die Zeile nicht an (Set 18 bis zur
--   Freigabe der Vorher/Nachher-Liste).
-- tft_player_set_rank: eine Zeile je Spieler, Region und Set. peak_* nur nach oben, last_*
--   nur mit mehr Spielen (oder gleich vielen und spaeter). *_at = Abruf der Liste, mit der
--   sich der Wert zuletzt GEAENDERT hat — nicht der letzte Abruf. Nur Riot-Werte; MetaTFT und
--   dak.gg bleiben in tft_player_rank_history, zusammengefuehrt wird beim Lesen.
--
-- Rueckbau: supabase/rollback/0126_tft_set_rank_rollback.sql
set lock_timeout = '5s';

create table if not exists public.tft_set_region_state (
  set_number     integer     not null,
  region         text        not null,
  state          text        not null check (state in ('open', 'reset_pending', 'ended', 'closing', 'closed')),
  hold           boolean     not null default false,
  apex_count     integer,
  last_full_at   timestamptz,
  first_empty_at timestamptz,
  ended_at       timestamptz,
  closed_at      timestamptz,
  last_run_at    timestamptz,
  last_run       jsonb,
  note           text,
  updated_at     timestamptz not null default now(),
  primary key (set_number, region)
);

create table if not exists public.tft_player_set_rank (
  puuid      text        not null,
  region     text        not null,
  set_number integer     not null,
  peak_tier  text,
  peak_rank  text,
  peak_lp    integer,
  peak_at    timestamptz,
  peak_src   text,
  last_tier  text,
  last_rank  text,
  last_lp    integer,
  last_games integer,
  last_at    timestamptz,
  last_src   text,
  -- In der letzten vollstaendigen Liste der Region: last_* ist der Rang am Set-Ende.
  end_ok     boolean     not null default false,
  primary key (puuid, region, set_number)
) with (fillfactor = 80, autovacuum_vacuum_scale_factor = 0.05);

-- Eine Leiter wie app/lib/tft-rank-score.mjs (tft-rank-score.test.mjs prueft den Gleichlauf):
-- je Stufe 400, je Division 100, ab Master eine gemeinsame LP-Leiter.
create or replace function public.tft_rank_score(p_tier text, p_rank text, p_lp integer)
returns integer language sql immutable parallel safe as $$
  select case upper(p_tier)
           when 'IRON' then 0 when 'BRONZE' then 400 when 'SILVER' then 800 when 'GOLD' then 1200
           when 'PLATINUM' then 1600 when 'EMERALD' then 2000 when 'DIAMOND' then 2400
           when 'MASTER' then 2800 when 'GRANDMASTER' then 2800 when 'CHALLENGER' then 2800 end
       + case when upper(p_tier) in ('MASTER', 'GRANDMASTER', 'CHALLENGER') then 0
              else case upper(coalesce(p_rank, 'IV')) when 'III' then 100 when 'II' then 200 when 'I' then 300 else 0 end end
       + coalesce(p_lp, 0)
$$;

-- Schlaegt der neue Stand den alten? Bei gleichen Punkten die hoehere Stufe (Master → GM ohne Spiel).
create or replace function public.tft_rank_beats(n_tier text, n_rank text, n_lp integer, o_tier text, o_rank text, o_lp integer)
returns boolean language sql immutable parallel safe as $$
  select case
    when public.tft_rank_score(n_tier, n_rank, n_lp) is null then false
    when public.tft_rank_score(o_tier, o_rank, o_lp) is null then true
    when public.tft_rank_score(n_tier, n_rank, n_lp) <> public.tft_rank_score(o_tier, o_rank, o_lp)
      then public.tft_rank_score(n_tier, n_rank, n_lp) > public.tft_rank_score(o_tier, o_rank, o_lp)
    else (case upper(n_tier) when 'CHALLENGER' then 3 when 'GRANDMASTER' then 2 when 'MASTER' then 1 else 0 end)
       > (case upper(o_tier) when 'CHALLENGER' then 3 when 'GRANDMASTER' then 2 when 'MASTER' then 1 else 0 end)
  end
$$;

-- Geschlossen? Zeile da → ihr Zustand, sonst jedes Set vor dem aeltesten gefuehrten.
create or replace function public.tft_set_closed(p_set integer, p_region text)
returns boolean language sql stable parallel safe set search_path = pg_catalog as $$
  select coalesce(
    (select s.state in ('closing', 'closed') from public.tft_set_region_state s
      where s.set_number = p_set and s.region = p_region),
    p_set < (select min(m.set_number) from public.tft_set_region_state m),
    false)
$$;

-- Beobachtungen eintragen. Zeilen: puuid, region, tier, rank, lp, games, at, src; dazu
-- optional peak_tier/peak_rank/peak_lp/peak_at/peak_src (Kopie eines schon verdichteten
-- Standes). Ohne p_set gilt das offene Set der Region — kein Aufrufer bestimmt es selbst;
-- ohne offenes Set (Verdacht auf Reset, unbekannte Region) wird nichts geschrieben.
-- Mit p_set (Bau, Abschluss-Kopie): nur Sets mit Zustandszeile, nie geschlossene.
-- Schreibt nur Zeilen, die sich aendern (Vorfilter — ON CONFLICT … WHERE sperrte jede).
-- p_peaks: gibt zusaetzlich die Zeilen mit neuem Hoechststand zurueck (Kopie nach Supabase).
drop function if exists public.tft_set_rank_observe(jsonb, integer);
create or replace function public.tft_set_rank_observe(p_rows jsonb, p_set integer default null, p_peaks boolean default false)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  r jsonb;
begin
  with raw as (
    select x.puuid, x.region, upper(x.tier) as tier,
           case when upper(x.tier) in ('MASTER', 'GRANDMASTER', 'CHALLENGER') then null else upper(x.rank) end as rank,
           x.lp, x.games, coalesce(x.at, now()) as at, coalesce(x.src, 'riot') as src,
           upper(coalesce(x.peak_tier, x.tier)) as ptier,
           case when upper(coalesce(x.peak_tier, x.tier)) in ('MASTER', 'GRANDMASTER', 'CHALLENGER') then null
                else upper(case when x.peak_tier is null then x.rank else x.peak_rank end) end as prank,
           case when x.peak_tier is null then x.lp else x.peak_lp end as plp,
           case when x.peak_tier is null then coalesce(x.at, now()) else coalesce(x.peak_at, x.at, now()) end as pat,
           case when x.peak_tier is null then coalesce(x.src, 'riot') else coalesce(x.peak_src, x.src, 'riot') end as psrc
      from jsonb_to_recordset(p_rows) as x(puuid text, region text, tier text, rank text, lp integer, games integer,
           at timestamptz, src text, peak_tier text, peak_rank text, peak_lp integer, peak_at timestamptz, peak_src text)
     where x.puuid is not null and x.region is not null
       and public.tft_rank_score(coalesce(x.peak_tier, x.tier), x.rank, 0) is not null
  ), st as (
    select s.region, max(s.set_number) filter (where s.state = 'open') as open_set
      from public.tft_set_region_state s group by s.region
  ), tgt as (
    select raw.*, case when p_set is null then st.open_set else known.set_number end as set_number
      from raw
      left join st on st.region = raw.region
      left join public.tft_set_region_state known
        on known.set_number = p_set and known.region = raw.region and known.state in ('open', 'reset_pending', 'ended')
  ), ok as (
    select distinct on (t.puuid, t.region) t.* from tgt t
     where t.set_number is not null
     order by t.puuid, t.region, t.games desc nulls last, t.at desc
  ), cand as (
    select o.*, e.puuid is null as is_new,
           (p_set is null and o.games is not null and e.last_games is not null and o.games < e.last_games) as behind,
           -- Exakte Kopie des Altset-Standes bei noch leerem neuem Set: gehoert nicht hierher.
           (p_set is null and e.puuid is null and o.games > 0
             and exists (select 1 from public.tft_player_set_rank v
                          where v.puuid = o.puuid and v.region = o.region and v.set_number = o.set_number - 1
                            and v.last_games = o.games and v.last_lp is not distinct from o.lp and v.last_tier = o.tier)) as copied,
           (o.games is not null and (e.last_games is null or o.games > e.last_games
             or (o.games = e.last_games and o.at > e.last_at
                 and (o.tier, o.rank, o.lp) is distinct from (e.last_tier, e.last_rank, e.last_lp)))) as take_last,
           public.tft_rank_beats(o.ptier, o.prank, o.plp, e.peak_tier, e.peak_rank, e.peak_lp) as take_peak
      from ok o
      left join public.tft_player_set_rank e
        on e.puuid = o.puuid and e.region = o.region and e.set_number = o.set_number
  ), up as (
    insert into public.tft_player_set_rank as t
      (puuid, region, set_number, peak_tier, peak_rank, peak_lp, peak_at, peak_src,
       last_tier, last_rank, last_lp, last_games, last_at, last_src)
    select c.puuid, c.region, c.set_number, c.ptier, c.prank, c.plp, c.pat, c.psrc,
           case when c.games is not null then c.tier end, case when c.games is not null then c.rank end,
           case when c.games is not null then c.lp end, c.games,
           case when c.games is not null then c.at end, case when c.games is not null then c.src end
      from cand c
     where not c.behind and not c.copied and (c.is_new or c.take_last or c.take_peak)
     order by c.puuid, c.region
    on conflict (puuid, region, set_number) do update set
      peak_tier = case when public.tft_rank_beats(excluded.peak_tier, excluded.peak_rank, excluded.peak_lp, t.peak_tier, t.peak_rank, t.peak_lp) then excluded.peak_tier else t.peak_tier end,
      peak_rank = case when public.tft_rank_beats(excluded.peak_tier, excluded.peak_rank, excluded.peak_lp, t.peak_tier, t.peak_rank, t.peak_lp) then excluded.peak_rank else t.peak_rank end,
      peak_lp   = case when public.tft_rank_beats(excluded.peak_tier, excluded.peak_rank, excluded.peak_lp, t.peak_tier, t.peak_rank, t.peak_lp) then excluded.peak_lp else t.peak_lp end,
      peak_at   = case when public.tft_rank_beats(excluded.peak_tier, excluded.peak_rank, excluded.peak_lp, t.peak_tier, t.peak_rank, t.peak_lp) then excluded.peak_at else t.peak_at end,
      peak_src  = case when public.tft_rank_beats(excluded.peak_tier, excluded.peak_rank, excluded.peak_lp, t.peak_tier, t.peak_rank, t.peak_lp) then excluded.peak_src else t.peak_src end,
      last_tier  = case when excluded.last_games > coalesce(t.last_games, -1) or (excluded.last_games = t.last_games and excluded.last_at > t.last_at) then excluded.last_tier else t.last_tier end,
      last_rank  = case when excluded.last_games > coalesce(t.last_games, -1) or (excluded.last_games = t.last_games and excluded.last_at > t.last_at) then excluded.last_rank else t.last_rank end,
      last_lp    = case when excluded.last_games > coalesce(t.last_games, -1) or (excluded.last_games = t.last_games and excluded.last_at > t.last_at) then excluded.last_lp else t.last_lp end,
      last_at    = case when excluded.last_games > coalesce(t.last_games, -1) or (excluded.last_games = t.last_games and excluded.last_at > t.last_at) then excluded.last_at else t.last_at end,
      last_src   = case when excluded.last_games > coalesce(t.last_games, -1) or (excluded.last_games = t.last_games and excluded.last_at > t.last_at) then excluded.last_src else t.last_src end,
      last_games = greatest(excluded.last_games, t.last_games)
    returning 1
  )
  select jsonb_build_object(
    'in', jsonb_array_length(p_rows),
    'written', (select count(*) from up),
    'no_set', (select count(*) from tgt where set_number is null),
    'behind', (select count(*) from cand where behind),
    'copied', (select count(*) from cand where copied))
    || case when p_peaks then jsonb_build_object('peaks', coalesce((
         select jsonb_agg(jsonb_build_object('puuid', c.puuid, 'region', c.region, 'tier', c.tier, 'rank', c.rank, 'lp', c.lp,
                'games', c.games, 'at', c.at, 'src', c.src) order by c.puuid)
           from cand c where not c.behind and not c.copied and (c.is_new or c.take_peak)), '[]'::jsonb))
       else '{}'::jsonb end
    into r;
  return r;
end
$$;

alter table public.tft_set_region_state enable row level security;
alter table public.tft_player_set_rank enable row level security;
revoke all on public.tft_set_region_state, public.tft_player_set_rank from public;
revoke all on function public.tft_set_rank_observe(jsonb, integer, boolean) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on public.tft_set_region_state, public.tft_player_set_rank from anon, authenticated';
    execute 'revoke all on function public.tft_set_rank_observe(jsonb, integer, boolean) from anon, authenticated';
    execute 'grant execute on function public.tft_set_rank_observe(jsonb, integer, boolean) to service_role';
  end if;
end $$;

-- Anfangsstand 02.12.2026. last_full_at/first_empty_at aus den Journalen von
-- metastats-marketvalue-snapshot, metastats-tft-ladder und metastats-tft-slice;
-- na1 = eigene Messung (13:05 UTC leer, 09:20 UTC noch voll). la1 laeuft noch.
insert into public.tft_set_region_state (set_number, region, state, hold, apex_count, last_full_at, first_empty_at, ended_at, note)
select 18, v.region, v.state, true, v.apex, v.full_at, v.empty_at, v.empty_at, 'Anfangsstand aus Journalen 02.12.2026'
  from (values
    ('kr',   'ended', 11200, timestamptz '2026-12-01 19:22:47+00', timestamptz '2026-12-01 21:25:56+00'),
    ('jp1',  'ended',  3730, timestamptz '2026-12-01 19:21:53+00', timestamptz '2026-12-01 21:25:47+00'),
    ('tr1',  'ended',  1786, timestamptz '2026-12-01 23:43:08+00', timestamptz '2026-12-02 04:30:01+00'),
    ('ru',   'ended',   372, timestamptz '2026-12-01 23:42:16+00', timestamptz '2026-12-02 04:30:01+00'),
    ('me1',  'ended',    49, timestamptz '2026-12-01 17:48:20+00', timestamptz '2026-12-02 04:30:01+00'),
    ('eun1', 'ended',  3017, timestamptz '2026-12-01 17:53:43+00', timestamptz '2026-12-02 04:30:01+00'),
    ('oc1',  'ended',  1043, timestamptz '2026-12-01 04:30:23+00', timestamptz '2026-12-02 04:30:01+00'),
    ('sg2',  'ended',  3872, timestamptz '2026-12-01 04:31:18+00', timestamptz '2026-12-02 04:30:01+00'),
    ('tw2',  'ended',  4285, timestamptz '2026-12-01 04:31:27+00', timestamptz '2026-12-02 04:30:01+00'),
    ('vn2',  'ended', 11800, timestamptz '2026-12-01 17:20:56+00', timestamptz '2026-12-02 04:30:01+00'),
    ('la2',  'ended',  1324, timestamptz '2026-12-02 04:30:33+00', timestamptz '2026-12-02 09:19:49+00'),
    ('br1',  'ended',  2748, timestamptz '2026-12-02 04:30:57+00', timestamptz '2026-12-02 09:19:53+00'),
    ('euw1', 'ended', 10844, timestamptz '2026-12-02 04:33:16+00', timestamptz '2026-12-02 09:20:00+00'),
    ('na1',  'ended',  7876, timestamptz '2026-12-02 09:20:31+00', timestamptz '2026-12-02 13:05:00+00'),
    ('la1',  'open',   1250, timestamptz '2026-12-02 14:27:15+00', null::timestamptz)
  ) as v(region, state, apex, full_at, empty_at)
on conflict (set_number, region) do nothing;

insert into public.tft_set_region_state (set_number, region, state, note)
select 19, s.region, 'open', 'Anfangsstand 02.12.2026'
  from public.tft_set_region_state s
 where s.set_number = 18 and s.state = 'ended'
on conflict (set_number, region) do nothing;
