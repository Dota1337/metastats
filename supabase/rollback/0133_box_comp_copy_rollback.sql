-- Rueckweg zu 0133 (HETZNER-LOCAL-PG ONLY — NICHT auf Supabase).
-- ERST die Vorabrechnung vom Box-Weg nehmen: PRECOMPUTE_ON_BOX=0 in
-- /etc/metastats-crawler/env (oder den Code zuruecknehmen). Sonst laeuft der
-- naechste Lauf ohne Schema im Schonmodus und die schweren Comp-Listen
-- behalten den Vortag.
-- Ausfuehren auf der Box:
--   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f supabase/rollback/0133_box_comp_copy_rollback.sql

set lock_timeout = '5s';

drop schema if exists supa_copy cascade;
