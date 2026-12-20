-- Rollback 0137. Reihenfolge: LADDER_COUNTS=0 (Vercel + /etc/metastats-crawler/env) → Timer
-- metastats-tft-ladder-counts.timer aus → Code zurueck (git revert) → DIESE Datei.
set lock_timeout = '5s';
drop table if exists public.tft_ladder_counts;
notify pgrst, 'reload schema';
