{{ config(severity='error') }}
-- AC-11-09 [safety]: no status the app loads is `compatible` when a required (non-optional) ingredient in the
-- dish's flavour grammar matches that rule's ingredient lexicon as a term or hidden form (`definite`).
-- The same rule as the #128 label gate (tests/dietary/assert_no_dietary_label_contradictions.sql), checked on the
-- final mart, whatever source (label or implied) the status came from. Optional ingredients are variants and
-- may-contain matches keep a status `unknown` upstream, so neither counts here.
select d.dish_id, d.rule, d.status, d.status_source, h.ingredient, h.matched_terms
from {{ ref('dish_dietary') }} as d
join {{ ref('stg_catalog__dietary') }} as l on l.dish_id = d.dish_id and l.rule = d.rule
join {{ ref('int_dietary_ingredient_hits') }} as h
  on h.dish_id = d.dish_id and h.rule_key = left(l.source_column, -7)
where d.status::text = 'compatible'
  and h.origin = 'grammar'
  and h.match_class = 'definite'
  and not h.is_optional
