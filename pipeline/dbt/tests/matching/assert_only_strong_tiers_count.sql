-- AC-11-06: only exact, alias and fuzzy_high count as matches; fuzzy_review and related_contains never do.
-- Checks the model's flag against the tier, and against the flag the matcher wrote to raw.
select m.match_key, m.tier, m.is_counted, c.is_counted as raw_is_counted
from {{ ref('int_dish_external_matches') }} as m
join {{ source('raw_match', 'external_match_candidates') }} as c
    on c.source = m.source and c.dish_id = m.dish_id and c.external_id = m.external_id
where m.is_counted <> (m.tier in ('exact', 'alias', 'fuzzy_high'))
   or c.is_counted <> m.is_counted
   or (m.tier in ('fuzzy_review', 'related_contains') and m.is_counted)
