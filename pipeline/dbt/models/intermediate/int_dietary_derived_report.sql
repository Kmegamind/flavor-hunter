{{ config(schema='intermediate', materialized='view') }}
-- Dietary status counts per rule before (catalog label) and after derivation (#16), including the implied counts
-- per rule that AC-11-14 asks the report to list.
select
    rule,
    count(*) as n_dishes,
    count(*) filter (where labelled_status = 'unknown') as n_unknown_before,
    count(*) filter (where status = 'unknown') as n_unknown_after,
    count(*) filter (where labelled_status = 'compatible') as n_compatible_before,
    count(*) filter (where status = 'compatible') as n_compatible_after,
    count(*) filter (where labelled_status = 'not_compatible') as n_not_compatible_before,
    count(*) filter (where status = 'not_compatible') as n_not_compatible_after,
    count(*) filter (where source = 'ingredients') as n_from_ingredients,
    count(*) filter (where source = 'implied') as n_implied,
    count(*) filter (where source = 'implied' and implied_from like '%vegan%') as n_implied_with_vegan,
    count(*) filter (where source = 'implied' and implied_from like '%vegetarian%') as n_implied_with_vegetarian,
    count(*) filter (where source = 'implied' and implied_from like '%fish_free%') as n_implied_with_fish_free,
    count(*) filter (where is_implied_blocked) as n_implied_blocked,
    count(*) filter (where source = 'llm_draft' and status = 'compatible') as n_llm_draft_compatible,
    count(*) filter (where source = 'llm_draft' and status = 'not_compatible') as n_llm_draft_not_compatible
from {{ ref('int_dietary_derived') }}
group by rule
