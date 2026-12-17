-- Every catalog cuisine region has a prior for both meal groups and all 17 dimensions (2 x 17 rows).
with regions as (select distinct region from {{ ref('stg_catalog__dishes') }}),
got as (select region, count(*) as n from {{ ref('region_priors') }} group by region)
select r.region, coalesce(g.n, 0) as rows_found, 34 as rows_expected
from regions r
left join got g using (region)
where coalesce(g.n, 0) <> 34
