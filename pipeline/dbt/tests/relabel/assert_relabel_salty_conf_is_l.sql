{{ config(severity='error') }}
-- AC-11-42, AC-11-47 (#258): the salty gates failed, so salty is stored with confidence fixed at `l` on every row.
select dish_id, conf::jsonb ->> 'salty' as salty_conf
from {{ ref('stg_relabel__dishes') }}
where (conf::jsonb ->> 'salty') is distinct from 'l'
