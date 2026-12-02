-- Rueckbau 0127 (nur Supabase).
set lock_timeout = '5s';
alter table public.tft_player_rank_history
  drop column if exists peak_src,
  drop column if exists end_src,
  drop column if exists peak_checked_at,
  drop column if exists peak_check;
