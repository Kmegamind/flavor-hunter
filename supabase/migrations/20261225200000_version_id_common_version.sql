-- version_id insert triggers fill the concept's common version (issue #265; docs/features/11-data-model.md AC-11-44,
-- AC-11-48; 12-taste-model.md AC-12-02).
--
-- The #247 migration (20261224100000_answer_scale.sql) added BEFORE INSERT triggers on swipe_actions, feedback and
-- user_signals that fill a missing version_id with the row's own dish id (feedback: the meal log's dish id), because
-- the catalog had no version rows yet. #258 (20261224200000_relabel_catalog.sql) adds `dishes.is_common_version`,
-- so a row written without a version_id now stores the common version of the dish's concept:
--
--   - the dish's concept has a common version  -> that version's dish id (an unsplit dish is its own common version);
--   - the dish id is not a catalog row          -> the dish id itself (never null, AC-12-02);
--   - the writer sends a version_id            -> kept as sent.
--
-- This migration only REPLACES the two trigger function bodies (same names, same triggers). The triggers fire on
-- INSERT only, so no existing row is touched: old rows keep their version_id (null, or the dish id #247 filled).
-- Old rows with a null version_id are read as the row the user rated (AC-11-48 as revised 2026-12-24, owner
-- decision; apps/web/src/server/legacy/legacy-answers.ts), not through this rule.
--
-- Both functions run as the caller (no security definer): authenticated and service_role may read public.dishes
-- (20261218140000_app_catalog_tables.sql), and row level security limits the meal log lookup to the caller's own.
-- If a concept ever had more than one common version (a dbt test forbids it), the lowest dish id is taken so the
-- result is deterministic.

create or replace function public.fill_version_id_from_dish() returns trigger
    language plpgsql
    set search_path = ''
as $$
begin
    if new.version_id is null then
        select c.dish_id into new.version_id
          from public.dishes d
          join public.dishes c on c.concept_id = d.concept_id and c.is_common_version
         where d.dish_id = new.dish_id
         order by c.dish_id
         limit 1;
        new.version_id := coalesce(new.version_id, new.dish_id);
    end if;
    return new;
end;
$$;
revoke all on function public.fill_version_id_from_dish() from public, anon, authenticated;

-- Feedback has no dish id of its own: the version is the common version of the meal log dish's concept.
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
              join public.dishes c on c.concept_id = d.concept_id and c.is_common_version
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
