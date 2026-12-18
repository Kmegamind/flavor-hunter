-- AC-11-14 [safety]: an implied value only fills `unknown`; it never overrides a labelled status (above all
-- `not_compatible`) or a required grammar ingredient that matches the rule's lexicon.
-- Also: a `not_compatible` label always survives derivation.
select d.dish_id, d.rule, d.status, d.source, l.status as labelled_status
from {{ ref('int_dietary_derived') }} as d
join {{ ref('stg_catalog__dietary') }} as l using (dish_id, rule)
where (d.source = 'implied'
       and (l.status <> 'unknown'
            or exists (select 1 from {{ ref('int_dietary_ingredient_hits') }} as h
                       where h.dish_id = d.dish_id and h.rule_key = left(l.source_column, -7)
                         and h.origin = 'grammar' and h.match_class = 'definite' and not h.is_optional)))
   or (l.status = 'not_compatible' and d.status <> 'not_compatible')
