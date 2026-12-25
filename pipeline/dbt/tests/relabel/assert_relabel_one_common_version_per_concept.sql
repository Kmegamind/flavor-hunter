{{ config(severity='error') }}
-- AC-11-44 (#258): every concept has exactly one row with is_common_version = true.
select concept_id, count(*) filter (where is_common_version) as common_versions, count(*) as versions
from {{ ref('stg_relabel__dishes') }}
group by concept_id
having count(*) filter (where is_common_version) <> 1
