-- Rollback 0136. Reihenfolge: PROFILE_BANNERS=0 + Redeploy → Code zurueck
-- (git revert) → erst wenn keine alte Version mehr laeuft, DIESE Datei.
-- Die gewaehlten Banner sind danach weg; die Riot-Anmeldung ist nicht betroffen.
set lock_timeout = '5s';
drop index if exists public.user_riot_links_lol_puuid_key;
alter table public.user_riot_links
  drop constraint if exists user_riot_links_banner_format,
  drop column if exists banner_tft,
  drop column if exists banner_lol,
  drop column if exists lol_puuid,
  drop column if exists names_checked_at;
notify pgrst, 'reload schema';
