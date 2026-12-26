-- Our catalog, one row per dish: names, place, meal role and the 17 flavour/texture dimensions.
-- Dietary statuses live in stg_catalog__dietary (one row per dish and rule).
--
-- #258: the relabelled catalog (stg_relabel__dishes, newest rubric version per dish id) is merged in here, so every
-- model and test downstream sees one catalog:
--   - a catalog dish the relabel covers takes the 17 relabelled dims (the app reads them from this load on,
--     AC-11-45); its old values are kept as <dim>_v1 (the rollback), with the row's rubric_version and
--     is_common_version as delivered, and the layer-3 fields, flavour sources and relabel grammar
--     (flavour_grammar_relabel, display only) of the relabel (AC-11-42). Names, place, role, flags,
--     hidden_ingredient_risks and flavour_grammar stay the catalog's: the relabel never changes composition or
--     dietary data (AC-11-43). Version fields (AC-11-44, owner 2026-12-24): a non-empty relabelled variant_label
--     replaces the catalog label (an empty one keeps it), and version_note is the delivered note (empty -> null).
--     A value holding only whitespace counts as empty; values are trimmed (macro blank_to_null).
--   - a catalog dish the relabel does not cover keeps its values (<dim>_v1 = the same values, rubric_version and
--     every layer-3 field null); it is its concept's common version unless the relabel delivered another common
--     version for that concept.
--   - a dish id the catalog does not have (a version row or an added dish, AC-11-44) is a new row with source
--     `flavor_hunter_relabel` (dim_dish publishes it as `relabel_pending`, AC-11-49 [safety]), the relabelled dims
--     and layer-3 fields, and NO composition: flavour_grammar has no item, so no ingredient, dietary or numbing
--     model has anything to derive from (the relabel's grammar is only in flavour_grammar_relabel); 13 dietary rules
--     all `unknown` (stg_catalog__dietary); a hidden-ingredient-risk note saying the composition is not reviewed
--     (the risk-note gate, AC-11-09); <dim>_v1 null (no pre-relabel value). Its place: the country of a catalog dish
--     of the same concept, else the loader's code (subregion or region as a country), kept only when the country
--     list (raw.countries) has it.
{%- set dims = ['sweet', 'salty', 'sour_citrus', 'sour_ferment', 'umami', 'richness', 'chili_heat',
                'warm_earthy_spice', 'herbaceous_green', 'allium_pungent', 'hardness', 'elasticity',
                'fracturability', 'adhesiveness_viscosity', 'serving_temp', 'funky_ferment', 'bitter'] %}
{%- set layer3 = ['pattern', 'carrier', 'sauce_amount', 'sauce_thickness', 'crisp_element', 'crisp_strength',
                  'main_ingredient', 'main_seasoned', 'eat_format', 'numbing', 'funk_type', 'eaten_with'] %}
{#- #281 (AC-11-42, AC-02-05, AC-12-17): meal_eligible and the practicality fields (with needs_advance_prep and
    special_equipment) of the relabel row, carried like
    the layer-3 fields (null for a catalog dish the relabel does not cover, never a guess). dim_dish publishes
    meal_eligible; int_dish_derived_attributes adds the practicality provenance (source `relabel`, the row's
    rubric_version). Ranking and split inputs only: no dietary model reads them. #}
{%- set practical = ['meal_eligible', 'make_time_min', 'home_make_difficulty', 'eat_out_us', 'needs_advance_prep',
                     'special_equipment'] %}
{%- set families = ['citrusy', 'fruity', 'herbal', 'roasted_smoky', 'spicy_warm', 'nutty', 'mushroom', 'caramel',
                    'cheesy', 'dairy_cream', 'coconut', 'numbing', 'marine', 'fermented_bean', 'pickled',
                    'pungent_funk'] %}
{%- set new_dish_source = 'flavor_hunter_relabel' %}
{%- set new_dish_rating_source = 'llm_relabel' %}
{%- set new_dish_risk_note = 'Composition not reviewed yet: ask about every allergen.' %}
with catalog as (
    select * from {{ source('raw', 'catalog_dishes') }}
),

relabel as (
    select
        r.*,
        case when s.dish_id is not null then jsonb_build_object(
            {%- for f in families %}
            '{{ f }}', s.{{ f }}{{ ',' if not loop.last }}
            {%- endfor %}
        ) end as flavour_sources
    from {{ ref('stg_relabel__dishes') }} as r
    left join {{ ref('stg_relabel__flavour_sources') }} as s on s.dish_id = r.dish_id
),

new_dishes as (
    select
        r.*,
        coalesce(
            (select min(c.country_code) from catalog as c where c.concept_id = r.concept_id),
            r.country_code) as place_code,
        exists (select 1 from catalog as c
                where c.concept_id = r.concept_id and c.country_code is not null) as place_from_concept
    from relabel as r
    where not exists (select 1 from catalog as c where c.dish_id = r.dish_id)
)

select
    c.dish_id,
    c.concept_id,
    c.source,
    c.batch,
    c.canonical_name,
    -- AC-11-44: a non-empty relabelled variant label replaces the catalog one; an empty one keeps the catalog label
    coalesce({{ blank_to_null('r.variant_label') }}, c.variant_label) as variant_label,
    c.name_norm,
    c.name_key,
    c.region,
    c.subregion,
    c.country_code,
    c.country_name,
    c.country_source,
    c.meal_role,
    c.gated                    as is_gated,
    c.eligible_after_consensus as is_eligible_after_consensus,
    c.rating_source,
    c.label_version,
    {%- for d in dims %}
    coalesce(r.{{ d }}, c.{{ d }})::float8 as {{ d }},
    {%- endfor %}
    c.hidden_ingredient_risks,
    c.flavour_grammar,
    r.flavour_grammar as flavour_grammar_relabel,
    coalesce(
        r.is_common_version,
        not exists (select 1 from relabel as o where o.concept_id = c.concept_id and o.is_common_version))
        as is_common_version,
    r.rubric_version,
    {%- for d in dims %}
    c.{{ d }}::float8 as {{ d }}_v1,
    {%- endfor %}
    {%- for f in layer3 + practical %}
    r.{{ f }},
    {%- endfor %}
    r.flavour_sources,
    {{ blank_to_null('r.version_note') }} as version_note,
    c._loaded_at as loaded_at
from catalog as c
left join relabel as r on r.dish_id = c.dish_id

union all

select
    n.dish_id,
    n.concept_id,
    '{{ new_dish_source }}' as source,
    null::text as batch,
    n.canonical_name,
    {{ blank_to_null('n.variant_label') }} as variant_label,
    n.name_norm,
    n.name_key,
    n.region,
    n.subregion,
    k.iso2 as country_code,
    k.display_name as country_name,
    case when k.iso2 is null then null when n.place_from_concept then 'concept' else 'region' end
        as country_source,
    n.meal_role,
    false as is_gated,
    false as is_eligible_after_consensus,
    '{{ new_dish_rating_source }}' as rating_source,
    n.rubric_version as label_version,
    {%- for d in dims %}
    n.{{ d }}::float8 as {{ d }},
    {%- endfor %}
    '{{ new_dish_risk_note }}' as hidden_ingredient_risks,
    '{"base": [], "body": [], "accent": []}'::jsonb as flavour_grammar,
    n.flavour_grammar as flavour_grammar_relabel,
    n.is_common_version,
    n.rubric_version,
    {%- for d in dims %}
    null::float8 as {{ d }}_v1,
    {%- endfor %}
    {%- for f in layer3 + practical %}
    n.{{ f }},
    {%- endfor %}
    n.flavour_sources,
    {{ blank_to_null('n.version_note') }} as version_note,
    n.loaded_at
from new_dishes as n
-- the raw country list (what stg_countries reads), so this model adds no dependency on another staging model
left join {{ source('raw', 'countries') }} as k on k.iso2 = n.place_code
