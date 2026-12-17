-- Dietary statuses in long form: one row per dish and rule (13 rules per dish).
-- `status` answers "can a person following `rule` eat this dish?" (enum public.dietary_status).
-- `unknown` is never treated as compatible: the app hides those dishes by default.
select
    d.dish_id,
    r.rule,
    r.status,
    r.source_column
from {{ source('raw', 'catalog_dishes') }} as d
cross join lateral (
    values
        ('vegetarian',    d.veg_status,       'veg_status'),
        ('vegan',         d.vegan_status,     'vegan_status'),
        ('gluten_free',   d.gluten_status,    'gluten_status'),
        ('dairy_free',    d.dairy_status,     'dairy_status'),
        ('peanut_free',   d.peanut_status,    'peanut_status'),
        ('tree_nut_free', d.treenut_status,   'treenut_status'),
        ('sesame_free',   d.sesame_status,    'sesame_status'),
        ('fish_free',     d.fish_status,      'fish_status'),
        ('pork_free',     d.pork_status,      'pork_status'),
        ('halal',         d.halal_status,     'halal_status'),
        ('shellfish_free', d.shellfish_status, 'shellfish_status'),
        ('egg_free',      d.egg_status,       'egg_status'),
        ('soy_free',      d.soy_status,       'soy_status')
) as r (rule, status, source_column)
