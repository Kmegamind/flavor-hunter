-- Region tile hue on the app catalog table (issue #235; docs/features/11-data-model.md AC-11-41, serving
-- docs/features/02-today.md AC-02-38; docs/DESIGN.md 4.6).
--
-- public.dishes (<- marts.dim_dish) gains one column, at the end and in the mart's order (contract:
-- pipeline/dbt/models/marts/README.md; publish refuses differing columns):
--   region_tile_hue  smallint, nullable, check 0-359: the hue of the dish's cuisine region from the dbt seed
--                    region_hues (data/seed/places/region_hues.csv). Every published dish has one (dbt tests:
--                    every dim_dish region has a seed row, the mart column is not null); it is null on existing rows
--                    only until the next publish, and the app then keeps the per-place hash fallback. Display only:
--                    the app tints the dish tile with it; no ranking or dietary code reads it.
--
-- Re-runnable: `add column if not exists`, and the check constraint is added only when missing. No explicit
-- transaction control: the runners (flavor_pipeline.migrate, the Supabase CLI) wrap each file in one transaction.
--
-- This migration deletes no row and rewrites no value; dietary statuses, allergens, composition,
-- hidden_ingredient_risks and row level security are untouched. Postgres 15 compatible.

alter table public.dishes
    add column if not exists region_tile_hue smallint;

do $$
begin
    if not exists (
        select 1 from pg_constraint
         where conname = 'dishes_region_tile_hue_range'
           and conrelid = 'public.dishes'::regclass
    ) then
        alter table public.dishes
            add constraint dishes_region_tile_hue_range check (region_tile_hue between 0 and 359);
    end if;
end;
$$;

comment on column public.dishes.region_tile_hue is
    'Tile hue (0-359) of the dish''s cuisine region from the seed region_hues (AC-11-41); display only.';
