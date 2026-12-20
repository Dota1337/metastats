-- 0138: ein Rang je Spieler und Warteschlange (Aktualisieren-Knopf, Plan 20.12.2026 (2)).
--
-- /api/summoner speichert Raenge mit ON CONFLICT (player_id, queue_type). Den passenden
-- eindeutigen Index gab es nie (gemessen 20.12.2026: nur der Primaerschluessel), also scheiterte
-- das Speichern still: der frisch geholte Rang war beim naechsten Laden wieder der alte.
-- Vorher doppelte Zeilen weg (20.12.2026: 3.964 Zeilen, 3.962 Paare), die juengste bleibt.
-- Nur Supabase: ranked_stats gibt es auf der Box nicht.

set lock_timeout = '5s';

delete from public.ranked_stats a
 using public.ranked_stats b
 where a.player_id = b.player_id and a.queue_type = b.queue_type
   and (coalesce(a.updated_at, 'epoch'), a.id::text) < (coalesce(b.updated_at, 'epoch'), b.id::text);

create unique index if not exists ranked_stats_player_queue_key
  on public.ranked_stats (player_id, queue_type);

notify pgrst, 'reload schema';
