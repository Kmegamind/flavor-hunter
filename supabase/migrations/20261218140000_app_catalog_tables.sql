-- App catalog tables (issue #27, docs/features/11-data-model.md "Data dependencies"): the public tables the app
-- reads dishes, places, priors and the engine configuration from.
--
-- Seven of them are copies of the dbt marts. Their columns follow the column contract in
-- pipeline/dbt/models/marts/README.md exactly (same names, order and types, so the load can copy a mart with
-- `insert into public.<table> select * from marts.<mart>`); pipeline/tests/test_app_catalog_tables.py fails when
-- a mart and its table drift apart. The checks below repeat the marts' error-severity dbt tests that matter for
-- the app (keys, accepted values, ranges), so a bad row cannot reach a screen even if a load skipped the gate.
--   dishes             <- marts.dim_dish
--   dish_dietary       <- marts.dish_dietary
--   dish_ingredients   <- marts.dish_ingredients
--   dish_aliases       <- marts.dish_aliases
--   dish_external_refs <- marts.dish_external_refs
--   places             <- marts.dim_place
--   region_priors      <- marts.region_priors
-- engine_config is not a mart: one row per engine configuration version (the JSON parsed by
-- apps/web/src/engine/profile/config.ts parseEngineConfig), at most one of them active.
--
-- Catalog-table rules (no user data, so not the five user-table rules of 20261218090100_profiles.sql; checked by
-- apps/web/tests/db/catalog-readonly.test.ts, which finds catalog tables by their comment):
--   1. a table comment containing `fh:catalog`
--   2. row level security enabled, with exactly one policy: select, `to authenticated`, using (true)
--   3. privileges: select for authenticated and service_role only; anon (signed out) gets none
--   4. writes only by the table owner, the role `flavor-pipeline` connects as (DATABASE_URL); no app role can write
-- Foreign keys are deferrable and checked at commit, so the load can replace every table in one transaction in
-- any order.

-- ---------------------------------------------------------------- places (marts.dim_place)
create table public.places (
    iso2                text primary key check (iso2 ~ '^[A-Z]{2}$'),
    display_name        text not null unique,
    display_name_source text not null check (display_name_source in ('iso_3166', 'place_overrides')),
    flag_emoji          text not null,
    cuisine_region      text,
    alt_names           text[] not null,
    n_catalog_dishes    bigint not null check (n_catalog_dishes >= 0),
    n_catalog_mains     bigint not null check (n_catalog_mains >= 0),
    n_wc_dishes         integer,
    n_wd_items          integer
);
comment on table public.places is
    'One row per ISO 3166 alpha-2 place; display_name is the only place name screens show (AC-06-12). '
    'Loaded from marts.dim_place. fh:catalog';

-- ---------------------------------------------------------------- region_priors (marts.region_priors)
create table public.region_priors (
    region          text not null,
    parent_region   text not null,
    meal_group      text not null check (meal_group in ('main', 'snack_small_plate')),
    dimension       text not null check (dimension in (
                        'sweet', 'salty', 'sour_citrus', 'sour_ferment', 'umami', 'richness', 'chili_heat',
                        'warm_earthy_spice', 'herbaceous_green', 'allium_pungent', 'hardness', 'elasticity',
                        'fracturability', 'adhesiveness_viscosity', 'serving_temp', 'funky_ferment', 'bitter')),
    n_region_dishes bigint not null check (n_region_dishes >= 0),
    prior_level     text not null check (prior_level in ('region', 'parent', 'global')),
    n_prior_dishes  bigint not null check (n_prior_dishes >= 0),
    -- null only when no catalog dish of the meal group has a value (mean), or fewer than 2 do (SD)
    prior_mean      float8 check (prior_mean between 0 and 1),
    prior_sd        float8 check (prior_sd between 0 and 1),
    primary key (region, meal_group, dimension)
);
comment on table public.region_priors is
    'Cold-start taste prior per cuisine region, meal group and flavour dimension (AC-11-19). '
    'Loaded from marts.region_priors. fh:catalog';

-- ---------------------------------------------------------------- dishes (marts.dim_dish)
create table public.dishes (
    dish_id                      text primary key,
    concept_id                   text not null,
    source                       text not null check (source = 'catalog'),
    catalog_source               text not null,
    batch                        text,
    canonical_name               text not null,
    variant_label                text,
    name_norm                    text not null,
    region                       text not null,
    subregion                    text,
    country_code                 text references public.places (iso2) deferrable initially deferred,
    meal_role                    text not null
                                 check (meal_role in ('main', 'snack', 'dessert', 'side', 'small plate', 'seasonal')),
    -- every main is `main` (#141); retrieval partition
    course_group                 text not null check (course_group in ('main', 'savory_other', 'sweet')),
    is_gated                     boolean not null,
    is_eligible_after_consensus  boolean not null,
    rating_source                text not null,
    label_version                text not null,
    sweet                        float8 not null check (sweet between 0 and 1),
    salty                        float8 not null check (salty between 0 and 1),
    sour_citrus                  float8 not null check (sour_citrus between 0 and 1),
    sour_ferment                 float8 not null check (sour_ferment between 0 and 1),
    umami                        float8 not null check (umami between 0 and 1),
    richness                     float8 not null check (richness between 0 and 1),
    chili_heat                   float8 not null check (chili_heat between 0 and 1),
    warm_earthy_spice            float8 not null check (warm_earthy_spice between 0 and 1),
    herbaceous_green             float8 not null check (herbaceous_green between 0 and 1),
    allium_pungent               float8 not null check (allium_pungent between 0 and 1),
    hardness                     float8 not null check (hardness between 0 and 1),
    elasticity                   float8 not null check (elasticity between 0 and 1),
    fracturability               float8 not null check (fracturability between 0 and 1),
    adhesiveness_viscosity       float8 not null check (adhesiveness_viscosity between 0 and 1),
    serving_temp                 float8 not null check (serving_temp between 0 and 1),
    funky_ferment                float8 not null check (funky_ferment between 0 and 1),
    bitter                       float8 not null check (bitter between 0 and 1),
    hidden_ingredient_risks      text,
    flavour_grammar              jsonb not null check (jsonb_typeof(flavour_grammar) = 'object'),
    numbing_level                smallint not null check (numbing_level between 0 and 2),
    numbing_is_optional          boolean not null,
    numbing_ingredients          text[] not null,
    numbing_level_source         text not null,
    numbing_level_version        text not null,
    make_time_min                smallint check (make_time_min between 1 and 1440),
    make_time_min_source         text not null,
    make_time_min_version        text,
    home_make_difficulty         smallint check (home_make_difficulty between 0 and 3),
    home_make_difficulty_source  text not null,
    home_make_difficulty_version text,
    eat_out_us                   smallint check (eat_out_us between 1 and 5),
    eat_out_us_source            text not null,
    eat_out_us_version           text,
    native_name_candidates       jsonb not null check (jsonb_typeof(native_name_candidates) = 'array')
);
comment on table public.dishes is
    'One row per catalog dish: names, origin, role, the 17 flavour/texture dimensions and the flavour grammar. '
    'Loaded from marts.dim_dish. fh:catalog';

create index dishes_country_code_idx on public.dishes (country_code);
create index dishes_course_group_idx on public.dishes (course_group);
create index dishes_name_norm_idx on public.dishes (name_norm);

-- ---------------------------------------------------------------- dish_dietary (marts.dish_dietary)
-- Exactly 13 rows per dish (checked by the marts' dbt tests before a load). `unknown` is never compatible: the
-- shared eligibility function hides those dishes from users with the rule (docs/features/07-dietary-safety.md).
create table public.dish_dietary (
    dish_id                 text not null references public.dishes (dish_id) on delete cascade
                            deferrable initially deferred,
    rule                    text not null check (rule in (
                                'vegetarian', 'vegan', 'halal', 'pork_free', 'dairy_free', 'egg_free', 'fish_free',
                                'shellfish_free', 'tree_nut_free', 'peanut_free', 'gluten_free', 'soy_free',
                                'sesame_free')),
    status                  public.dietary_status not null,
    status_source           text not null check (status_source in ('label', 'ingredients', 'implied')),
    derived_from            text not null,
    labelled_status         public.dietary_status not null,
    hidden_ingredient_risks text,
    primary key (dish_id, rule)
);
comment on table public.dish_dietary is
    'One row per dish and dietary rule (13 per dish); unknown is never treated as compatible. '
    'Loaded from marts.dish_dietary. fh:catalog';

create index dish_dietary_rule_status_idx on public.dish_dietary (rule, status);

-- ---------------------------------------------------------------- dish_ingredients (marts.dish_ingredients)
create table public.dish_ingredients (
    dish_id         text not null references public.dishes (dish_id) on delete cascade
                    deferrable initially deferred,
    tier            text not null check (tier in ('base', 'body', 'accent')),
    position        bigint not null check (position >= 1),
    ingredient      text not null,
    ingredient_norm text not null,
    prominence      float8 check (prominence between 0 and 1),
    drives          text[] not null,
    is_optional     boolean not null,
    primary key (dish_id, tier, position)
);
comment on table public.dish_ingredients is
    'One row per flavour-grammar ingredient of a dish (skip terms, lexicon checks). '
    'Loaded from marts.dish_ingredients. fh:catalog';

create index dish_ingredients_ingredient_norm_idx on public.dish_ingredients (ingredient_norm);

-- ---------------------------------------------------------------- dish_aliases (marts.dish_aliases)
create table public.dish_aliases (
    dish_id        text not null references public.dishes (dish_id) on delete cascade
                   deferrable initially deferred,
    alias          text not null,
    alias_norm     text not null,
    language       text,
    source         text not null check (source in (
                       'wikidata_label', 'wikidata_alias', 'wikidata_native_label', 'worldcuisines_name',
                       'worldcuisines_alias')),
    external_id    text not null,
    match_tier     text not null check (match_tier in ('exact', 'alias', 'fuzzy_high')),
    licence        text not null,
    -- WorldCuisines names are search keys only and are never shown
    is_displayable boolean not null check (is_displayable = (source like 'wikidata%')),
    primary key (dish_id, alias_norm)
);
comment on table public.dish_aliases is
    'Other names a dish is searched by, from its best counted external matches; only Wikidata names are shown. '
    'Loaded from marts.dish_aliases. fh:catalog';

create index dish_aliases_alias_norm_idx on public.dish_aliases (alias_norm);

-- ---------------------------------------------------------------- dish_external_refs (marts.dish_external_refs)
create table public.dish_external_refs (
    ref_key              text primary key,
    dish_id              text not null references public.dishes (dish_id) on delete cascade
                         deferrable initially deferred,
    source               text not null check (source in ('wikidata', 'worldcuisines')),
    external_id          text not null,
    external_name        text not null,
    tier                 text not null check (tier in ('exact', 'alias', 'fuzzy_high')),
    tier_rank            smallint not null check (tier_rank between 1 and 3),
    score                numeric not null check (score between 0 and 100),
    via                  text not null,
    country_agree        text not null check (country_agree in ('same_country', 'global', 'unknown', 'different')),
    is_best_for_dish     boolean not null,
    is_best_for_external boolean not null,
    matcher_version      text not null,
    external_url         text,
    enwiki_url           text,
    wd_sitelinks         integer check (wd_sitelinks >= 0),
    licence              text not null
);
comment on table public.dish_external_refs is
    'Counted external matches of a dish (Wikidata, WorldCuisines): reference data, never changes a catalog value. '
    'Loaded from marts.dish_external_refs. fh:catalog';

create index dish_external_refs_dish_id_idx on public.dish_external_refs (dish_id);

-- ---------------------------------------------------------------- engine_config
create table public.engine_config (
    version    text primary key check (char_length(version) between 1 and 128),
    -- the whole configuration as parseEngineConfig reads it; its "version" key repeats the column
    config     jsonb not null check (jsonb_typeof(config) = 'object' and config ->> 'version' = version),
    -- the configuration the engine runs with; at most one row is active
    is_active  boolean not null default false,
    created_at timestamptz not null default now()
);
comment on table public.engine_config is
    'Taste-engine configuration versions (weighted dimensions, coarse bins, constants; AC-11-23); '
    'the active row is the one the engine runs with. fh:catalog';

create unique index engine_config_one_active_idx on public.engine_config (is_active) where is_active;

-- ---------------------------------------------------------------- read-only access
-- Supabase's default privileges grant every new public table to anon, authenticated and service_role; take them
-- back, then give select only. RLS is the second lock: one select policy, and no policy that allows a write.
do $$
declare
    t text;
begin
    foreach t in array array['places', 'region_priors', 'dishes', 'dish_dietary', 'dish_ingredients',
                             'dish_aliases', 'dish_external_refs', 'engine_config']
    loop
        execute format('alter table public.%I enable row level security', t);
        execute format('create policy %I on public.%I for select to authenticated using (true)',
                       t || '_select_signed_in', t);
        execute format('revoke all on public.%I from anon, authenticated, service_role', t);
        execute format('grant select on public.%I to authenticated, service_role', t);
    end loop;
end
$$;
