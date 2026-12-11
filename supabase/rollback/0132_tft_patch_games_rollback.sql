-- Rueckweg zu 0132: Funktion weg. Vorher den Leser der Seite zuruecknehmen
-- (app/lib/tft-patch-games.ts) — ohne Funktion zeigt die Patch-Liste „—“.
-- Ausfuehren: node scripts/db-exec.mjs supabase/rollback/0132_tft_patch_games_rollback.sql

begin;
set local lock_timeout = '5s';

drop function if exists public.get_tft_patch_games(integer);

commit;
