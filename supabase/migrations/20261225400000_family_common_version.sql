-- family and the derived shown common version on the app catalog table, and the version_id fill triggers read the
-- shown common version (issue #284; docs/features/12-taste-model.md AC-12-23, AC-12-24;
-- docs/features/11-data-model.md AC-11-44, AC-11-48, AC-11-49, AC-11-53).
--
-- 1. public.dishes (<- marts.dim_dish) gains two columns, at the end and in the mart's order (contract:
--    pipeline/dbt/models/marts/README.md; publish refuses differing columns):
--      family                text, nullable: eat_format + U+00B7 + main_ingredient, or eat_format alone when
--                            main_ingredient is `varies`; null when eat_format is null, and for every existing row
--                            until the next publish. A ranking input (P(eaten), Today's one-pick-per-family rule, the
--                            card-stack order); it reaches no dietary table.
--      shown_common_version  boolean, not null, default false: derived by dbt on every build (AC-11-53): the
--                            concept's delivered is_common_version row when it is a catalog row, else the concept's
--                            catalog `<concept>/ref` row. The version Today and Swipe show without a version_choice
--                            (AC-12-24). is_common_version stays as delivered and is not read for that any more.
--                            The default also lets test seeds omit the column.
--
-- 1b. Backfill (AC-11-53, coordinator default 2026-12-25): the rows already in public.dishes get shown_common_version
--    from exactly the dbt rule, over `source = 'catalog'` rows only, so Today and Swipe are not empty between this
--    migration and the next publish: true on the concept's delivered is_common_version row when it is a catalog row;
--    otherwise on the concept's catalog `<concept>/ref` row; otherwise false. A relabel_pending row is never marked
--    shown (AC-11-49 [safety]). The next publish rewrites the column from marts.dim_dish with the same rule.
--
-- 2. The two #265 trigger functions (20261225200000_version_id_common_version.sql) are REPLACED (same names, same
--    triggers) so a missing version_id is filled only from the concept's shown_common_version row (AC-11-48):
--      - the writer sends a version_id                                   -> kept as sent;
--      - the dish is a catalog row and its concept has a shown row       -> that row's dish id;
--      - no shown row, or the dish is not a catalog row (relabel_pending) -> the dish id itself (never null,
--                                                                            AC-12-02).
--    A relabel_pending row is never chosen (AC-11-49 [safety]), even when it is the delivered is_common_version.
--    The triggers fire on INSERT only, so no existing row is touched.
--
-- Re-runnable: running this file a second time does not fail and changes nothing (`add column if not exists`,
-- `create or replace function`, a deterministic backfill that only touches rows whose value differs). No explicit
-- transaction control: the runners (flavor_pipeline.migrate, the Supabase CLI) wrap each file in one transaction.
--
-- This migration deletes no row and rewrites no value other than the new shown_common_version column; dietary statuses, allergens, composition,
-- hidden_ingredient_risks and row level security are untouched. Postgres 15 compatible.

alter table public.dishes
    add column if not exists family text;

comment on column public.dishes.family is
    'eat_format + U+00B7 + main_ingredient, or eat_format alone for varies (AC-12-23); null without a relabel row.';

alter table public.dishes
    add column if not exists shown_common_version boolean not null default false;

comment on column public.dishes.shown_common_version is
    'Derived (AC-11-53): the version shown without a version_choice and stored by the version_id fill (AC-11-48).';

-- 1b. Backfill the existing rows with the dbt rule (AC-11-53), catalog rows only (AC-11-49 [safety]).
with concept_common as (
    select concept_id,
           bool_or(is_common_version and source = 'catalog') as has_catalog_common
      from public.dishes
     group by concept_id
),
derived as (
    select d.dish_id,
           coalesce(
               d.source = 'catalog'
               and case
                   when cc.has_catalog_common then d.is_common_version
                   else d.dish_id = d.concept_id || '/ref'
               end,
               false) as shown
      from public.dishes d
      join concept_common cc on cc.concept_id = d.concept_id
)
update public.dishes d
   set shown_common_version = derived.shown
  from derived
 where derived.dish_id = d.dish_id
   and d.shown_common_version is distinct from derived.shown;

create or replace function public.fill_version_id_from_dish() returns trigger
    language plpgsql
    set search_path = ''
as $$
begin
    if new.version_id is null then
        select c.dish_id into new.version_id
          from public.dishes d
          join public.dishes c
            on c.concept_id = d.concept_id and c.shown_common_version and c.source = 'catalog'
         where d.dish_id = new.dish_id
           and d.source = 'catalog'
         order by c.dish_id
         limit 1;
        new.version_id := coalesce(new.version_id, new.dish_id);
    end if;
    return new;
end;
$$;
revoke all on function public.fill_version_id_from_dish() from public, anon, authenticated;

-- Feedback has no dish id of its own: the version is the shown common version of the meal log dish's concept.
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
                on c.concept_id = d.concept_id and c.shown_common_version and c.source = 'catalog'
             where d.dish_id = meal_dish
               and d.source = 'catalog'
             order by c.dish_id
             limit 1;
            new.version_id := coalesce(new.version_id, meal_dish);
        end if;
    end if;
    return new;
end;
$$;
revoke all on function public.feedback_fill_version_id() from public, anon, authenticated;
