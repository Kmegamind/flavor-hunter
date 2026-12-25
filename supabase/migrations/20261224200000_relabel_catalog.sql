-- The relabelled catalog, rubric v2.3 + v2.4 (issue #258; docs/features/11-data-model.md, AC-11-42 to AC-11-46,
-- AC-11-49, AC-11-50).
--
-- This migration only ADDS: two raw tables, new columns on public.dishes and one more accepted value of
-- public.dishes.source (`relabel_pending`). It deletes no row and rewrites no value; dietary statuses, allergens,
-- composition, flavour_grammar and hidden_ingredient_risks are untouched (AC-11-43).
--
-- raw.relabel_dishes, raw.relabel_flavour_sources: written only by `flavor-pipeline load-relabel`
-- (flavor_pipeline/relabel.py) from the research session's staged CSVs, passed as path arguments from outside the
-- repo after their sha256 matched the delivery's manifest. Not part of `flavor-pipeline load` (that one truncates
-- and refills its own tables): rows here are kept across runs and upserted by (dish_id, rubric_version), so a run
-- stopped part-way is resumed by loading again (AC-11-46), and raw can hold one dish id under both rubric versions
-- (the catalog then uses the newer one, AC-11-50, in dbt's stg_relabel__dishes). Column names are the delivered
-- CSV headers; the audit columns (v23_*, changed_fields_v24, selection_v24) are never loaded. name_norm, name_key
-- and country_code are derived by the loader (same Python rules as the catalog staging) for dishes new after the
-- load. The checks are the type, enum and range rules of the frozen field list; the consistency checks (carrier vs
-- sauce scales, crisp, numbing, patterns, one common version per concept) are error-severity dbt tests
-- (pipeline/dbt/tests/relabel/), so a real-file run reports them as counts (AC-11-51). Like every raw table: no
-- foreign keys, not exposed through the Supabase API, no grants to app roles.
--
-- public.dishes (<- marts.dim_dish) gains, at the end and in the mart's order (contract:
-- pipeline/dbt/models/marts/README.md):
--   is_common_version  the version a concept is shown as by default (AC-11-44); true for every unsplit dish
--   rubric_version     v2.3 or v2.4 for a relabelled dish, null for a dish the relabel did not cover (AC-11-45)
--   <dim>_v1 x 17      the pre-relabel value of each taste dimension, the rollback (AC-11-45); null only for a
--                      dish that is new after the load (it has no pre-relabel value)
--   layer-3 fields     pattern, carrier, sauce_amount, sauce_thickness, crisp_element, crisp_strength,
--                      main_ingredient, main_seasoned, eat_format, numbing, funk_type, eaten_with and
--                      flavour_sources (one object, the 16 families), with the raw tables' enums and ranges
--                      (AC-11-42); null for a catalog dish the relabel does not deliver. numbing_level is unchanged:
--                      the layer-3 numbing does not replace it.
--   flavour_grammar_relabel  the relabel's grammar, display only (AC-11-43): flavour_grammar keeps the catalog
--                      grammar, which composition, dietary rules and personal limits read.
--   version_note       the relabel's note on a version (AC-11-44); null when not delivered, empty or whitespace
--                      only (the check refuses a blank note). variant_label (existing column) takes a non-empty
--                      relabelled label; an empty or whitespace-only one keeps the catalog label.
-- The 17 app-facing dimension columns hold the relabelled values from this load on.
--
-- public.dishes.source also accepts `relabel_pending` (AC-11-49 [safety]): a dish new after the load (a version row
-- or an added dish) has no reviewed composition yet, so it is published with that source and 13 dietary rules none
-- of which is compatible / omit_on_request / variant_only. The app recommends only `catalog` dishes and its catalog
-- snapshot and search index drop pending rows, so no user sees one until #264 reviews its composition.
-- Postgres 15 compatible.

------------------------------------------------------------------------------------------------------------------
-- raw.relabel_dishes
create table raw.relabel_dishes (
    dish_id                text not null check (dish_id <> ''),
    concept_id             text not null check (concept_id <> ''),
    canonical_name         text not null check (canonical_name <> ''),
    variant_label          text,
    version_note           text,
    is_common_version      boolean not null,
    meal_eligible          boolean not null,
    region                 text not null check (region <> ''),
    subregion              text,
    meal_role              text not null
        constraint relabel_dishes_meal_role_check
        check (meal_role in ('main', 'snack', 'dessert', 'side', 'small plate', 'seasonal')),
    -- the 17 taste dims: [0, 1] on the 0.05 grid
    sweet                  numeric not null constraint relabel_dishes_sweet_check
                           check (sweet between 0 and 1 and sweet * 20 = round(sweet * 20)),
    salty                  numeric not null constraint relabel_dishes_salty_check
                           check (salty between 0 and 1 and salty * 20 = round(salty * 20)),
    sour_citrus            numeric not null constraint relabel_dishes_sour_citrus_check
                           check (sour_citrus between 0 and 1 and sour_citrus * 20 = round(sour_citrus * 20)),
    sour_ferment           numeric not null constraint relabel_dishes_sour_ferment_check
                           check (sour_ferment between 0 and 1 and sour_ferment * 20 = round(sour_ferment * 20)),
    umami                  numeric not null constraint relabel_dishes_umami_check
                           check (umami between 0 and 1 and umami * 20 = round(umami * 20)),
    richness               numeric not null constraint relabel_dishes_richness_check
                           check (richness between 0 and 1 and richness * 20 = round(richness * 20)),
    chili_heat             numeric not null constraint relabel_dishes_chili_heat_check
                           check (chili_heat between 0 and 1 and chili_heat * 20 = round(chili_heat * 20)),
    warm_earthy_spice      numeric not null constraint relabel_dishes_warm_earthy_spice_check
                           check (warm_earthy_spice between 0 and 1
                                  and warm_earthy_spice * 20 = round(warm_earthy_spice * 20)),
    herbaceous_green       numeric not null constraint relabel_dishes_herbaceous_green_check
                           check (herbaceous_green between 0 and 1
                                  and herbaceous_green * 20 = round(herbaceous_green * 20)),
    allium_pungent         numeric not null constraint relabel_dishes_allium_pungent_check
                           check (allium_pungent between 0 and 1 and allium_pungent * 20 = round(allium_pungent * 20)),
    hardness               numeric not null constraint relabel_dishes_hardness_check
                           check (hardness between 0 and 1 and hardness * 20 = round(hardness * 20)),
    elasticity             numeric not null constraint relabel_dishes_elasticity_check
                           check (elasticity between 0 and 1 and elasticity * 20 = round(elasticity * 20)),
    fracturability         numeric not null constraint relabel_dishes_fracturability_check
                           check (fracturability between 0 and 1 and fracturability * 20 = round(fracturability * 20)),
    adhesiveness_viscosity numeric not null constraint relabel_dishes_adhesiveness_viscosity_check
                           check (adhesiveness_viscosity between 0 and 1
                                  and adhesiveness_viscosity * 20 = round(adhesiveness_viscosity * 20)),
    serving_temp           numeric not null constraint relabel_dishes_serving_temp_check
                           check (serving_temp between 0 and 1 and serving_temp * 20 = round(serving_temp * 20)),
    funky_ferment          numeric not null constraint relabel_dishes_funky_ferment_check
                           check (funky_ferment between 0 and 1 and funky_ferment * 20 = round(funky_ferment * 20)),
    bitter                 numeric not null constraint relabel_dishes_bitter_check
                           check (bitter between 0 and 1 and bitter * 20 = round(bitter * 20)),
    -- layer-3 inputs (frozen field list)
    pattern                text not null constraint relabel_dishes_pattern_check check (pattern in (
                               'sweet_salty', 'sweet_sour_vinegar', 'sweet_sour_fruit', 'sweet_sour_spicy', 'mala',
                               'sour_spicy', 'sour_savoury', 'spicy_savoury', 'clean_savoury', 'rich_savoury',
                               'warm_spiced', 'herb_fresh', 'funky_savoury', 'sweet')),
    sauce_amount           numeric not null constraint relabel_dishes_sauce_amount_check
                           check (sauce_amount between 0 and 1),
    sauce_thickness        numeric not null constraint relabel_dishes_sauce_thickness_check
                           check (sauce_thickness between 0 and 1),
    carrier                text not null constraint relabel_dishes_carrier_check check (carrier in (
                               'broth', 'thick_sauce', 'light_sauce', 'dry_stirfry', 'rice_cooked_dry',
                               'dry_grill_roast', 'fried_dry', 'cold_dressed', 'porridge', 'plain')),
    crisp_element          text not null constraint relabel_dishes_crisp_element_check check (crisp_element in (
                               'none', 'rice_crust', 'crisp_skin', 'fried_coating', 'pan_fried_base',
                               'crisp_flatbread', 'crunchy_topping')),
    crisp_strength         numeric not null constraint relabel_dishes_crisp_strength_check
                           check (crisp_strength between 0 and 1),
    main_ingredient        text not null constraint relabel_dishes_main_ingredient_check check (main_ingredient in (
                               'pork', 'beef', 'lamb_goat', 'poultry', 'fish', 'shellfish', 'mixed_seafood', 'game',
                               'insect', 'tofu_soy', 'egg', 'vegetable', 'legume', 'grain_noodle', 'cheese_dairy',
                               'mixed', 'varies')),
    main_seasoned          text not null constraint relabel_dishes_main_seasoned_check
                           check (main_seasoned in ('carried', 'plain')),
    eat_format             text not null constraint relabel_dishes_eat_format_check check (eat_format in (
                               'rice_plate', 'rice_cooked_in', 'noodle_soup', 'noodles_tossed', 'soup_stew_bowl',
                               'wrap_bread', 'dumpling_bun', 'shared_pot', 'pancake', 'rice_roll',
                               'skewer_handheld', 'salad', 'plate', 'porridge')),
    numbing                smallint not null constraint relabel_dishes_numbing_check check (numbing in (0, 1, 2)),
    funk_type              text not null constraint relabel_dishes_funk_type_check check (funk_type in (
                               'none', 'fishy_fermented', 'pungent_stinky', 'cheesy_aged', 'pickled_sour',
                               'fermented_bean')),
    eaten_with             jsonb not null constraint relabel_dishes_eaten_with_check
                           check (jsonb_typeof(eaten_with) = 'array'),
    -- practicality (ranges are dbt tests: assert_relabel_practicality_in_range)
    special_equipment      jsonb not null constraint relabel_dishes_special_equipment_check
                           check (jsonb_typeof(special_equipment) = 'array'),
    make_time_min          integer not null,
    home_make_difficulty   smallint not null,
    needs_advance_prep     boolean not null,
    eat_out_us             smallint not null,
    -- reference and display only: never feeds dish_ingredients, composition or any dietary model (AC-11-43)
    flavour_grammar        jsonb not null constraint relabel_dishes_flavour_grammar_check
                           check (jsonb_typeof(flavour_grammar) = 'object'),
    -- provenance (kept per row: v2.3 rows keep their v2.3 provenance)
    rubric_version         text not null constraint relabel_dishes_rubric_version_check
                           check (rubric_version in ('v2.3', 'v2.4')),
    instruction_sha256     text not null,
    model_id               text not null,
    run_id                 text not null,
    labelled_at            timestamp not null,
    conf                   jsonb not null constraint relabel_dishes_conf_check check (jsonb_typeof(conf) = 'object'),
    human_edited           boolean not null,
    -- derived by the loader with the catalog staging's rules (flavor_pipeline.normalize, flavor_pipeline.countries)
    name_norm              text not null,
    name_key               text not null,
    country_code           text check (country_code ~ '^[A-Z]{2}$'),
    _loaded_at             timestamptz not null default now(),
    primary key (dish_id, rubric_version)
);
comment on table raw.relabel_dishes is
    'Relabelled catalog rows (rubric v2.3 + v2.4), one per dish id and rubric version, upserted by '
    'flavor-pipeline load-relabel (staged_dishes_v2.4.csv; audit columns never loaded).';

------------------------------------------------------------------------------------------------------------------
-- raw.relabel_flavour_sources: the 16 flavour-source families per dish, [0, 1] each
create table raw.relabel_flavour_sources (
    dish_id        text not null check (dish_id <> ''),
    citrusy        numeric not null constraint relabel_flavour_sources_citrusy_check check (citrusy between 0 and 1),
    fruity         numeric not null constraint relabel_flavour_sources_fruity_check check (fruity between 0 and 1),
    herbal         numeric not null constraint relabel_flavour_sources_herbal_check check (herbal between 0 and 1),
    roasted_smoky  numeric not null constraint relabel_flavour_sources_roasted_smoky_check
                   check (roasted_smoky between 0 and 1),
    spicy_warm     numeric not null constraint relabel_flavour_sources_spicy_warm_check
                   check (spicy_warm between 0 and 1),
    nutty          numeric not null constraint relabel_flavour_sources_nutty_check check (nutty between 0 and 1),
    mushroom       numeric not null constraint relabel_flavour_sources_mushroom_check check (mushroom between 0 and 1),
    caramel        numeric not null constraint relabel_flavour_sources_caramel_check check (caramel between 0 and 1),
    cheesy         numeric not null constraint relabel_flavour_sources_cheesy_check check (cheesy between 0 and 1),
    dairy_cream    numeric not null constraint relabel_flavour_sources_dairy_cream_check
                   check (dairy_cream between 0 and 1),
    coconut        numeric not null constraint relabel_flavour_sources_coconut_check check (coconut between 0 and 1),
    numbing        numeric not null constraint relabel_flavour_sources_numbing_check check (numbing between 0 and 1),
    marine         numeric not null constraint relabel_flavour_sources_marine_check check (marine between 0 and 1),
    fermented_bean numeric not null constraint relabel_flavour_sources_fermented_bean_check
                   check (fermented_bean between 0 and 1),
    pickled        numeric not null constraint relabel_flavour_sources_pickled_check check (pickled between 0 and 1),
    pungent_funk   numeric not null constraint relabel_flavour_sources_pungent_funk_check
                   check (pungent_funk between 0 and 1),
    rubric_version text not null constraint relabel_flavour_sources_rubric_version_check
                   check (rubric_version in ('v2.3', 'v2.4')),
    run_id         text not null,
    _loaded_at     timestamptz not null default now(),
    primary key (dish_id, rubric_version)
);
comment on table raw.relabel_flavour_sources is
    'Relabelled flavour-source families (16, each 0-1), one row per dish id and rubric version, upserted by '
    'flavor-pipeline load-relabel (staged_flavour_sources_v2.4.csv).';

------------------------------------------------------------------------------------------------------------------
-- public.dishes: version flag, rubric version and the 17 <dim>_v1 rollback columns
alter table public.dishes
    add column is_common_version      boolean not null default true,
    add column rubric_version         text check (rubric_version in ('v2.3', 'v2.4')),
    add column sweet_v1               float8 check (sweet_v1 between 0 and 1),
    add column salty_v1               float8 check (salty_v1 between 0 and 1),
    add column sour_citrus_v1         float8 check (sour_citrus_v1 between 0 and 1),
    add column sour_ferment_v1        float8 check (sour_ferment_v1 between 0 and 1),
    add column umami_v1               float8 check (umami_v1 between 0 and 1),
    add column richness_v1            float8 check (richness_v1 between 0 and 1),
    add column chili_heat_v1          float8 check (chili_heat_v1 between 0 and 1),
    add column warm_earthy_spice_v1   float8 check (warm_earthy_spice_v1 between 0 and 1),
    add column herbaceous_green_v1    float8 check (herbaceous_green_v1 between 0 and 1),
    add column allium_pungent_v1      float8 check (allium_pungent_v1 between 0 and 1),
    add column hardness_v1            float8 check (hardness_v1 between 0 and 1),
    add column elasticity_v1          float8 check (elasticity_v1 between 0 and 1),
    add column fracturability_v1      float8 check (fracturability_v1 between 0 and 1),
    add column adhesiveness_viscosity_v1 float8 check (adhesiveness_viscosity_v1 between 0 and 1),
    add column serving_temp_v1        float8 check (serving_temp_v1 between 0 and 1),
    add column funky_ferment_v1       float8 check (funky_ferment_v1 between 0 and 1),
    add column bitter_v1              float8 check (bitter_v1 between 0 and 1),
    -- the rollback is all or nothing per dish: all 17 set, or (a dish new after the load) none
    add constraint dishes_dim_v1_all_or_none check (num_nulls(
        sweet_v1, salty_v1, sour_citrus_v1, sour_ferment_v1, umami_v1, richness_v1, chili_heat_v1,
        warm_earthy_spice_v1, herbaceous_green_v1, allium_pungent_v1, hardness_v1, elasticity_v1, fracturability_v1,
        adhesiveness_viscosity_v1, serving_temp_v1, funky_ferment_v1, bitter_v1) in (0, 17)),
    -- layer-3 inputs (frozen field list, AC-11-42): same enums and ranges as raw.relabel_dishes
    add column pattern         text constraint dishes_pattern_check check (pattern in (
                                   'sweet_salty', 'sweet_sour_vinegar', 'sweet_sour_fruit', 'sweet_sour_spicy', 'mala',
                                   'sour_spicy', 'sour_savoury', 'spicy_savoury', 'clean_savoury', 'rich_savoury',
                                   'warm_spiced', 'herb_fresh', 'funky_savoury', 'sweet')),
    add column carrier         text constraint dishes_carrier_check check (carrier in (
                                   'broth', 'thick_sauce', 'light_sauce', 'dry_stirfry', 'rice_cooked_dry',
                                   'dry_grill_roast', 'fried_dry', 'cold_dressed', 'porridge', 'plain')),
    add column sauce_amount    float8 constraint dishes_sauce_amount_check check (sauce_amount between 0 and 1),
    add column sauce_thickness float8 constraint dishes_sauce_thickness_check check (sauce_thickness between 0 and 1),
    add column crisp_element   text constraint dishes_crisp_element_check check (crisp_element in (
                                   'none', 'rice_crust', 'crisp_skin', 'fried_coating', 'pan_fried_base',
                                   'crisp_flatbread', 'crunchy_topping')),
    add column crisp_strength  float8 constraint dishes_crisp_strength_check check (crisp_strength between 0 and 1),
    add column main_ingredient text constraint dishes_main_ingredient_check check (main_ingredient in (
                                   'pork', 'beef', 'lamb_goat', 'poultry', 'fish', 'shellfish', 'mixed_seafood',
                                   'game', 'insect', 'tofu_soy', 'egg', 'vegetable', 'legume', 'grain_noodle',
                                   'cheese_dairy', 'mixed', 'varies')),
    add column main_seasoned   text constraint dishes_main_seasoned_check check (main_seasoned in ('carried', 'plain')),
    add column eat_format      text constraint dishes_eat_format_check check (eat_format in (
                                   'rice_plate', 'rice_cooked_in', 'noodle_soup', 'noodles_tossed', 'soup_stew_bowl',
                                   'wrap_bread', 'dumpling_bun', 'shared_pot', 'pancake', 'rice_roll',
                                   'skewer_handheld', 'salad', 'plate', 'porridge')),
    -- layer-3 numbing 0 / 1 / 2; not the numbing_level the personal limits read
    add column numbing         smallint constraint dishes_numbing_check check (numbing in (0, 1, 2)),
    add column funk_type       text constraint dishes_funk_type_check check (funk_type in (
                                   'none', 'fishy_fermented', 'pungent_stinky', 'cheesy_aged', 'pickled_sour',
                                   'fermented_bean')),
    add column eaten_with      jsonb constraint dishes_eaten_with_check check (jsonb_typeof(eaten_with) = 'array'),
    -- one object keyed by exactly the 16 flavour-source families, each a number in [0, 1]
    add column flavour_sources jsonb constraint dishes_flavour_sources_check check (
        jsonb_typeof(flavour_sources) = 'object'
        and flavour_sources ?& array['citrusy', 'fruity', 'herbal', 'roasted_smoky', 'spicy_warm', 'nutty',
                                     'mushroom', 'caramel', 'cheesy', 'dairy_cream', 'coconut', 'numbing', 'marine',
                                     'fermented_bean', 'pickled', 'pungent_funk']
        and flavour_sources - array['citrusy', 'fruity', 'herbal', 'roasted_smoky', 'spicy_warm', 'nutty',
                                    'mushroom', 'caramel', 'cheesy', 'dairy_cream', 'coconut', 'numbing', 'marine',
                                    'fermented_bean', 'pickled', 'pungent_funk'] = '{}'::jsonb
        and jsonb_typeof(flavour_sources -> 'citrusy') = 'number'
        and (flavour_sources ->> 'citrusy')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'fruity') = 'number'
        and (flavour_sources ->> 'fruity')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'herbal') = 'number'
        and (flavour_sources ->> 'herbal')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'roasted_smoky') = 'number'
        and (flavour_sources ->> 'roasted_smoky')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'spicy_warm') = 'number'
        and (flavour_sources ->> 'spicy_warm')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'nutty') = 'number'
        and (flavour_sources ->> 'nutty')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'mushroom') = 'number'
        and (flavour_sources ->> 'mushroom')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'caramel') = 'number'
        and (flavour_sources ->> 'caramel')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'cheesy') = 'number'
        and (flavour_sources ->> 'cheesy')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'dairy_cream') = 'number'
        and (flavour_sources ->> 'dairy_cream')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'coconut') = 'number'
        and (flavour_sources ->> 'coconut')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'numbing') = 'number'
        and (flavour_sources ->> 'numbing')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'marine') = 'number'
        and (flavour_sources ->> 'marine')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'fermented_bean') = 'number'
        and (flavour_sources ->> 'fermented_bean')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'pickled') = 'number'
        and (flavour_sources ->> 'pickled')::numeric between 0 and 1
        and jsonb_typeof(flavour_sources -> 'pungent_funk') = 'number'
        and (flavour_sources ->> 'pungent_funk')::numeric between 0 and 1),
    -- the relabel's grammar, display only (AC-11-43); never read by composition, dietary rules or limits
    add column flavour_grammar_relabel jsonb constraint dishes_flavour_grammar_relabel_check
        check (jsonb_typeof(flavour_grammar_relabel) = 'object'),
    -- the delivered note on a version (AC-11-44); null when none ('' or whitespace only is not a note; the same
    -- characters as the dbt macro blank_to_null: space, tab, line feed, carriage return, form feed, vertical tab)
    add column version_note text constraint dishes_version_note_check
        check (btrim(version_note, E' \t\n\r\f\x0B') <> '');

-- AC-11-49 [safety]: a dish new after the relabel load is published as `relabel_pending` until #264 reviews it.
alter table public.dishes drop constraint dishes_source_check;
alter table public.dishes add constraint dishes_source_check check (source in ('catalog', 'relabel_pending'));

comment on column public.dishes.is_common_version is
    'The version a concept is shown as by default; exactly one per concept_id (AC-11-44). True for an unsplit dish.';
comment on column public.dishes.rubric_version is
    'Rubric of the relabelled values on this row: v2.3 or v2.4 (newer wins, AC-11-50); null = not relabelled.';
comment on column public.dishes.flavour_sources is
    'The 16 flavour-source families of the relabel, each 0-1 (AC-11-42); null when the relabel did not deliver the dish.';
comment on column public.dishes.flavour_grammar_relabel is
    'The relabel''s flavour grammar, display only (AC-11-43); flavour_grammar keeps the catalog grammar.';
comment on column public.dishes.version_note is
    'The relabel''s note on this version (AC-11-44); null when the relabel did not deliver one.';
comment on column public.dishes.sweet_v1 is
    'Pre-relabel value of sweet (AC-11-45 rollback; same for every <dim>_v1). Null only for a dish new after the load.';
