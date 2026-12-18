{{ config(schema='intermediate', materialized='view') }}
-- Catalog labels that disagree with ingredient evidence or with a definition (#16). int_dietary_derived never
-- corrects a label (see the kinds in _int_dietary.yml). Every kind except `implied_blocked` fails `dbt build`
-- (tests/dietary/assert_no_dietary_label_contradictions.sql, #128): fix the label in the catalog instead.
with d as (
    select x.*, c.canonical_name
    from {{ ref('int_dietary_derived') }} as x
    join {{ ref('stg_catalog__dishes') }} as c using (dish_id)
)

select dish_id, canonical_name, rule, 'label_vs_ingredient' as kind, labelled_status, status,
       'required ingredient(s): ' || required_hits as detail
from d
where labelled_status = 'compatible' and required_hits is not null

union all
select dish_id, canonical_name, rule, 'implied_vs_label', labelled_status, status,
       implied_from || ' compatible, label ' || labelled_status
from d
where implied_from is not null and labelled_status not in ('compatible', 'unknown')

union all
select dish_id, canonical_name, rule, 'implied_vs_ingredient', labelled_status, status,
       implied_from || ' compatible, required ingredient(s): ' || required_hits
from d
where implied_from is not null and labelled_status = 'unknown' and required_hits is not null

union all
select dish_id, canonical_name, rule, 'implied_blocked', labelled_status, status,
       implied_from || ' compatible, but '
       || case when not is_structure_known then 'ingredient structure unknown'
               else 'an optional / may-contain ingredient or the risk note matches the lexicon' end
from d
where is_implied_blocked and required_hits is null
