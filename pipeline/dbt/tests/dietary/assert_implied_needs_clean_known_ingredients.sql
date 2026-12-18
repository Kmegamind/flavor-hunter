-- #16 safety stance for a derived `compatible`: an implied `compatible` needs a fully known ingredient structure and
-- no lexicon match of any kind for the rule (term, hidden form or may-contain; optional or not; grammar ingredient
-- or hidden-ingredient-risk note). Otherwise the status stays `unknown`.
select d.dish_id, d.rule, d.status, d.is_structure_known
from {{ ref('int_dietary_derived') }} as d
join {{ ref('stg_catalog__dietary') }} as l using (dish_id, rule)
where d.source = 'implied'
  and (d.status <> 'compatible'
       or not d.is_structure_known
       or exists (select 1 from {{ ref('int_dietary_ingredient_hits') }} as h
                  where h.dish_id = d.dish_id and h.rule_key = left(l.source_column, -7)))
