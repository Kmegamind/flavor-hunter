-- #355: a table, not a view. Its draft_expand expression is large enough that Postgres JIT-compiles it
-- (~0.17 s on PG15) on every query that reads this model, and dozens of models and tests read it; as a table the
-- expansion runs once per build. Same rows and columns as the view; rebuilt by every dbt build.
{{ config(materialized='table') }}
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
-- #264 (AC-11-56 [safety]): the switch to catalog. A new dish whose approval (raw.composition_draft_approvals,
-- written by the spot-check gate) has the label_version `relabel-<rubric_version>` and the draft_sha256 of its
-- current draft grammar (the relabel grammar after the expansion rules, macro draft_expand, AC-11-55), and whose
-- draft grammar has a known structure with a body item, gets that grammar as its flavour_grammar
-- (is_draft_approved true); dim_dish then publishes it as `catalog`, and the catalog models derive
-- its ingredient and dietary rows from that grammar (the same macros as the draft models, so they equal its draft
-- rows). Everything else about it stays as above (the fixed note too). Without a matching approval nothing changes,
-- one non-matching `sheet` approval blocks every dish of that sheet, and an `owner_review` approval (the owner's
-- per-dish ok on an unchanged draft) stands alone (approval_matches below).
-- Country (AC-11-56): a reviewed dish-origins row (applied in the Python catalog staging; a blank-place `shared`
-- row leaves country_source `shared`, AC-11-61), then a non-blank
-- catalog code (the dish's own, or for a new dish its concept's), then the research side file
-- (raw.relabel_country_codes, which may set a `shared` row with no code), then the loader's rule.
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

-- #264 (AC-11-55): the draft grammar of each new relabel dish (the same macro as int_composition_draft)
new_drafts as (
    -- the same description texts as int_composition_draft reads from this model (blank labels and notes as null)
    select r.dish_id,
           {{ draft_expand('r.flavour_grammar', 'r.canonical_name', blank_to_null('r.variant_label'), 'r.dish_id',
                           blank_to_null('r.version_note')) }} as grammar
    from relabel as r
    where not exists (select 1 from catalog as c where c.dish_id = r.dish_id)
),

-- #264: the side file's country codes (AC-11-56); a blank code is stored as null (only with `shared`)
side_countries as (
    select s.dish_id, s.country_code, s.country_source, k.display_name as country_name
    from {{ source('raw_country_codes', 'relabel_country_codes') }} as s
    left join {{ source('raw', 'countries') }} as k on k.iso2 = s.country_code
),

-- #264 (AC-11-56 Fail [safety], review round 2; owner review 2026-12-27): an approval still matches when its dish
-- is a new relabel dish whose current label_version and draft_sha256 (of the expanded draft) equal the approved
-- ones. One `sheet` approval that no longer matches (a changed draft, a dish gone from the relabel or now in the
-- catalog) blocks every `sheet` approval of that sheet (same review_id), so no dish of a sheet switches once the
-- sheet no longer describes the current drafts. An `owner_review` approval stands alone.
approval_matches as (
    select
        a.dish_id,
        a.approval_kind,
        a.review_id,
        a.draft_sha256,
        a.approved_at,
        coalesce(
            r.dish_id is not null
            and nd.dish_id is not null
            and a.label_version = 'relabel-' || r.rubric_version
            and a.draft_sha256 = {{ draft_sha256('nd.grammar') }},
            false) as is_match
    from {{ source('raw', 'composition_draft_approvals') }} as a
    left join relabel as r on r.dish_id = a.dish_id
    left join new_drafts as nd on nd.dish_id = a.dish_id
),

-- #334 (AC-11-67 Block (4) [safety]): an approval on a draft hash the owner marked `wrong`
-- (raw.composition_owner_reviews) never switches its dish, also when it was loaded before the `wrong` row
valid_approvals as (
    select m.dish_id
    from approval_matches as m
    where m.is_match
      and not exists (select 1 from {{ source('raw', 'composition_owner_reviews') }} as w
                      where w.verdict = 'wrong' and w.dish_id = m.dish_id and w.draft_sha256 = m.draft_sha256)
      -- #390 (AC-11-88 Block (4)): a blocking refused `wrong` row: at its marked hash, or (null hash, not released
      -- by a verdict on the dish recorded later) at every hash; also for an approval loaded before it
      and not exists (select 1 from {{ source('raw', 'composition_refused_wrongs') }} as r
                      where r.dish_id = m.dish_id
                        and (r.marked_sha256 = m.draft_sha256
                             or (r.marked_sha256 is null
                                 and not exists (select 1 from {{ source('raw', 'composition_owner_reviews') }} as o
                                                 where o.dish_id = r.dish_id and o.recorded_at > r.recorded_at))))
      -- #373 (AC-11-67 Later wrong): a `wrong` of the dish (any hash) recorded after the approval voids it, also
      -- when the draft is back at the approved hash
      and not {{ approval_voided_by_later_wrong('m.dish_id', 'm.approved_at') }}
      and (m.approval_kind = 'owner_review'
           or not exists (select 1 from approval_matches as b
                          where b.approval_kind = 'sheet' and b.review_id = m.review_id and not b.is_match))
),

new_dishes as (
    select
        r.*,
        nd.grammar as draft_grammar,
        exists (select 1 from valid_approvals as a where a.dish_id = r.dish_id)
        and {{ draft_structure_known('nd.grammar') }} as is_draft_approved,
        coalesce(
            (select min(c.country_code) from catalog as c where c.concept_id = r.concept_id),
            r.country_code) as place_code,
        exists (select 1 from catalog as c
                where c.concept_id = r.concept_id and c.country_code is not null) as place_from_concept
    from relabel as r
    join new_drafts as nd on nd.dish_id = r.dish_id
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
    -- #264 (AC-11-56): a non-blank catalog code wins; else the side file's row (code or `shared`).
    -- #306 (AC-11-61, AC-11-65): a reviewed blank-place `shared` dish-origins row (country_source `shared`, set in
    -- the Python staging) also wins: the side file never gives that dish a code.
    case when nullif(trim(c.country_code), '') is null and c.country_source is distinct from 'shared'
              and sc.dish_id is not null
         then sc.country_code else c.country_code end as country_code,
    case when nullif(trim(c.country_code), '') is null and c.country_source is distinct from 'shared'
              and sc.dish_id is not null
         then sc.country_name else c.country_name end as country_name,
    case when nullif(trim(c.country_code), '') is null and c.country_source is distinct from 'shared'
              and sc.dish_id is not null
         then sc.country_source else c.country_source end as country_source,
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
    c._loaded_at as loaded_at,
    false as is_draft_approved
from catalog as c
left join relabel as r on r.dish_id = c.dish_id
left join side_countries as sc on sc.dish_id = c.dish_id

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
    -- #264 (AC-11-56): the concept's catalog code wins; else the side file's row; else the loader's rule
    case when n.place_from_concept or sc.dish_id is null then k.iso2 else sc.country_code end as country_code,
    case when n.place_from_concept or sc.dish_id is null then k.display_name else sc.country_name end
        as country_name,
    case
        when n.place_from_concept then 'concept'
        when sc.dish_id is not null then sc.country_source
        when k.iso2 is not null then 'region'
    end as country_source,
    n.meal_role,
    false as is_gated,
    false as is_eligible_after_consensus,
    '{{ new_dish_rating_source }}' as rating_source,
    n.rubric_version as label_version,
    {%- for d in dims %}
    n.{{ d }}::float8 as {{ d }},
    {%- endfor %}
    '{{ new_dish_risk_note }}' as hidden_ingredient_risks,
    -- AC-11-49: no catalog grammar until the spot check passes; AC-11-56: then the approved draft grammar
    case when n.is_draft_approved then n.draft_grammar
         else '{"base": [], "body": [], "accent": []}'::jsonb end as flavour_grammar,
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
    n.loaded_at,
    n.is_draft_approved
from new_dishes as n
-- the raw country list (what stg_countries reads), so this model adds no dependency on another staging model
left join {{ source('raw', 'countries') }} as k on k.iso2 = n.place_code
left join side_countries as sc on sc.dish_id = n.dish_id
