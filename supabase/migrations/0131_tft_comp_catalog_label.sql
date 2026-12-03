-- Adress-Name je Katalog-Comp (Plan 03.12.2026, Punkt 2, User „passt“ zum
-- einmaligen Adresswechsel): tft_comp_catalog_entry.label = die meistgespielte
-- eigene Familie der Comp (pickLabels in app/lib/tft-comp-catalog.mjs). Der Name
-- (comp_key) bleibt die Kennung fuer Gruppierung, Zeilen und Δ; Adresse,
-- canonical, Titel, Sitemap und Vorschaubild nutzen label. Gemessen 03.12.:
-- 9 von 40 Listen-Adressen nannten eine andere Carry als die Comp zeigt
-- (pentakill-locke → Kayle & Mordekaiser).
--
-- Nur Neues: eine leere Spalte und das Feld 'label' in den beiden Lese-
-- Funktionen (Rueckgabetyp jsonb unveraendert). Alte Kataloge haben label null,
-- die Seite nimmt dann wie bisher den Namen. Muss VOR dem Box-Code laufen, der
-- die Spalte schreibt.
-- Ausfuehren: node scripts/db-exec.mjs supabase/migrations/0131_tft_comp_catalog_label.sql
-- Rollback:   supabase/rollback/0131_tft_comp_catalog_label_rollback.sql

begin;
set local lock_timeout = '5s';

alter table public.tft_comp_catalog_entry add column if not exists label text;

create or replace function public.get_tft_comp_catalogs(p_set integer, p_patches text[])
returns table(catalog_id bigint, patch text, scope text, scope_key text, rules_version integer, hash text, built_at timestamptz, comps jsonb)
language sql
stable
as $$
  with pick as (
    select distinct on (c.patch) c.catalog_id, c.patch, c.scope, c.scope_key, c.rules_version, c.hash, c.built_at
    from public.tft_comp_catalog c
    where c.set_number = p_set and c.patch = any(p_patches)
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

create or replace function public.get_tft_comp_catalog_window(p_set integer, p_start date, p_end date, p_patches text[] default null)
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
      where c.set_number = p_set and (c.scope = 'patch' or p_end is null or c.day <= p_end)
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

-- Selbstpruefung: Spalte da, beide Funktionen liefern 'label', Rechte wie vorher.
do $$
declare
  src text;
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'tft_comp_catalog_entry' and column_name = 'label') then
    raise exception 'Spalte label fehlt';
  end if;
  foreach src in array array['get_tft_comp_catalogs', 'get_tft_comp_catalog_window'] loop
    if not exists (select 1 from pg_proc where proname = src and prosrc like '%''label'', e.label%') then
      raise exception '% liefert label nicht', src;
    end if;
    if has_function_privilege('anon', (select oid from pg_proc where proname = src limit 1), 'execute') then
      raise exception '% fuer anon ausfuehrbar', src;
    end if;
  end loop;
end $$;

commit;
