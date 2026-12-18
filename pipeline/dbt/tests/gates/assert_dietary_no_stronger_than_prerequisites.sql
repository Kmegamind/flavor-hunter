{{ config(severity='error') }}
-- AC-11-09, AC-07-07 [safety]: when vegetarian, vegan or halal is `omit_on_request` or `compatible`, it is no
-- stronger than each prerequisite rule, in the order
--   not_compatible < variant_only < unknown < omit_on_request < compatible.
-- Prerequisites: vegetarian: fish, pork (+ shellfish); vegan: vegetarian, dairy, fish, pork (+ shellfish, egg);
-- halal: pork. Shellfish and egg count once labelled: they are `unknown` for every dish until labelling starts
-- (decision 2026-12-17), so an `unknown` there is skipped; any other status of theirs is checked. A skipped
-- `unknown` is still safe: the shellfish- or egg-free filter hides the dish on its own.
-- Fails with one row per dish, rule and prerequisite that is weaker than the rule.
with rank (status, strength) as (
    values ('not_compatible', 1), ('variant_only', 2), ('unknown', 3), ('omit_on_request', 4), ('compatible', 5)
),

prerequisite (rule, prerequisite, once_labelled) as (
    values ('vegetarian', 'fish_free', false), ('vegetarian', 'pork_free', false),
           ('vegetarian', 'shellfish_free', true),
           ('vegan', 'vegetarian', false), ('vegan', 'dairy_free', false), ('vegan', 'fish_free', false),
           ('vegan', 'pork_free', false), ('vegan', 'shellfish_free', true), ('vegan', 'egg_free', true),
           ('halal', 'pork_free', false)
),

statuses as (
    select d.dish_id, d.rule, d.status::text as status, r.strength
    from {{ ref('dish_dietary') }} as d
    join rank as r on r.status = d.status::text
)

select s.dish_id, s.rule, s.status, p.prerequisite, q.status as prerequisite_status
from statuses as s
join prerequisite as p on p.rule = s.rule
join statuses as q on q.dish_id = s.dish_id and q.rule = p.prerequisite
where s.status in ('omit_on_request', 'compatible')
  and q.strength < s.strength
  and not (p.once_labelled and q.status = 'unknown')
