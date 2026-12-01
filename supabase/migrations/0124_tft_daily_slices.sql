-- 0124: TFT-Statistik in 3-Stunden-Stuecken (Plan .claude/plan-current.md, Teil 3).
--
-- WARUM: Tagsueber sammelt ein Stueck-Lauf (metastats-tft-slice.service) den
-- laufenden Tag D in Etappen und schreibt ihn als Teilstand in dieselben
-- tft_daily_*-Tabellen. Der Nachtlauf schreibt D danach vollstaendig und raeumt
-- die Stueck-Zeilen weg.
--
-- Alles additiv:
--  * tft_daily_slice_meta — Teilstand je Region×Rang×Tag (eine Zeile, die das
--    letzte Stueck ueberschreibt). Bewusst NICHT tft_daily_crawl_meta: dort
--    zaehlt jede Zeile als „voller Tag“ (22 Leser, u. a. fullDayComplete,
--    Katalog-Tage, Meta-Puls). Ein Teilstand darf dort nie stehen
--    (metastats-architect 01.12.2026).
--  * run_id an den sechs Tabellen, die bisher nur per upsert ueberschrieben
--    wurden. Der Writer raeumt danach Zeilen anderer Laeufe weg (wie 0101 bei
--    den Comp-Tabellen) — sonst blieben Zeilen eines Stuecks stehen, die der
--    Nachtlauf nicht mehr hat (andere Spieler-Stichprobe, anderer Patch-Name).
--
-- Rueckweg: supabase/rollback/0124_tft_daily_slices_rollback.sql
-- (erst NACH dem Code-Rueckbau: der Writer schickt run_id in jeder Zeile).

begin;
set local lock_timeout = '5s';

create table if not exists public.tft_daily_slice_meta (
  region text not null,
  bucket text not null,
  day date not null,
  set_number integer not null,
  patch text not null,
  matches_analyzed integer not null default 0,
  matches_skipped integer not null default 0,
  participants integer not null default 0,
  -- Zeitpunkt des Stuecks (fuer „Stand HH:MM“ auf der Seite).
  slice_at timestamptz not null default now(),
  -- run_id der Zeilen dieses Stuecks in den Tagestabellen.
  run_id text not null,
  primary key (region, bucket, day)
);
create index if not exists idx_tft_daily_slice_meta_day
  on public.tft_daily_slice_meta (day);

alter table public.tft_daily_slice_meta enable row level security;
-- Keine Lese-Regel: wie tft_daily_crawl_meta (gemessen 02.12.2026: anon ohne
-- select, keine Policy) liest nur der Dienst-Schluessel. Eine zuerst angelegte
-- Regel "anon read" wird hier wieder entfernt.
drop policy if exists "anon read" on public.tft_daily_slice_meta;

alter table public.tft_daily_unit_stats add column if not exists run_id text;
alter table public.tft_daily_item_stats add column if not exists run_id text;
alter table public.tft_daily_trait_stats add column if not exists run_id text;
alter table public.tft_daily_trait_unitcount_stats add column if not exists run_id text;
alter table public.tft_daily_unit_top_items add column if not exists run_id text;
alter table public.tft_daily_unit_builds add column if not exists run_id text;

commit;
