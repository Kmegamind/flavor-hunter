-- AC-11-06: aliases come only from the dish's best counted match (exact, alias, fuzzy_high) of that source.
select a.dish_id, a.alias, a.source, a.external_id
from {{ ref('dish_aliases') }} as a
where not exists (
    select 1
    from {{ ref('int_dish_external_matches') }} as m
    where m.dish_id = a.dish_id
      and m.external_id = a.external_id
      and m.source = split_part(a.source, '_', 1)
      and m.is_counted
      and m.is_best_for_dish
      and m.tier = a.match_tier)
