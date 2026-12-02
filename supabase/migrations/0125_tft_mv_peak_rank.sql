-- 0125: Hoechster Rang je Spieler und Set neben dem hoechsten Marktwert.
--
-- WARUM: User 02.12.2026 zum Set-Wechsel: „Solange bei den Spielern das hoechste
-- Rating + der hoechste Marktwert gespeichert ist, ist das Set abgeschlossen.“
-- tft_player_marketvalue_peaks hielt bisher nur Rang/LP der Zeile mit dem
-- hoechsten Marktwert — das ist bei ~11 % der Spieler nicht ihr hoechster Rang.
-- tft_player_rank_history fuellt sich nur beim Profil-Aufruf (Set 18: 715 Zeilen).
-- Die Spalten fuellt scripts/freeze-marketvalue-peaks.mjs (nur nach oben).
--
-- Additiv, nullable, ohne Default: reine Katalog-Aenderung.
-- Rueckbau: supabase/rollback/0125_tft_mv_peak_rank_rollback.sql
set lock_timeout = '5s';

alter table public.tft_player_marketvalue_peaks
  add column if not exists peak_rank_tier     text,
  add column if not exists peak_rank_division text,
  add column if not exists peak_rank_lp       integer,
  add column if not exists peak_rank_date     date;
