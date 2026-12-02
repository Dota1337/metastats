-- Rueckbau 0126 (beide Datenbanken). Vorher: metastats-tft-apex.timer aus, SET_RANK_READ=0.
-- tft_player_set_rank haelt ab Set 19 Hoechststaende, die Riot nicht mehr herausgibt —
-- vor dem Loeschen sichern (\copy … to program 'zstd -o …').
set lock_timeout = '5s';
drop function if exists public.tft_set_rank_observe(jsonb, integer, boolean);
drop function if exists public.tft_set_closed(integer, text);
drop function if exists public.tft_rank_beats(text, text, integer, text, text, integer);
drop function if exists public.tft_rank_score(text, text, integer);
drop table if exists public.tft_player_set_rank;
drop table if exists public.tft_set_region_state;
