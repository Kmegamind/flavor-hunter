-- Native names: which labels count, hand corrections and the published order (issue #365; docs/features/
-- 11-data-model.md AC-11-62, AC-11-63; docs/features/08-ai.md AC-08-27).
--
-- This migration only ADDS: one raw table and two columns on app catalog tables. It deletes no row and rewrites no
-- value except the default of the new boolean on existing rows. Dietary statuses, allergens, composition,
-- flavour_grammar, hidden_ingredient_risks and row level security are untouched.
--
-- raw.native_name_corrections (AC-11-63): hand corrections of native names, refilled by `flavor-pipeline load` from
-- data/seed/native_name_corrections.json (the file is the only source). One row per dish id: a native_name in the
-- dish's own language with its BCP 47 lang, or both null ("this dish has no native name"), with the reason, the
-- issue, the file version and `pinned` (a hand-reviewed name exempt from the AC-11-62 language rule). dbt applies
-- them in dish_search_names and dim_dish.native_name_none; an entry for a dish id that is not a catalog dish is
-- skipped and listed by a warn-severity dbt test. Like every raw table: no
-- foreign keys, not exposed through the Supabase API, no grants to app roles.
--
-- App catalog tables (<- marts; same columns, order and types, contract: pipeline/dbt/models/marts/README.md;
-- publish refuses differing columns), one column each, at the end:
--   public.dish_search_names.native_rank  smallint, null: 1, 2, ... on the kind `native` rows of a dish in display
--                                         order (corrections, the main language of the dish's country, other allowed
--                                         languages; labels, alt labels, drafts); null on every other kind. The app
--                                         shows the lowest rank (AC-08-27). Null on existing rows until the next
--                                         publish; the app then falls back to a fixed source order.
--   public.dishes.native_name_none        boolean, not null, default false: true when the corrections file says the
--                                         dish has no native name; no surface shows one and enrichment asks for none.
--
-- Re-runnable: `if not exists` throughout. No explicit transaction control: the runners (flavor_pipeline.migrate,
-- the Supabase CLI) wrap each file in one transaction. Postgres 15 compatible.

------------------------------------------------------------------------------------------------------------------
-- raw.native_name_corrections
create table if not exists raw.native_name_corrections (
    dish_id      text primary key check (dish_id <> ''),
    native_name  text check (native_name <> ''),
    -- BCP 47, set exactly when native_name is
    lang         text check (lang ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    reason       text not null check (reason <> ''),
    issue        text not null check (issue <> ''),
    file_version text not null check (file_version <> ''),
    -- a hand-reviewed name kept although its language fails the AC-11-62 rule (only on a name)
    pinned       boolean not null default false,
    _loaded_at   timestamptz not null default now(),
    constraint native_name_corrections_lang_iff_name check ((native_name is null) = (lang is null)),
    constraint native_name_corrections_pinned_needs_name check (not pinned or native_name is not null)
);
comment on table raw.native_name_corrections is
    'Hand corrections of native dish names (#365, AC-11-63): native_name + lang, or both null (no native name); '
    'refilled from data/seed/native_name_corrections.json by flavor-pipeline load.';

------------------------------------------------------------------------------------------------------------------
-- public.dish_search_names.native_rank
alter table public.dish_search_names
    add column if not exists native_rank smallint;

do $$
begin
    if not exists (
        select 1 from pg_constraint
         where conname = 'dish_search_names_native_rank_on_native'
           and conrelid = 'public.dish_search_names'::regclass
    ) then
        alter table public.dish_search_names
            add constraint dish_search_names_native_rank_on_native
            check (native_rank is null or (kind = 'native' and native_rank >= 1));
    end if;
end;
$$;

comment on column public.dish_search_names.native_rank is
    'Display order of the dish''s native names (1 = shown), null on other kinds (#365, AC-11-63, AC-08-27).';

------------------------------------------------------------------------------------------------------------------
-- public.dishes.native_name_none
alter table public.dishes
    add column if not exists native_name_none boolean not null default false;

comment on column public.dishes.native_name_none is
    'True when the native-name corrections say the dish has no native name (#365, AC-11-63); no surface shows one.';
