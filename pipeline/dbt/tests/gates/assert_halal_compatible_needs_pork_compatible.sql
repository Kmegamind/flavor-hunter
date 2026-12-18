{{ config(severity='error') }}
-- AC-07-07 [safety]: eligibility uses the halal status, so a dish whose pork status is not `compatible` can never
-- be halal `compatible` (also covered by the ordering gate; kept on its own so the rule reads in one line).
select h.dish_id, h.status as halal_status, p.status as pork_status
from {{ ref('dish_dietary') }} as h
left join {{ ref('dish_dietary') }} as p on p.dish_id = h.dish_id and p.rule = 'pork_free'
where h.rule = 'halal'
  and h.status::text = 'compatible'
  and p.status::text is distinct from 'compatible'
