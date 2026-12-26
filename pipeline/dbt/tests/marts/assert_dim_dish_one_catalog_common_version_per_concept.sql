{{ config(severity='error') }}
-- AC-11-44, AC-12-24, AC-11-48 (#284): every concept that has a catalog row has exactly one is_common_version row,
-- and that row is a catalog row, not relabel_pending (the app shows the common version and the version_id insert
-- trigger stores it, so it must be a dish the app may recommend). A concept with only relabel_pending rows (a dish
-- new after the relabel load, AC-11-49) is not checked here; tests/relabel/ checks the delivered rows.
select
    concept_id,
    count(*) filter (where is_common_version) as common_versions,
    count(*) filter (where is_common_version and source = 'catalog') as catalog_common_versions
from {{ ref('dim_dish') }}
group by concept_id
having count(*) filter (where source = 'catalog') > 0
   and (count(*) filter (where is_common_version) <> 1
        or count(*) filter (where is_common_version and source = 'catalog') <> 1)
