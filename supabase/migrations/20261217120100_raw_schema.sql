-- Raw layer: one table per staging CSV written by `flavor-pipeline run` (pipeline phase 1).
-- `flavor-pipeline load` truncates and refills these tables in one transaction; dbt reads them as sources.
-- Column names and order match the CSV headers exactly. List-valued cells arrive as JSON arrays (jsonb).
-- No foreign keys here: relationships between sources are tested in dbt, so one bad row fails a test
-- instead of blocking the whole load. Postgres 15+ compatible (no newer features).
-- Not exposed through the Supabase API: only schemas listed in the API settings are.

create schema if not exists raw;
comment on schema raw is 'Pipeline raw layer: staging CSVs loaded as-is by flavor-pipeline load. Not app-facing.';

-- One status per dish and dietary rule. Order runs from least to most compatible.
-- `unknown` is never treated as compatible: unknown composition = hidden by default (PRD §6.2).
create type public.dietary_status as enum
    ('not_compatible', 'variant_only', 'unknown', 'omit_on_request', 'compatible');

-- ------------------------------------------------------------------ our catalog (master data)
create table raw.catalog_dishes (
    dish_id                  text primary key,
    concept_id               text,
    source                   text not null,
    batch                    text,
    canonical_name           text not null,
    variant_label            text,
    name_norm                text,
    name_key                 text,
    region                   text,
    subregion                text,
    country_code             text check (country_code ~ '^[A-Z]{2}$'),
    country_name             text,
    country_source           text,
    meal_role                text not null
        check (meal_role in ('main', 'snack', 'dessert', 'side', 'small plate', 'seasonal')),
    gated                    boolean not null,
    eligible_after_consensus boolean not null,
    rating_source            text,
    label_version            text,
    -- 17 flavour/texture dimensions, each in [0, 1]. Kept as 17 columns: whether serving_temp and bitter
    -- leave the taste vector is an open owner decision (docs/decisions.md, open item 5).
    sweet                    numeric not null check (sweet between 0 and 1),
    salty                    numeric not null check (salty between 0 and 1),
    sour_citrus              numeric not null check (sour_citrus between 0 and 1),
    sour_ferment             numeric not null check (sour_ferment between 0 and 1),
    umami                    numeric not null check (umami between 0 and 1),
    richness                 numeric not null check (richness between 0 and 1),
    chili_heat               numeric not null check (chili_heat between 0 and 1),
    warm_earthy_spice        numeric not null check (warm_earthy_spice between 0 and 1),
    herbaceous_green         numeric not null check (herbaceous_green between 0 and 1),
    allium_pungent           numeric not null check (allium_pungent between 0 and 1),
    hardness                 numeric not null check (hardness between 0 and 1),
    elasticity               numeric not null check (elasticity between 0 and 1),
    fracturability           numeric not null check (fracturability between 0 and 1),
    adhesiveness_viscosity   numeric not null check (adhesiveness_viscosity between 0 and 1),
    serving_temp             numeric not null check (serving_temp between 0 and 1),
    funky_ferment            numeric not null check (funky_ferment between 0 and 1),
    bitter                   numeric not null check (bitter between 0 and 1),
    -- 13 dietary rules (docs/decisions.md). shellfish/egg/soy are `unknown` until labelling starts.
    veg_status               public.dietary_status not null,
    vegan_status             public.dietary_status not null,
    gluten_status            public.dietary_status not null,
    dairy_status             public.dietary_status not null,
    peanut_status            public.dietary_status not null,
    treenut_status           public.dietary_status not null,
    sesame_status            public.dietary_status not null,
    fish_status              public.dietary_status not null,
    pork_status              public.dietary_status not null,
    halal_status             public.dietary_status not null,
    shellfish_status         public.dietary_status not null,
    egg_status               public.dietary_status not null,
    soy_status               public.dietary_status not null,
    hidden_ingredient_risks  text,
    flavour_grammar          jsonb check (flavour_grammar is null or jsonb_typeof(flavour_grammar) = 'object'),
    _loaded_at               timestamptz not null default now()
);
comment on table raw.catalog_dishes is 'Our dish catalog, one row per dish (staging file catalog_dishes.csv).';

create table raw.catalog_rejects (
    dish_id        text,
    canonical_name text,
    errors         jsonb not null check (jsonb_typeof(errors) = 'array'),
    _loaded_at     timestamptz not null default now()
);
comment on table raw.catalog_rejects is 'Catalog rows that failed validation, with every error found.';

-- ------------------------------------------------------------------ WorldCuisines food-kb (reference source)
create table raw.wc_dishes (
    row_idx              integer primary key,
    source               text not null,
    name                 text not null,
    name_norm            text,
    name_key             text,
    aliases              jsonb not null check (jsonb_typeof(aliases) = 'array'),
    alias_count          integer not null,
    countries_raw        jsonb not null check (jsonb_typeof(countries_raw) = 'array'),
    country_codes        jsonb not null check (jsonb_typeof(country_codes) = 'array'),
    country_names        jsonb not null check (jsonb_typeof(country_names) = 'array'),
    country_region_hints jsonb not null check (jsonb_typeof(country_region_hints) = 'array'),
    is_global            boolean not null,
    countries_unmapped   jsonb not null check (jsonb_typeof(countries_unmapped) = 'array'),
    area                 jsonb not null check (jsonb_typeof(area) = 'array'),
    region1              text,
    regions              jsonb not null check (jsonb_typeof(regions) = 'array'),
    coarse_categories    jsonb not null check (jsonb_typeof(coarse_categories) = 'array'),
    fine_categories      jsonb not null check (jsonb_typeof(fine_categories) = 'array'),
    cuisines             jsonb not null check (jsonb_typeof(cuisines) = 'array'),
    associated_cuisines  jsonb not null check (jsonb_typeof(associated_cuisines) = 'array'),
    course_guess         text not null check (course_guess in ('sweet', 'main_like', 'other')),
    _loaded_at           timestamptz not null default now()
);
comment on table raw.wc_dishes is 'WorldCuisines food-kb dishes (no text_description: licence).';

create table raw.wc_aliases (
    row_idx    integer not null,
    source     text not null,
    alias      text not null,
    language   text,
    alias_norm text,
    alias_key  text,
    _loaded_at timestamptz not null default now(),
    primary key (row_idx, alias)
);
comment on table raw.wc_aliases is 'WorldCuisines aliases, one row per alias of a dish (raw.wc_dishes.row_idx).';

-- ------------------------------------------------------------------ Wikidata (reference source)
create table raw.wd_items (
    qid                  text primary key check (qid ~ '^Q[0-9]+$'),
    source               text not null,
    label                text not null,
    name_norm            text,
    name_key             text,
    sitelinks            integer not null,
    enwiki               text,
    well_known           boolean not null,
    aliases              jsonb not null check (jsonb_typeof(aliases) = 'array'),
    alias_count          integer not null,
    countries_raw        jsonb not null check (jsonb_typeof(countries_raw) = 'array'),
    country_codes        jsonb not null check (jsonb_typeof(country_codes) = 'array'),
    country_names        jsonb not null check (jsonb_typeof(country_names) = 'array'),
    country_region_hints jsonb not null check (jsonb_typeof(country_region_hints) = 'array'),
    countries_unmapped   jsonb not null check (jsonb_typeof(countries_unmapped) = 'array'),
    cuisines             jsonb not null check (jsonb_typeof(cuisines) = 'array'),
    materials            jsonb not null check (jsonb_typeof(materials) = 'array'),
    categories           jsonb not null check (jsonb_typeof(categories) = 'array'),
    course_group         text not null check (course_group in
        ('sweet', 'drink_sauce', 'main_like', 'maybe_main', 'bread_pastry', 'side_snack', 'unclassified')),
    _loaded_at           timestamptz not null default now()
);
comment on table raw.wd_items is 'Wikidata dish items (QID) after removing non-dishes.';

create table raw.wd_aliases (
    qid        text not null,
    source     text not null,
    alias      text not null,
    alias_norm text,
    alias_key  text,
    _loaded_at timestamptz not null default now(),
    primary key (qid, alias)
);
comment on table raw.wd_aliases is 'Wikidata aliases, one row per alias of an item (raw.wd_items.qid).';

create table raw.wd_dropped (
    qid        text primary key,
    source     text not null,
    label      text,
    reasons    jsonb not null check (jsonb_typeof(reasons) = 'array'),
    _loaded_at timestamptz not null default now()
);
comment on table raw.wd_dropped is 'Wikidata items removed as non-dishes (brand, video-game recipe, ...), with reasons.';

-- ------------------------------------------------------------------ countries
create table raw.countries (
    iso2            text primary key check (iso2 ~ '^[A-Z]{2}$'),
    display_name    text not null,
    n_catalog       integer not null,
    n_worldcuisines integer not null,
    n_wikidata      integer not null,
    _loaded_at      timestamptz not null default now()
);
comment on table raw.countries is 'Every ISO 3166 alpha-2 code used by any source; display names follow Olympic usage.';

create table raw.country_label_map (
    source       text not null,
    raw_label    text not null,
    kind         text not null check (kind in ('country', 'region', 'global', 'unmapped', 'empty')),
    iso2         text check (iso2 ~ '^[A-Z]{2}$'),
    region_hints jsonb not null check (jsonb_typeof(region_hints) = 'array'),
    rows         integer not null,
    _loaded_at   timestamptz not null default now(),
    primary key (source, raw_label)
);
comment on table raw.country_label_map is 'How each raw country label of each source was mapped to ISO codes.';
