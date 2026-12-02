-- 0129: Vermerk der einmaligen Erfassung Eisen–Platin je Set und Region.
--
-- BEIDE DATENBANKEN (Supabase zuerst: der 15-Minuten-Sammler kopiert die Zeilen dorthin):
--   Supabase: node scripts/apply-migrations.mjs 0129
--   Box:      psql … -X -v ON_ERROR_STOP=1 --single-transaction -f 0129_tft_set_low_run.sql
--
-- Geschrieben von scripts/collect-tft-low.mjs, gelesen beim Abschluss
-- (scripts/lib/tft-set-close.mjs markEnd): nur ein vollstaendiger B-Lauf kurz vor
-- dem Reset macht die Staende unter Smaragd zum Endrang.
--
-- Additiv. Rueckbau: supabase/rollback/0129_tft_set_low_run_rollback.sql
set lock_timeout = '5s';

alter table public.tft_set_region_state add column if not exists low_run jsonb;
