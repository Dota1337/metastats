-- 0139: bis wohin die Spiele eines TFT-Spielers bei Riot durchgesehen sind.
--
-- BEIDE DATENBANKEN:
--   Supabase: node scripts/apply-migrations.mjs 0139
--   Box:      psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f 0139_fetch_state_checked_until.sql
--
-- User 20.12.2026: „Der Auffrischer soll immer nur die Spielhistorie eines Sets laden bzw. in
-- unserer Datenbank mit einer Aktualisierung nur die neuen Games hinzufügen.“ Bisher fragte jede
-- Auffrischung wieder ab dem Set-Start und lud Spiele ohne Wertung (Double Up, Hyper Roll), die nie
-- gespeichert werden, jedes Mal neu. checked_until = Beginn der letzten Durchsicht, bei der jedes
-- Spiel geladen werden konnte; die naechste fragt nur ab dort (app/lib/tft-history-window.mjs).
-- Leer = noch nie vollstaendig durchgesehen → ab Set-Start.

set lock_timeout = '5s';

alter table public.tft_player_fetch_state
  add column if not exists checked_until timestamptz;

notify pgrst, 'reload schema';
