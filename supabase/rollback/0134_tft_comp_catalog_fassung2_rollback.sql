-- Rueckweg zu 0134: Lese-Funktionen wieder mit den alten Signaturen (ohne
-- p_rules_version), aber mit festem Filter rules_version = 1 — NICHT 0131 wortgleich:
-- sonst laesen Seite und alter Box-Code eine vorhandene Fassung-2-Version als
-- neueste (architect 12.12.2026, A5).
-- Reihenfolge: Box-Env COMP_CATALOG_FASSUNG raus und Box-Code zurueck, Vercel-Code
-- zurueck (ruft die Funktionen sonst mit p_rules_version), dann dieses Skript.
-- Die Spalten model/centroids/pos werden nur entfernt, wenn es keine Version der
-- Fassung 2 gibt (sonst gingen deren Schwerpunkte verloren); Versionen der
-- Fassung 2 lassen sich wegen gezaehlter Tage nicht loeschen (FK RESTRICT, 0101).
-- Ausfuehren: node scripts/db-exec.mjs supabase/rollback/0134_tft_comp_catalog_fassung2_rollback.sql

begin;
set local lock_timeout = '5s';

drop function if exists public.get_tft_comp_catalogs(integer, text[], integer);
create function public.get_tft_comp_catalogs(p_set integer, p_patches text[])
returns table(catalog_id bigint, patch text, scope text, scope_key text, rules_version integer, hash text, built_at timestamptz, comps jsonb)
language sql
stable
as $$
  with pick as (
    select distinct on (c.patch) c.catalog_id, c.patch, c.scope, c.scope_key, c.rules_version, c.hash, c.built_at
    from public.tft_comp_catalog c
    where c.set_number = p_set and c.patch = any(p_patches) and c.rules_version = 1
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
revoke all on function public.get_tft_comp_catalogs(p_set integer, p_patches text[]) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_catalogs(p_set integer, p_patches text[]) to service_role;

drop function if exists public.get_tft_comp_catalog_window(integer, date, date, text[], integer);
create function public.get_tft_comp_catalog_window(p_set integer, p_start date, p_end date, p_patches text[] default null)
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
      where c.set_number = p_set and c.rules_version = 1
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
revoke all on function public.get_tft_comp_catalog_window(p_set integer, p_start date, p_end date, p_patches text[]) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_catalog_window(p_set integer, p_start date, p_end date, p_patches text[]) to service_role;

do $$
begin
  if exists (select 1 from public.tft_comp_catalog where rules_version <> 1) then
    raise notice 'Fassung-2-Versionen vorhanden — Spalten model/centroids/pos bleiben';
  else
    alter table public.tft_comp_catalog drop column if exists model;
    alter table public.tft_comp_catalog_entry drop column if exists centroids;
    alter table public.tft_comp_catalog_entry drop column if exists pos;
  end if;
end $$;

commit;
