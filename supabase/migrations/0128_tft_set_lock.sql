-- 0128: Sperre fuer abgeschlossene Sets + Pruefsummen.
--
-- BEIDE DATENBANKEN:
--   Supabase: node scripts/apply-migrations.mjs 0128
--   Box:      psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f 0128_tft_set_lock.sql
-- Den Gleichlauf der Funktionen prueft der Vertrag set-abschluss/sperre.
--
-- WARUM (User 02.12.2026): „Sobald ein Set beendet ist, muessen die Daten gespeichert
-- werden und duerfen nicht mehr geaendert werden.“ Programmcode allein schuetzt nicht vor
-- Skripten, Kopierlaeufen und Handgriffen — die Datenbank schon.
--
-- Gesperrt ist ein Set je Region, sobald tft_set_closed() wahr ist (Zustand closing/closed,
-- oder aelter als das aelteste gefuehrte Set). Ein abgewiesener Schreibversuch bricht den
-- Lauf nicht ab: die Zeile bleibt, wie sie ist, und tft_set_lock_rejects zaehlt hoch
-- (Vertrag set-abschluss/sperre meldet es).
--
-- ENTSPERREN (nur mit Freigabe des Users), in EINER Transaktion:
--   begin;
--   insert into tft_set_unlock_log (set_number, region, grund) values (18, 'kr', 'warum');
--   update ...;
--   commit;
--
-- Rueckbau: supabase/rollback/0128_tft_set_lock_rollback.sql
set lock_timeout = '5s';

alter table public.tft_set_region_state add column if not exists digest jsonb;

create sequence if not exists public.tft_set_lock_rejects;

create table if not exists public.tft_set_unlock_log (
  id         bigint      generated always as identity primary key,
  xid        xid8        not null default pg_current_xact_id(),
  set_number integer     not null,
  region     text,
  grund      text        not null check (length(grund) >= 5),
  db_user    text        not null default session_user,
  at         timestamptz not null default now()
);
alter table public.tft_set_unlock_log enable row level security;

create or replace function public.tft_set_locked(p_set integer, p_region text)
returns boolean language sql stable set search_path = pg_catalog as $$
  select public.tft_set_closed(p_set, p_region)
     and not exists (
       select 1 from public.tft_set_unlock_log u
        where u.xid = pg_current_xact_id_if_assigned() and u.set_number = p_set
          and (u.region is null or u.region = p_region))
$$;

create or replace function public.tft_set_lock_note(p_op text, p_table text, p_set integer, p_region text)
returns void language plpgsql security definer set search_path = pg_catalog as $$
begin
  if nextval('public.tft_set_lock_rejects') % 1000 = 1 then
    raise warning 'Set-Sperre: % auf % (Set %, Region %) abgewiesen', p_op, p_table, p_set, p_region;
  end if;
end
$$;

-- Ganze Zeile gesperrt. Ein UPDATE ohne inhaltliche Aenderung faellt still weg.
-- Schneller Weg zuerst: laeuft das Set in der Region noch, kostet die Zeile nur einen
-- Blick in die Zustandstabelle (gemessen 02.12.2026: 100.000 Zeilen, siehe Commit).
create or replace function public.tft_set_lock()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and new.set_number = old.set_number and new.region = old.region) then
    perform 1 from public.tft_set_region_state s
      where s.set_number = new.set_number and s.region = new.region and s.state in ('open', 'reset_pending', 'ended');
    if found then return new; end if;
  end if;
  if tg_op <> 'INSERT' and public.tft_set_locked(old.set_number, old.region) then
    if tg_op = 'UPDATE' and (to_jsonb(old) - 'updated_at' - 'frozen_at') = (to_jsonb(new) - 'updated_at' - 'frozen_at') then
      return null;
    end if;
    perform public.tft_set_lock_note(tg_op, tg_table_name, old.set_number, old.region);
    return null;
  end if;
  if tg_op <> 'DELETE' and public.tft_set_locked(new.set_number, new.region) then
    perform public.tft_set_lock_note(tg_op, tg_table_name, new.set_number, new.region);
    return null;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end
$$;

-- tft_player_rank_history (MetaTFT/dak.gg, nur Supabase): neue Zeilen duerfen kommen —
-- ein Spieler wird vielleicht erst Monate spaeter aufgerufen. Bestehende duerfen nur noch
-- leere Felder fuellen; einmalig (peak_checked_at) darf der Hoechststand noch steigen.
create or replace function public.tft_rank_history_lock()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare
  want jsonb;
  real_peak boolean;
  real_end boolean;
begin
  if not public.tft_set_locked(old.set_number, old.region) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    perform public.tft_set_lock_note(tg_op, tg_table_name, old.set_number, old.region);
    return null;
  end if;
  want := to_jsonb(new) - 'fetched_at';
  real_peak := public.tft_rank_score(old.peak_tier, old.peak_division, old.peak_lp) is not null;
  real_end := public.tft_rank_score(old.end_tier, old.end_division, old.end_lp) is not null;
  new.puuid := old.puuid; new.region := old.region; new.set_number := old.set_number;
  new.set_label := old.set_label; new.queue_id := old.queue_id; new.source := old.source;
  if old.peak_checked_at is not null then
    new.peak_checked_at := old.peak_checked_at; new.peak_check := old.peak_check;
  end if;
  if real_peak and not (old.peak_checked_at is null and new.peak_checked_at is not null
       and public.tft_rank_beats(new.peak_tier, new.peak_division, new.peak_lp, old.peak_tier, old.peak_division, old.peak_lp)) then
    new.peak_tier := old.peak_tier; new.peak_division := old.peak_division; new.peak_lp := old.peak_lp;
    new.peak_rating_label := old.peak_rating_label; new.peak_src := old.peak_src;
  end if;
  if real_end then
    if not (old.end_lp is null and upper(new.end_tier) = upper(old.end_tier)) then
      new.end_lp := old.end_lp;
    end if;
    new.end_tier := old.end_tier; new.end_division := old.end_division; new.end_src := coalesce(old.end_src, new.end_src);
  end if;
  new.total_games := coalesce(old.total_games, new.total_games);
  if (to_jsonb(new) - 'fetched_at') <> want then
    perform public.tft_set_lock_note(tg_op, tg_table_name, old.set_number, old.region);
  end if;
  if (to_jsonb(new) - 'fetched_at') = (to_jsonb(old) - 'fetched_at') then
    return null;
  end if;
  return new;
end
$$;

-- Pruefsumme einer Tabelle je Set und Region. Reihenfolge und Zeitzone egal; Zeiten in
-- ganzen Millisekunden abgeschnitten (die Kopie nach Supabase kennt nichts Feineres).
create or replace function public.tft_set_digest(p_set integer, p_region text, p_table text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog set timezone = 'UTC' as $$
declare
  cols text;
  r jsonb;
begin
  cols := case p_table
    when 'tft_player_set_rank' then 'puuid, region, peak_tier, peak_rank, peak_lp, floor(extract(epoch from peak_at) * 1000)::bigint, peak_src, last_tier, last_rank, last_lp, last_games, floor(extract(epoch from last_at) * 1000)::bigint, last_src, end_ok'
    when 'tft_player_marketvalue_snapshots' then 'puuid, region, snapshot_date, tier, rank, lp, games_played, base_value, final_value, rated'
    when 'tft_player_marketvalue_peaks' then 'puuid, region, snapshot_date, tier, rank, lp, base_value, final_value, sample_size'
    when 'tft_player_season_stats' then 'puuid, region, sample_size, round(avg_placement::numeric, 3), round(top4_rate::numeric, 4), round(top1_rate::numeric, 4), unique_comps'
  end;
  if cols is null then raise exception 'unbekannte Tabelle %', p_table; end if;
  execute format(
    $q$select jsonb_build_object('n', count(*), 'h', coalesce(sum(('x' || left(md5(jsonb_build_array(%s)::text), 15))::bit(60)::bigint), 0)::text)
         from public.%I where set_number = $1 and region = $2$q$, cols, p_table)
    into r using p_set, p_region;
  return r;
end
$$;

do $$
declare
  t text;
begin
  foreach t in array array['tft_player_set_rank', 'tft_player_marketvalue_snapshots', 'tft_player_marketvalue_peaks', 'tft_player_season_stats'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists tft_set_lock on public.%I', t);
      execute format('create trigger tft_set_lock before insert or update or delete on public.%I for each row execute function public.tft_set_lock()', t);
    end if;
  end loop;
  -- Tagesliste: nach 10 Tagen raeumt der Sammler auf (DELETE bleibt frei).
  if to_regclass('public.tft_ladder_daily') is not null then
    drop trigger if exists tft_set_lock on public.tft_ladder_daily;
    create trigger tft_set_lock before insert or update on public.tft_ladder_daily for each row execute function public.tft_set_lock();
  end if;
  if to_regclass('public.tft_player_rank_history') is not null then
    drop trigger if exists tft_rank_history_lock on public.tft_player_rank_history;
    create trigger tft_rank_history_lock before update or delete on public.tft_player_rank_history for each row execute function public.tft_rank_history_lock();
  end if;
  revoke all on function public.tft_set_locked(integer, text), public.tft_set_lock_note(text, text, integer, text),
    public.tft_set_lock(), public.tft_rank_history_lock(), public.tft_set_digest(integer, text, text) from public;
  -- Box: der Abschluss und die Vertraege laufen als metastats; entsperren darf nur postgres.
  if exists (select 1 from pg_roles where rolname = 'metastats') then
    grant execute on function public.tft_set_digest(integer, text, text) to metastats;
    grant select on public.tft_set_unlock_log to metastats;
    grant select on sequence public.tft_set_lock_rejects to metastats;
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.tft_set_unlock_log from anon, authenticated;
    revoke all on sequence public.tft_set_lock_rejects from anon, authenticated;
    revoke all on function public.tft_set_locked(integer, text), public.tft_set_lock_note(text, text, integer, text),
      public.tft_set_lock(), public.tft_rank_history_lock(), public.tft_set_digest(integer, text, text) from anon, authenticated;
    grant execute on function public.tft_set_digest(integer, text, text) to service_role;
  end if;
end $$;
