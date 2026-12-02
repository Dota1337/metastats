-- Rueckbau 0128 (beide Datenbanken): Sperre weg, Daten bleiben unveraendert.
set lock_timeout = '5s';
do $$
declare
  t text;
begin
  foreach t in array array['tft_player_set_rank', 'tft_player_marketvalue_snapshots', 'tft_player_marketvalue_peaks', 'tft_player_season_stats', 'tft_ladder_daily'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists tft_set_lock on public.%I', t);
    end if;
  end loop;
  if to_regclass('public.tft_player_rank_history') is not null then
    drop trigger if exists tft_rank_history_lock on public.tft_player_rank_history;
  end if;
end $$;
drop function if exists public.tft_set_digest(integer, text, text);
drop function if exists public.tft_rank_history_lock();
drop function if exists public.tft_set_lock();
drop function if exists public.tft_set_lock_note(text, text, integer, text);
drop function if exists public.tft_set_locked(integer, text);
drop table if exists public.tft_set_unlock_log;
drop sequence if exists public.tft_set_lock_rejects;
alter table public.tft_set_region_state drop column if exists digest;
