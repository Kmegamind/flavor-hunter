{{ config(severity='error') }}
-- AC-11-50 (#258, review-correctness finding 2): the dish row and the flavour-source row the catalog uses for one
-- dish come from the same rubric version. The newest version is picked separately in each staging model, so a
-- later delivery whose dishes file has a dish as v2.4 but whose sources file lacks it would otherwise combine v2.4
-- dims with v2.3 flavour sources.
select d.dish_id, d.rubric_version as dish_rubric_version, s.rubric_version as sources_rubric_version
from {{ ref('stg_relabel__dishes') }} as d
join {{ ref('stg_relabel__flavour_sources') }} as s on s.dish_id = d.dish_id
where d.rubric_version::text is distinct from s.rubric_version::text
