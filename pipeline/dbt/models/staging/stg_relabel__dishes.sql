-- The relabelled catalog rows (#258), one per dish id. raw.relabel_dishes keeps every (dish_id, rubric_version)
-- ever loaded; the catalog uses the newest rubric version, whatever the load order (AC-11-50): v2.4 over v2.3.
-- A rubric version the loader would refuse ranks below both, so the gate assert_relabel_rubric_version_accepted
-- still sees it. Columns as delivered (typed), plus the loader-derived name_norm, name_key and country_code.
-- flavour_grammar is reference and display only (AC-11-43).
-- #355 (AC-11-60): the corrections of raw.relabel_corrections (data/seed/relabel_corrections.json) apply here, to the
-- dish ids the relabel has: a set canonical_name (with its name_norm and name_key, the loader's normalisation) or
-- variant_label replaces the delivered value; an entry with merged_into drops the row (stg_relabel__flavour_sources
-- drops its flavour sources too), so it is not in dim_dish and the next publish leaves it out of public.dishes. Raw
-- keeps every delivered row. An entry for a dish id the relabel does not have changes nothing (warn test
-- assert_warn_relabel_correction_skipped); a merge into a dish that is not a kept row of the same concept fails the
-- error test assert_relabel_correction_merge_target. A correction changes no grammar, composition or dietary field.
-- #428 (AC-11-112) [safety]: the one correction of a grammar item is an ingredient removal of the dbt seed
-- relabel_ingredient_removals (data/seed/dietary/relabel_ingredient_removals.csv): in flavour_grammar, every item of
-- the row's tier whose `ingredient` equals the row's `item` exactly gets `ingredient` = `corrected_item`; its
-- prominence, drives, optional flag and position stay, and nothing else changes. Only rows that pass checks (1) to (3), (5) and (6)
-- of macro ingredient_removal_problem apply (an invalid row leaves the delivered text and fails the error test
-- assert_ingredient_removal_valid); a row for a dish id the relabel does not have changes nothing (warn test
-- assert_warn_ingredient_removal_skipped). Raw keeps the delivered text; delivered_flavour_grammar carries it for
-- the error test's check (4).
with corrections as (
    select dish_id, canonical_name, variant_label, merged_into
    from {{ source('raw_seed', 'relabel_corrections') }}
),

removals as materialized (
    select dish_id, tier, item, corrected_item
    from {{ ref('relabel_ingredient_removals') }}
    where {{ ingredient_removal_problem('item', 'remove', 'corrected_item') }} is null
),

ranked as (
    select
        r.*,
        row_number() over (
            partition by r.dish_id
            order by case r.rubric_version when 'v2.4' then 2 when 'v2.3' then 1 else 0 end desc,
                     r._loaded_at desc
        ) as version_rank
    from {{ source('raw_relabel', 'relabel_dishes') }} as r
)

select
    r.dish_id,
    concept_id,
    coalesce(k.canonical_name, r.canonical_name) as canonical_name,
    coalesce(k.variant_label, r.variant_label) as variant_label,
    version_note,
    is_common_version,
    meal_eligible,
    region,
    subregion,
    meal_role,
    sweet,
    salty,
    sour_citrus,
    sour_ferment,
    umami,
    richness,
    chili_heat,
    warm_earthy_spice,
    herbaceous_green,
    allium_pungent,
    hardness,
    elasticity,
    fracturability,
    adhesiveness_viscosity,
    serving_temp,
    funky_ferment,
    bitter,
    pattern,
    sauce_amount,
    sauce_thickness,
    carrier,
    crisp_element,
    crisp_strength,
    main_ingredient,
    main_seasoned,
    eat_format,
    numbing,
    funk_type,
    eaten_with,
    special_equipment,
    make_time_min,
    home_make_difficulty,
    needs_advance_prep,
    eat_out_us,
    case when r.dish_id in (select x.dish_id from removals as x) then coalesce((
        select jsonb_object_agg(t.key, case when jsonb_typeof(t.value) = 'array' then coalesce((
            select jsonb_agg(
                       case when jsonb_typeof(e.value) = 'object' then coalesce((
                           select jsonb_set(e.value, '{ingredient}', to_jsonb(x.corrected_item))
                           from removals as x
                           where x.dish_id = r.dish_id and x.tier = t.key and x.item = e.value ->> 'ingredient'
                           order by x.corrected_item
                           limit 1
                       ), e.value) else e.value end
                       order by e.ord)
            from jsonb_array_elements(t.value) with ordinality as e (value, ord)
        ), '[]'::jsonb) else t.value end)
        from jsonb_each(r.flavour_grammar) as t
    ), r.flavour_grammar) else r.flavour_grammar end as flavour_grammar,
    rubric_version,
    instruction_sha256,
    model_id,
    run_id,
    labelled_at,
    conf,
    human_edited,
    case when k.canonical_name is null then r.name_norm else {{ lexicon_norm('k.canonical_name') }} end
        as name_norm,
    case when k.canonical_name is null then r.name_key
         else replace({{ lexicon_norm('k.canonical_name') }}, ' ', '') end as name_key,
    country_code,
    _loaded_at as loaded_at,
    -- #373 (AC-11-76): the delivered (uncorrected) name and label, read only by int_composition_draft_delivered
    r.canonical_name as delivered_canonical_name,
    {{ blank_to_null('r.variant_label') }} as delivered_variant_label,
    -- #428 (AC-11-112): the delivered grammar before the ingredient removals, read only by the error test
    -- assert_ingredient_removal_valid (check (4))
    r.flavour_grammar as delivered_flavour_grammar
from ranked as r
left join corrections as k on k.dish_id = r.dish_id
where r.version_rank = 1
  and k.merged_into is null
