{{ config(severity='error') }}
-- AC-11-42, AC-11-46 (#258): every loaded row was labelled under rubric v2.3 or v2.4; nothing else is accepted.
select 'dishes' as file, dish_id, rubric_version
from {{ ref('stg_relabel__dishes') }}
where rubric_version is null or rubric_version not in ('v2.3', 'v2.4')
union all
select 'flavour_sources', dish_id, rubric_version
from {{ ref('stg_relabel__flavour_sources') }}
where rubric_version is null or rubric_version not in ('v2.3', 'v2.4')
