{{ config(severity='error') }}
-- AC-11-42 (#258): numbing is tied to the numbing flavour source (rubric block rule C6): numbing > 0 needs a
-- numbing source above 0, and a numbing source >= 0.3 needs numbing > 0. A dish without a flavour-source row fails.
select d.dish_id, d.numbing::text as numbing, s.numbing as numbing_source
from {{ ref('stg_relabel__dishes') }} as d
left join {{ ref('stg_relabel__flavour_sources') }} as s on s.dish_id = d.dish_id
where s.dish_id is null
   or (d.numbing::numeric > 0 and coalesce(s.numbing::numeric, 0) = 0)
   or (d.numbing::numeric = 0 and s.numbing::numeric >= 0.3)
