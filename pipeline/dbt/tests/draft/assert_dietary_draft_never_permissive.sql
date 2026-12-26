{{ config(severity='error') }}
-- AC-11-55 (#264) [safety]: a draft dish has no catalog label and no LLM label, so its draft dietary statuses can only
-- be `unknown` or `not_compatible`. Fails when a draft row is `compatible`, `omit_on_request` or `variant_only`, or
-- when a draft dish does not have exactly 13 rows (one per rule) with a non-null status. Select only.
with draft as (
    select * from {{ ref('int_dietary_derived_draft') }}
),

dishes as (
    select dish_id from {{ ref('int_composition_draft') }}
)

select d.dish_id, d.rule, d.status::text as status, 'permissive draft status' as problem
from draft as d
where d.status::text in ('compatible', 'omit_on_request', 'variant_only')

union all

select d.dish_id, d.rule, null, 'null draft status'
from draft as d
where d.status is null

union all

select x.dish_id, null, null, 'draft dish without exactly 13 rules with a status'
from dishes as x
left join draft as d on d.dish_id = x.dish_id and d.status is not null
group by x.dish_id
having count(distinct d.rule) <> 13 or count(d.rule) <> 13
