-- 0137: Zaehlwerte der TFT-Rangliste je Region (Platz im Spielerkopf, Plan 20.12.2026 (2)).
--
-- Keine Spieler, nur Zahlen: je Region und Teil eine Zeile, counts traegt je Stufe die Verteilung
-- der LP (Form und Rechnung: app/lib/tft-ladder-place.mjs).
--   apex  Challenger bis Master   alle 15 min   scripts/collect-tft-apex.mjs
--   high  Diamant bis Smaragd     04:30 UTC     scripts/collect-tft-ladder.mjs
--   low   Platin bis Eisen        00:12 UTC     scripts/collect-tft-low.mjs --count
-- Schluessel mit Set: altes und neues Set mischen sich nie, und der letzte Stand eines beendeten
-- Sets bleibt stehen. slot dient dem Waechter (Vertrag tft/ladder-counts, Pruefart coverage).
--
-- Nur Supabase: gelesen wird dort (/api/tft/summoner), keine Box-Zwillingsmigration.

set lock_timeout = '5s';

create table if not exists public.tft_ladder_counts (
  set_number integer     not null,
  region     text        not null,
  part       text        not null check (part in ('apex', 'high', 'low')),
  slot       text        generated always as (region || '_' || part) stored,
  players    integer     not null check (players >= 0),
  counts     jsonb       not null,
  capped     boolean     not null default false,
  counted_at timestamptz not null default now(),
  primary key (set_number, region, part)
);

alter table public.tft_ladder_counts enable row level security;
revoke all on public.tft_ladder_counts from anon, authenticated;

notify pgrst, 'reload schema';
