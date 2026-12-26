-- family on the app catalog table, and the version_id fill triggers keep to catalog rows (issue #284;
-- docs/features/12-taste-model.md AC-12-23, AC-12-24; docs/features/11-data-model.md AC-11-44, AC-11-48, AC-11-49).
--
-- 1. public.dishes (<- marts.dim_dish) gains one nullable text column, at the end and in the mart's order (contract:
--    pipeline/dbt/models/marts/README.md; publish refuses differing columns):
--      family  eat_format + U+00B7 + main_ingredient, or eat_format alone when main_ingredient is `varies`; null when
--              eat_format is null, and for every existing row until the next publish. A ranking input (P(eaten),
--              Today's one-pick-per-family rule, the card-stack order); it reaches no dietary table.
--
-- 2. The two #265 trigger functions (20261225200000_version_id_common_version.sql) are REPLACED (same names, same
--    triggers) so the common-version lookup only picks a `source = 'catalog'` row. A relabel_pending dish is never
--    recommended (AC-11-49 [safety]), so no answer may be stored against it by default. Unchanged otherwise:
--      - the writer sends a version_id                       -> kept as sent;
--      - the dish's concept has a catalog common version     -> that version's dish id;
--      - no catalog common version, or no catalog row at all -> the dish id itself (never null, AC-12-02).
--    The triggers fire on INSERT only, so no existing row is touched.
--
-- This migration deletes no row and rewrites no value; dietary statuses, allergens, composition,
-- hidden_ingredient_risks and row level security are untouched. Postgres 15 compatible.

alter table public.dishes
    add column family text;

comment on column public.dishes.family is
    'eat_format + U+00B7 + main_ingredient, or eat_format alone for varies (AC-12-23); null without a relabel row.';

create or replace function public.fill_version_id_from_dish() returns trigger
    language plpgsql
    set search_path = ''
as $$
begin
    if new.version_id is null then
        select c.dish_id into new.version_id
          from public.dishes d
          join public.dishes c
            on c.concept_id = d.concept_id and c.is_common_version and c.source = 'catalog'
         where d.dish_id = new.dish_id
         order by c.dish_id
         limit 1;
        new.version_id := coalesce(new.version_id, new.dish_id);
    end if;
    return new;
end;
$$;
revoke all on function public.fill_version_id_from_dish() from public, anon, authenticated;

-- Feedback has no dish id of its own: the version is the catalog common version of the meal log dish's concept.
create or replace function public.feedback_fill_version_id() returns trigger
    language plpgsql
    set search_path = ''
as $$
declare
    meal_dish text;
begin
    if new.version_id is null then
        select m.dish_id into meal_dish
          from public.meal_logs m
         where m.id = new.meal_log_id and m.user_id = new.user_id;
        if meal_dish is not null then
            select c.dish_id into new.version_id
              from public.dishes d
              join public.dishes c
                on c.concept_id = d.concept_id and c.is_common_version and c.source = 'catalog'
             where d.dish_id = meal_dish
             order by c.dish_id
             limit 1;
            new.version_id := coalesce(new.version_id, meal_dish);
        end if;
    end if;
    return new;
end;
$$;
revoke all on function public.feedback_fill_version_id() from public, anon, authenticated;
