-- Rollback 0130. Der Code laeuft auch ohne (Leser fallen auf for_diff zurueck,
-- precompute-comp-windows.mjs schreibt totals nur, wenn die Spalte da ist).
begin;
set local lock_timeout = '5s';
drop function public.get_tft_comp_totals(text[], text[], integer, text, integer, date);
drop function public.get_tft_comp_list_precomputed_v2(text, integer, text, text, integer, date);
alter table public.tft_comp_list_precomputed drop column totals;
alter table public.tft_daily_crawl_meta drop column rest_boards;
commit;
notify pgrst, 'reload schema';
