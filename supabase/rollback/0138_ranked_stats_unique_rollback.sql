-- Rollback 0138. Erst den Code zuruecknehmen: ohne Index scheitert sein Speichern wieder.
set lock_timeout = '5s';
drop index if exists public.ranked_stats_player_queue_key;
notify pgrst, 'reload schema';
