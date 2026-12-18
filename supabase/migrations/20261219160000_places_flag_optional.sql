-- A place may have no flag (AC-06-12): marts.dim_place.flag_emoji is null when
-- data/seed/places/place_overrides.csv sets flag = none, and screens then show the neutral location icon.
alter table public.places alter column flag_emoji drop not null;
