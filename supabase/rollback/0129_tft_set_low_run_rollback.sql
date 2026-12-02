-- Rueckbau 0129 (beide Datenbanken). Vorher: metastats-tft-low.timer aus und der Code ohne low_run auf der Box.
set lock_timeout = '5s';
alter table public.tft_set_region_state drop column if exists low_run;
