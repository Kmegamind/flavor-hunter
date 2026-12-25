-- Dietary statuses in long form: one row per dish and rule (13 rules per dish).
-- `status` answers "can a person following `rule` eat this dish?" (enum public.dietary_status).
-- `unknown` is never treated as compatible: the app hides those dishes by default.
--
-- #258 (AC-11-49 [safety]): a dish new after the relabel load (in stg_catalog__dishes, not in the catalog) gets
-- no dietary data from the relabel: all 13 rules `unknown`, so it is hidden by default until the existing dietary
-- pipeline derives its composition and dietary rows. Catalog dishes keep their statuses unchanged (AC-11-43).
{%- set rules = [('vegetarian', 'veg_status'), ('vegan', 'vegan_status'), ('gluten_free', 'gluten_status'),
                 ('dairy_free', 'dairy_status'), ('peanut_free', 'peanut_status'),
                 ('tree_nut_free', 'treenut_status'), ('sesame_free', 'sesame_status'),
                 ('fish_free', 'fish_status'), ('pork_free', 'pork_status'), ('halal', 'halal_status'),
                 ('shellfish_free', 'shellfish_status'), ('egg_free', 'egg_status'), ('soy_free', 'soy_status')] %}
select
    d.dish_id,
    r.rule,
    r.status,
    r.source_column
from {{ source('raw', 'catalog_dishes') }} as d
cross join lateral (
    values
        {%- for rule, col in rules %}
        ('{{ rule }}', d.{{ col }}, '{{ col }}'){{ ',' if not loop.last }}
        {%- endfor %}
) as r (rule, status, source_column)

union all

select
    n.dish_id,
    r.rule,
    'unknown'::public.dietary_status as status,
    r.source_column
from {{ ref('stg_catalog__dishes') }} as n
cross join (
    values
        {%- for rule, col in rules %}
        ('{{ rule }}', '{{ col }}'){{ ',' if not loop.last }}
        {%- endfor %}
) as r (rule, source_column)
where not exists (select 1 from {{ source('raw', 'catalog_dishes') }} as c where c.dish_id = n.dish_id)
