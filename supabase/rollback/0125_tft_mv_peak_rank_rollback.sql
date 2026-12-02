-- Rueckbau 0125: Spalten des hoechsten Rangs entfernen (Inhalt geht verloren,
-- laesst sich aber jederzeit mit freeze-marketvalue-peaks.mjs --set N --full
-- aus den Snapshots neu rechnen, solange die Snapshots stehen).
set lock_timeout = '5s';

alter table public.tft_player_marketvalue_peaks
  drop column if exists peak_rank_tier,
  drop column if exists peak_rank_division,
  drop column if exists peak_rank_lp,
  drop column if exists peak_rank_date;
