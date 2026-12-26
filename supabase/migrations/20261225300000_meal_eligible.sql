-- meal_eligible on the app catalog table (issue #281; docs/features/11-data-model.md field table row meal_eligible;
-- AC-11-42, AC-02-05).
--
-- This migration only ADDS three nullable columns to public.dishes. It deletes no row and rewrites no value; dietary
-- statuses, allergens, composition and hidden_ingredient_risks are untouched. meal_eligible is a split input for
-- Today (Hungry and Starving picks are meal-eligible dishes) and reaches no dietary table.
--
-- public.dishes (<- marts.dim_dish) gains, at the end and in the mart's order (contract:
-- pipeline/dbt/models/marts/README.md):
--   meal_eligible  the relabel row's value (newest rubric version, AC-11-50); null for a dish the relabel does not
--                  deliver (never a guessed value) and for every existing row until the next publish
--   needs_advance_prep  the relabel row's value (e.g. an overnight soak or marinade); null without a row
--   special_equipment   jsonb array of equipment as delivered (e.g. ["clay_pot"], ["none"]); null without a row
-- No _source / _version columns for these three (the field table gives none; rubric_version says where they came
-- from).
-- The practicality columns (make_time_min, home_make_difficulty, eat_out_us and their _source / _version) already
-- exist; #281 fills them from the relabel in dbt, so they need no schema change.
-- Postgres 15 compatible.

alter table public.dishes
    add column meal_eligible      boolean,
    add column needs_advance_prep boolean,
    add column special_equipment  jsonb constraint dishes_special_equipment_check
        check (jsonb_typeof(special_equipment) = 'array');

comment on column public.dishes.meal_eligible is
    'Whether the dish is a meal on its own (relabel, AC-11-52, AC-02-05); null when the relabel does not deliver it.';
comment on column public.dishes.needs_advance_prep is
    'Whether the dish needs prep ahead of the cooking day (relabel, AC-11-52); null without a relabel row.';
comment on column public.dishes.special_equipment is
    'Equipment needed to make the dish at home, a JSON array as delivered by the relabel (AC-11-52); null without one.';
