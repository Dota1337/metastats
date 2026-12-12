-- Katalog-Fassung 2: Comps nach dem MetaTFT-Verfahren (User 12.12.2026, Plan
-- .claude/plan-current.md „P2 Feinplan“). Eine Version der Fassung 2 traegt die
-- typischen Bretter (Schwerpunkte), nach denen der Sammler jedes Brett zuordnet.
--
-- Nur Neues:
--   * tft_comp_catalog.model jsonb       — Spalten des Fingerabdrucks + Startwert (nur Fassung 2)
--   * tft_comp_catalog_entry.centroids jsonb — gerundete Teil-Schwerpunkte je Comp (nur Fassung 2)
--   * tft_comp_catalog_entry.pos int     — Bau-Reihenfolge (bei gleichem Abstand gewinnt die fruehere Comp)
--   * die beiden Lese-Funktionen bekommen p_rules_version (Standard 1): die Seite
--     liest weiter Fassung 1, bis sie per Parameter umgestellt wird. Die alte
--     Signatur wird geloescht statt ueberladen — sonst antwortet PostgREST auf
--     den Aufruf mit 4 benannten Parametern PGRST203 (Lehre aus 0095/0098).
-- Fassung 1 schreibt und liest wie vorher; der Box-Code liest die neuen Spalten
-- ueber to_jsonb und laeuft vor und nach dieser Migration.
-- Ausfuehren: node scripts/db-exec.mjs supabase/migrations/0134_tft_comp_catalog_fassung2.sql
-- Rollback:   supabase/rollback/0134_tft_comp_catalog_fassung2_rollback.sql

begin;
set local lock_timeout = '5s';

alter table public.tft_comp_catalog add column if not exists model jsonb;
alter table public.tft_comp_catalog_entry add column if not exists centroids jsonb;
alter table public.tft_comp_catalog_entry add column if not exists pos integer;

drop function if exists public.get_tft_comp_catalogs(integer, text[]);
create function public.get_tft_comp_catalogs(p_set integer, p_patches text[], p_rules_version integer default 1)
returns table(catalog_id bigint, patch text, scope text, scope_key text, rules_version integer, hash text, built_at timestamptz, comps jsonb)
language sql
stable
as $$
  with pick as (
    select distinct on (c.patch) c.catalog_id, c.patch, c.scope, c.scope_key, c.rules_version, c.hash, c.built_at
    from public.tft_comp_catalog c
    where c.set_number = p_set and c.patch = any(p_patches) and c.rules_version = coalesce(p_rules_version, 1)
    order by c.patch, (c.scope = 'day') desc, c.day desc nulls last, c.built_at desc
  )
  select p.catalog_id, p.patch, p.scope, p.scope_key, p.rules_version, p.hash, p.built_at,
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'key', e.comp_key, 'core', e.core, 'reroll', e.reroll, 'carries', e.carries,
                    'targetLevel', e.target_level, 'members', e.members, 'adopted', e.adopted, 'games', e.games,
                    'label', e.label)
                  order by e.games desc, e.comp_key collate "C")
           from public.tft_comp_catalog_entry e where e.catalog_id = p.catalog_id
         ), '[]'::jsonb)
  from pick p
$$;
revoke all on function public.get_tft_comp_catalogs(p_set integer, p_patches text[], p_rules_version integer) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_catalogs(p_set integer, p_patches text[], p_rules_version integer) to service_role;

drop function if exists public.get_tft_comp_catalog_window(integer, date, date, text[]);
create function public.get_tft_comp_catalog_window(p_set integer, p_start date, p_end date, p_patches text[] default null, p_rules_version integer default 1)
returns table(patch text, catalog_id bigint, catalog_patch text, scope text, scope_key text, rules_version integer, hash text, comps jsonb)
language sql
stable
as $$
  with lab as (
    select unnest(coalesce(p_patches, (
      select array_agg(distinct m.patch)
      from public.tft_daily_crawl_meta m
      where m.set_number = p_set and m.day between coalesce(p_start, p_end, current_date) and coalesce(p_end, current_date)
    ))) as patch
  ),
  pick as (
    select l.patch, c.catalog_id, c.patch as catalog_patch, c.scope, c.scope_key, c.rules_version, c.hash
    from lab l
    left join lateral (
      select c.*
      from public.tft_comp_catalog c
      where c.set_number = p_set and c.rules_version = coalesce(p_rules_version, 1)
        and (c.scope = 'patch' or p_end is null or c.day <= p_end)
      order by (c.patch = l.patch) desc,
               (c.patch = regexp_replace(l.patch, '[a-z]$', '')) desc,
               (c.scope = 'day') desc, c.day desc nulls last, c.built_at desc, c.catalog_id desc
      limit 1
    ) c on true
  )
  select p.patch, p.catalog_id, p.catalog_patch, p.scope, p.scope_key, p.rules_version, p.hash,
         case when p.catalog_id is null then null else coalesce((
           select jsonb_agg(jsonb_build_object(
                    'key', e.comp_key, 'core', e.core, 'reroll', e.reroll, 'carries', e.carries,
                    'targetLevel', e.target_level, 'members', e.members, 'adopted', e.adopted, 'games', e.games,
                    'label', e.label)
                  order by e.games desc, e.comp_key collate "C")
           from public.tft_comp_catalog_entry e where e.catalog_id = p.catalog_id
         ), '[]'::jsonb) end
  from pick p
$$;
revoke all on function public.get_tft_comp_catalog_window(p_set integer, p_start date, p_end date, p_patches text[], p_rules_version integer) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_catalog_window(p_set integer, p_start date, p_end date, p_patches text[], p_rules_version integer) to service_role;

-- Selbstpruefung: Spalten da, je Funktion genau EINE Signatur (keine Ueberladung),
-- Fassungs-Filter und label drin, Rechte nur fuer service_role.
do $$
declare
  src text;
  n int;
  fid oid;
begin
  if (select count(*) from information_schema.columns where table_schema = 'public'
        and ((table_name = 'tft_comp_catalog' and column_name = 'model')
          or (table_name = 'tft_comp_catalog_entry' and column_name in ('centroids', 'pos')))) <> 3 then
    raise exception 'Spalten model/centroids/pos fehlen';
  end if;
  foreach src in array array['get_tft_comp_catalogs', 'get_tft_comp_catalog_window'] loop
    select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = src;
    if n <> 1 then raise exception '% hat % Signaturen statt 1', src, n; end if;
    select p.oid into fid from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = src;
    if (select prosrc from pg_proc where oid = fid) not like '%rules_version = coalesce(p_rules_version, 1)%' then
      raise exception '% filtert die Fassung nicht', src;
    end if;
    if (select prosrc from pg_proc where oid = fid) not like '%''label'', e.label%' then
      raise exception '% liefert label nicht', src;
    end if;
    if has_function_privilege('anon', fid, 'execute') or has_function_privilege('authenticated', fid, 'execute')
       or not has_function_privilege('service_role', fid, 'execute') then
      raise exception '% Rechte falsch', src;
    end if;
  end loop;
end $$;

commit;
