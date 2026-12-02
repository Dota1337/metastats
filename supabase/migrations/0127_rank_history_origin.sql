-- 0127: Herkunft des Hoechst- und Endrangs + Merker der einmaligen Hoechstrang-Pruefung.
--
-- NUR SUPABASE (tft_player_rank_history gibt es nur dort).
--
-- peak_src/end_src: 'riot', 'metatft' oder 'dakgg'; leer = wie `source` (Bestand).
-- peak_checked_at: der Hoechstrang eines beendeten Sets wurde einmal gegen Riot,
--   MetaTFT und den dak.gg-Verlauf geprueft (hoechster Wert gewinnt). Danach darf
--   er nicht mehr steigen (Sperre 0128).
-- peak_check: Ergebnis der Pruefung. 'ok' = der fremde Verlauf enthaelt unseren
--   Riot-Stand; 'pruefen' = kein gemeinsamer Stand gefunden, nichts geaendert.
set lock_timeout = '5s';
alter table public.tft_player_rank_history
  add column if not exists peak_src text,
  add column if not exists end_src text,
  add column if not exists peak_checked_at timestamptz,
  add column if not exists peak_check text;
