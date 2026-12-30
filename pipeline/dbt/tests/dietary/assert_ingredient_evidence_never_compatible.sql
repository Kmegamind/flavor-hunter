-- AC-11-13, AC-07-08 (Q10) [safety]: ingredient evidence only ever sets `not_compatible`, and nothing but a catalog
-- label, a definition (implied), a gated LLM label (llm_draft, #96) or a gated Claude label (claude_label,
-- #431, AC-11-107; its gate is checked by assert_claude_label_*) can make a status `compatible`.
select dish_id, rule, status, source, derived_from
from {{ ref('int_dietary_derived') }}
where (source = 'ingredients' and status <> 'not_compatible')
   or (status = 'compatible' and source not in ('label', 'implied', 'llm_draft', 'claude_label'))
