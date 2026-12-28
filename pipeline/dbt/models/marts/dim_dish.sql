-- One row per catalog dish: the table the app loads as `dishes` (column contract: README.md in this folder).
-- Catalog values come from staging unchanged; derived attributes from int_dish_derived_attributes (#17);
-- native-name candidates from int_dish_native_name_candidates (#15); origin kind, inspired-by places, story and
-- blurb from int_dish_origins (#210; null kind = not yet labelled). Dietary statuses: dish_dietary.
--
-- course_group re-derives the v2.0.2 migration `derive_course_group` (never run on a live database) as a tested
-- model: sweet food is compared only with sweet food, so the sweet-vs-savoury gap does not swamp every other
-- flavour difference. `main` = every main, however sweet (owner decision 2026-12-18, #141: sweet-leaning savoury
-- mains such as char siu stay with mains; sweetness is carried by the `sweet` dimension); `sweet` = dessert, or
-- sweet >= 0.6 in any other role; `savory_other` = the rest.
--
-- #258: stg_catalog__dishes is the catalog after the relabel load (relabelled dims, version rows and dishes new
-- after the load). is_common_version, rubric_version and the 17 <dim>_v1 rollback columns come from there
-- (AC-11-44, AC-11-45), and so do the layer-3 fields, flavour_sources and flavour_grammar_relabel (AC-11-42; null
-- for a catalog dish the relabel does not deliver). flavour_grammar is always the catalog grammar: a dish new after
-- the load has none (no item), and the relabel's grammar is only in flavour_grammar_relabel, display only
-- (AC-11-43). variant_label and version_note are the relabel's when delivered (AC-11-44). Such a dish (staging source flavor_hunter_relabel) is published with source `relabel_pending`
-- (AC-11-49 [safety]): the app never recommends or indexes it until #264 reviews its composition.
--
-- #259: popularity and the China home tier (pop_global, pop_source, pop_home_cn, pop_home_cn_source, china_tier,
-- and the provenance pop_version, pop_computed_at) come from stg_popularity__dishes (AC-11-42, AC-12-09). Ranking
-- input only: no dietary model reads them.
--
-- #281: meal_eligible comes from stg_catalog__dishes (the relabel row's value; null for a dish it does not deliver)
-- and the practicality fields (make_time_min, home_make_difficulty, eat_out_us, each with source `relabel` and the
-- row's rubric_version) from int_dish_derived_attributes (AC-11-42, AC-12-17). Ranking and split inputs only.
--
-- #284: family (AC-12-23) is derived here from eat_format and main_ingredient; it feeds P(eaten), Today's
-- one-pick-per-family rule and the card-stack order, and reaches no dietary model.
--
-- #284 round 2 (AC-11-53, coordinator default 2026-12-25): shown_common_version is derived on every build from
-- is_common_version and source (is_common_version itself is kept as delivered): true on the concept's delivered
-- common row when that row is a catalog row; else on the concept's catalog `<concept>/ref` row; false elsewhere and
-- on every row of a concept with no catalog row. It is what the app shows without a version_choice (AC-12-24) and
-- what the version_id insert trigger stores (AC-11-48). No dietary model reads it.
--
-- #264 (AC-11-56 [safety]): a relabel row whose draft composition passed the owner's spot check (staging
-- is_draft_approved) is published as `catalog` with its approved grammar; catalog_source stays
-- flavor_hunter_relabel. tests/marts/assert_catalog_dish_has_country.sql checks every `catalog` row (#306, AC-11-61).
-- It counts as a catalog row
-- for shown_common_version (AC-11-53). country_source is published next to country_code.
-- #235 (AC-11-41): region_tile_hue is the hue (0-359) of the dish's cuisine region from the seed region_hues
-- (data/seed/places/region_hues.csv). Every region has a seed row (error test), so it is never null. Display only:
-- the app tints the dish tile with it; no ranking or dietary model reads it.
{%- set sweet_threshold = 0.6 %}
{%- set dims = ['sweet', 'salty', 'sour_citrus', 'sour_ferment', 'umami', 'richness', 'chili_heat',
                'warm_earthy_spice', 'herbaceous_green', 'allium_pungent', 'hardness', 'elasticity',
                'fracturability', 'adhesiveness_viscosity', 'serving_temp', 'funky_ferment', 'bitter'] %}
with native as (
    select
        dish_id,
        jsonb_agg(
            jsonb_build_object('lang', lang, 'name', native_name, 'qid', qid)
            order by lang collate "C", native_name collate "C", qid collate "C") as native_name_candidates
    from {{ ref('int_dish_native_name_candidates') }}
    group by dish_id
),

-- #259 (AC-11-42): the popularity row each dish takes. Its own row when the file lists it; else a row of its
-- concept (a version row `<concept>/<variant>` inherits its concept's values, owner decision 2026-12-24; the
-- concept's common version first). No row at all -> the no-data values below.
popularity_rows as (
    select p.*, c.concept_id, c.is_common_version
    from {{ ref('stg_popularity__dishes') }} as p
    join {{ ref('stg_catalog__dishes') }} as c on c.dish_id = p.dish_id
),

popularity as (
    select distinct on (c.dish_id)
        c.dish_id,
        p.pop_global,
        p.pop_source,
        p.pop_home_cn,
        p.pop_home_cn_source,
        p.china_tier,
        p.version,
        p.computed_at
    from {{ ref('stg_catalog__dishes') }} as c
    join popularity_rows as p on p.dish_id = c.dish_id or p.concept_id = c.concept_id
    order by c.dish_id, (p.dish_id = c.dish_id) desc, p.is_common_version desc, p.dish_id collate "C",
             p.loaded_at desc
),

-- #284 round 2 (AC-11-53): does the concept's delivered common version sit on a catalog row?
concept_common as (
    select
        concept_id,
        bool_or(is_common_version and (source <> 'flavor_hunter_relabel' or is_draft_approved)) as has_catalog_common
    from {{ ref('stg_catalog__dishes') }}
    group by concept_id
)

select
    c.dish_id,
    c.concept_id,
    -- AC-11-49 [safety]: a dish new after the relabel load is published as relabel_pending (never recommended),
    -- until its draft composition passes the owner's spot check (#264, AC-11-56: is_draft_approved)
    case when c.source = 'flavor_hunter_relabel' and not coalesce(c.is_draft_approved, false) then 'relabel_pending'
         else 'catalog' end::text as source,
    c.source        as catalog_source,
    c.batch,
    c.canonical_name,
    c.variant_label,
    c.name_norm,
    c.region,
    c.subregion,
    c.country_code,
    c.meal_role,
    case
        when c.meal_role = 'main' then 'main'
        when c.meal_role = 'dessert' or c.sweet >= {{ sweet_threshold }} then 'sweet'
        else 'savory_other'
    end as course_group,
    c.is_gated,
    c.is_eligible_after_consensus,
    c.rating_source,
    c.label_version,
    c.sweet,
    c.salty,
    c.sour_citrus,
    c.sour_ferment,
    c.umami,
    c.richness,
    c.chili_heat,
    c.warm_earthy_spice,
    c.herbaceous_green,
    c.allium_pungent,
    c.hardness,
    c.elasticity,
    c.fracturability,
    c.adhesiveness_viscosity,
    c.serving_temp,
    c.funky_ferment,
    c.bitter,
    c.hidden_ingredient_risks,
    c.flavour_grammar,
    a.numbing_level,
    a.numbing_is_optional,
    a.numbing_ingredients,
    a.numbing_level_source,
    a.numbing_level_version,
    a.make_time_min,
    a.make_time_min_source,
    a.make_time_min_version,
    a.home_make_difficulty,
    a.home_make_difficulty_source,
    a.home_make_difficulty_version,
    a.eat_out_us,
    a.eat_out_us_source,
    a.eat_out_us_version,
    coalesce(n.native_name_candidates, '[]'::jsonb) as native_name_candidates,
    o.origin_kind,
    coalesce(o.inspired_by, '{}'::text[]) as inspired_by,
    o.origin_story,
    o.origin_blurb,
    c.is_common_version,
    c.rubric_version,
    {%- for d in dims %}
    c.{{ d }}_v1,
    {%- endfor %}
    c.pattern::text            as pattern,
    c.carrier::text            as carrier,
    c.sauce_amount::float8     as sauce_amount,
    c.sauce_thickness::float8  as sauce_thickness,
    c.crisp_element::text      as crisp_element,
    c.crisp_strength::float8   as crisp_strength,
    c.main_ingredient::text    as main_ingredient,
    c.main_seasoned::text      as main_seasoned,
    c.eat_format::text         as eat_format,
    c.numbing::smallint        as numbing,
    c.funk_type::text          as funk_type,
    c.eaten_with::jsonb        as eaten_with,
    c.flavour_sources::jsonb   as flavour_sources,
    c.flavour_grammar_relabel::jsonb as flavour_grammar_relabel,
    c.version_note::text       as version_note,
    -- #259 (AC-11-42, AC-12-09): no row -> 0.05 / none; the home fields only for a dish of China by its own region
    -- (Hong Kong and Taiwan subregions count), null elsewhere and never filled with 0
    case when p.dish_id is null then 0.05 else p.pop_global end::float8 as pop_global,
    case when p.dish_id is null then 'none' else p.pop_source end::text as pop_source,
    case when c.region = 'China' then p.pop_home_cn end::float8 as pop_home_cn,
    case when c.region = 'China' then p.pop_home_cn_source end::text as pop_home_cn_source,
    case when c.region = 'China' then p.china_tier end::text as china_tier,
    p.version::text            as pop_version,
    p.computed_at::date        as pop_computed_at,
    -- #281 (AC-11-42, AC-02-05): the relabel row's meal_eligible (newest rubric version); null without a row
    c.meal_eligible::boolean   as meal_eligible,
    -- #281 round 2 (AC-11-42): as delivered by the relabel row; null without a row (no source / version columns)
    c.needs_advance_prep::boolean as needs_advance_prep,
    c.special_equipment::jsonb as special_equipment,
    -- #284 (AC-12-23): eat_format || U+00B7 || main_ingredient, or eat_format alone when main_ingredient is
    -- `varies` (`mixed` is not special); null when eat_format is null (no relabel row). Ranking input only.
    case
        when c.eat_format is null then null
        when c.main_ingredient::text = 'varies' then c.eat_format::text
        else c.eat_format::text || U&'\00B7' || c.main_ingredient::text
    end::text                  as family,
    -- #284 round 2 (AC-11-53): the delivered common row when it is a catalog row, else the catalog /ref row
    coalesce(
        (c.source <> 'flavor_hunter_relabel' or c.is_draft_approved)
        and case
            when cc.has_catalog_common then c.is_common_version
            else c.dish_id = c.concept_id || '/ref'
        end,
        false)::boolean        as shown_common_version,
    -- #235 (AC-11-41): the region's tile hue; display only
    h.tile_hue::smallint       as region_tile_hue,
    -- #264 (AC-11-56): how country_code was set (stg_catalog__dishes: catalog rule, dish origins, concept, region,
    -- or the side file's source; `shared` = no single country). Display and audit only. After region_tile_hue:
    -- column order follows migration order (20261226235000 before 20261226264000).
    c.country_source::text     as country_source,
    -- #365 (AC-11-63): the native-name corrections file says this dish has no native name (a null entry); no surface
    -- shows one (AC-08-27). Last column: migration 20261228300000 adds it after country_source.
    (nn.dish_id is not null)::boolean as native_name_none
from {{ ref('stg_catalog__dishes') }} as c
left join {{ ref('region_hues') }} as h on h.region = c.region
left join concept_common as cc on cc.concept_id = c.concept_id
left join {{ ref('int_dish_derived_attributes') }} as a on a.dish_id = c.dish_id
left join native as n on n.dish_id = c.dish_id
left join {{ ref('int_dish_origins') }} as o on o.dish_id = c.dish_id
left join popularity as p on p.dish_id = c.dish_id
left join {{ source('raw_match', 'native_name_corrections') }} as nn
    on nn.dish_id = c.dish_id and nn.native_name is null
