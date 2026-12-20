-- 0136: Banner im Spielerkopf (Profil bearbeiten, Plan 20.12.2026).
--
-- banner_tft / banner_lol: Kennung aus app/lib/profile-banners.ts, null = keins.
--   Die Liste steht im Code (Kennungen werden nie umbenannt); hier nur das Format.
-- lol_puuid: Kennung des LoL-Kontos mit RIOT_API_KEY aufgeloest (by-riot-id).
--   Darueber findet /api/summoner das Banner — nie ueber den Namen, der den
--   Besitzer wechseln kann. puuids haengen an der Riot-App des Schluessels:
--   wechselt die App, holt die Auffrischung (riot-link-refresh.ts) sie neu.
--   rso_puuid bleibt unangetastet und wird weiterhin nie mit Spieldaten verbunden.
-- names_checked_at: letzte Auffrischung von Name, LoL-Server und lol_puuid;
--   belegt sie zugleich (hoechstens einmal je 24 h, auch bei mehreren Tabs).
--
-- Rechte unveraendert (0123): RLS an, anon/authenticated ohne Rechte.
-- Die Anmeldung liest diese Spalten nicht (COLS in riot-rso-server.ts).
-- Keine Box-Zwillingsmigration: user_riot_links gibt es nur auf Supabase.

set lock_timeout = '5s';

alter table public.user_riot_links
  add column if not exists banner_tft       text,
  add column if not exists banner_lol       text,
  add column if not exists lol_puuid        text,
  add column if not exists names_checked_at timestamptz;

alter table public.user_riot_links
  drop constraint if exists user_riot_links_banner_format;
alter table public.user_riot_links
  add constraint user_riot_links_banner_format check (
    (banner_tft is null or banner_tft ~ '^tft-[a-z0-9-]{1,40}$')
    and (banner_lol is null or banner_lol ~ '^lol-[a-z0-9-]{1,40}$')
  );

create unique index if not exists user_riot_links_lol_puuid_key
  on public.user_riot_links (lol_puuid);

notify pgrst, 'reload schema';
