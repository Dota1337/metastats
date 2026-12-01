-- Rueckbau 0124 (3-Stunden-Stuecke, Teil 3).
-- Vorher: TFT_SLICES=off auf der Box, metastats-tft-slice.timer aus, und den
-- Writer-Stand ohne run_id/slice_meta deployen — sonst schreibt der Nachtlauf
-- in Spalten, die es nicht mehr gibt.
-- Stueck-Zeilen eines noch nicht abgeschlossenen Tages zuerst entfernen, sonst
-- bleiben sie nach dem Loeschen der Kennzeichnung als scheinbar volle Werte stehen.
begin;
set local lock_timeout = '5s';

delete from public.tft_daily_unit_stats t using public.tft_daily_slice_meta s
  where t.region = s.region and t.day = s.day and t.run_id = s.run_id;
delete from public.tft_daily_item_stats t using public.tft_daily_slice_meta s
  where t.region = s.region and t.day = s.day and t.run_id = s.run_id;
delete from public.tft_daily_trait_stats t using public.tft_daily_slice_meta s
  where t.region = s.region and t.day = s.day and t.run_id = s.run_id;
delete from public.tft_daily_trait_unitcount_stats t using public.tft_daily_slice_meta s
  where t.region = s.region and t.day = s.day and t.run_id = s.run_id;
delete from public.tft_daily_unit_top_items t using public.tft_daily_slice_meta s
  where t.region = s.region and t.day = s.day and t.run_id = s.run_id;
delete from public.tft_daily_unit_builds t using public.tft_daily_slice_meta s
  where t.region = s.region and t.day = s.day and t.run_id = s.run_id;
delete from public.tft_daily_comp_stats t using public.tft_daily_slice_meta s
  where t.region = s.region and t.day = s.day and t.run_id = s.run_id;
delete from public.tft_daily_comp_pairs t using public.tft_daily_slice_meta s
  where t.region = s.region and t.day = s.day and t.run_id = s.run_id;
delete from public.tft_daily_comp_outcome t using public.tft_daily_slice_meta s
  where t.region = s.region and t.day = s.day and t.run_id = s.run_id;

drop table if exists public.tft_daily_slice_meta;

alter table public.tft_daily_unit_stats drop column if exists run_id;
alter table public.tft_daily_item_stats drop column if exists run_id;
alter table public.tft_daily_trait_stats drop column if exists run_id;
alter table public.tft_daily_trait_unitcount_stats drop column if exists run_id;
alter table public.tft_daily_unit_top_items drop column if exists run_id;
alter table public.tft_daily_unit_builds drop column if exists run_id;

commit;
