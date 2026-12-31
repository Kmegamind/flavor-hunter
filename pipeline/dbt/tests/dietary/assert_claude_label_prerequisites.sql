{{ config(severity='error') }}
-- AC-11-107 (c), (e), (f), AC-11-09, AC-11-13, 07 AC-07-09 (#431) [safety]:
--   1. a `compatible` set by a Claude label has every prerequisite `compatible` in the final statuses: fish needs
--      shellfish (the legacy fish rule covers shellfish); vegetarian needs fish, pork and shellfish; vegan needs
--      vegetarian, dairy, fish, pork, shellfish and egg; halal needs pork;
--   2. (c) a Claude label only fills a status the catalog label left `unknown` and no definition implied;
--   3. (c) never where a required ingredient is evidence for the rule (ingredient evidence wins, AC-11-13);
--   4. (f) never where a rule whose definition covers this one (vegan -> dairy, egg, shellfish; vegetarian ->
--      shellfish; legacy fish -> shellfish) is `omit_on_request` or `compatible` in the catalog label.
-- The lists are written out here, not read from the production macro. Fails with one row per offending status.
with prerequisites (rule, prerequisite) as (
    values ('fish_free', 'shellfish_free'), ('halal', 'pork_free'),
           ('vegetarian', 'fish_free'), ('vegetarian', 'pork_free'), ('vegetarian', 'shellfish_free'),
           ('vegan', 'vegetarian'), ('vegan', 'dairy_free'), ('vegan', 'fish_free'), ('vegan', 'pork_free'),
           ('vegan', 'shellfish_free'), ('vegan', 'egg_free')
),

covers (rule, source_rule) as (
    values ('dairy_free', 'vegan'), ('egg_free', 'vegan'), ('shellfish_free', 'vegan'),
           ('shellfish_free', 'vegetarian'), ('shellfish_free', 'fish_free')
),

applied as (
    select * from {{ ref('int_dietary_derived') }} where source = 'claude_label'
)

select d.dish_id, d.rule, p.prerequisite, q.status::text as prerequisite_status,
       'prerequisite not compatible' as problem
from applied as d
join prerequisites as p on p.rule = d.rule
left join {{ ref('int_dietary_derived') }} as q on q.dish_id = d.dish_id and q.rule = p.prerequisite
where d.status = 'compatible'
  and q.status is distinct from 'compatible'

union all

select d.dish_id, d.rule, null, null, 'claude label on a status decided before it'
from applied as d
where d.labelled_status is distinct from 'unknown' or d.implied_from is not null

union all

select d.dish_id, d.rule, null, null, 'claude label where a required ingredient is evidence'
from applied as d
where d.required_hits is not null
  and d.rule in ('shellfish_free', 'egg_free', 'soy_free', 'pork_free', 'halal', 'fish_free', 'dairy_free',
                 'vegetarian', 'vegan')

union all

select d.dish_id, d.rule, c.source_rule, y.status::text, 'claude label on a rule a definition covers'
from applied as d
join covers as c on c.rule = d.rule
join {{ ref('stg_catalog__dietary') }} as y on y.dish_id = d.dish_id and y.rule = c.source_rule
where y.status in ('omit_on_request', 'compatible')
