-- Rollback 0139 (beide Datenbanken). Erst den Code zuruecknehmen, er schreibt die Spalte.
set lock_timeout = '5s';
alter table public.tft_player_fetch_state drop column if exists checked_until;
