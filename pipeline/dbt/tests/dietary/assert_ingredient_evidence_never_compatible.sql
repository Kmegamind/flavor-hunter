-- AC-11-13, AC-07-08 (Q10) [safety]: ingredient evidence only ever sets `not_compatible`, and nothing but a catalog
-- label or a definition (implied) can make a status `compatible`.
select dish_id, rule, status, source, derived_from
from {{ ref('int_dietary_derived') }}
where (source = 'ingredients' and status <> 'not_compatible')
   or (status = 'compatible' and source not in ('label', 'implied'))
