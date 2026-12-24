{{ config(severity='error') }}
-- AC-11-42 (#258): per-field confidence is a JSON object whose values are `h`, `m` or `l`.
select d.dish_id, d.conf::text as conf
from {{ ref('stg_relabel__dishes') }} as d
where d.conf is null
   or jsonb_typeof(d.conf::jsonb) <> 'object'
   or exists (
       select 1 from jsonb_each(case when jsonb_typeof(d.conf::jsonb) = 'object' then d.conf::jsonb
                                     else '{}'::jsonb end) as c (field, value)
       where c.value not in ('"h"'::jsonb, '"m"'::jsonb, '"l"'::jsonb))
