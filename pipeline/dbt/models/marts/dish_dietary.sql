-- Dietary status per dish and rule, 13 rows per dish: the table the app loads as `dish_dietary`.
-- Statuses come from int_dietary_derived (#16) unchanged (tests/marts/assert_dish_dietary_equals_derived.sql):
-- catalog label, `not_compatible` from a required ingredient, `compatible` implied by a definition (Q26), or a
-- gated LLM shellfish / egg / soy label (`llm_draft`, #96).
-- `unknown` is never treated as compatible; the app hides those dishes from users with that rule.
select
    d.dish_id,
    d.rule,
    d.status,
    d.source as status_source,
    d.derived_from,
    d.labelled_status,
    c.hidden_ingredient_risks
from {{ ref('int_dietary_derived') }} as d
join {{ ref('stg_catalog__dishes') }} as c on c.dish_id = d.dish_id
