{{ config(severity='error') }}
-- AC-11-49 [safety] (#258, review-safety finding 1): a `relabel_pending` dish has no reviewed composition, so no
-- rule may show it. None of its dish_dietary rows is compatible, omit_on_request or variant_only; only unknown or
-- not_compatible. Holds on the real catalog on every run, not only on the test fixture.
select d.dish_id, x.rule, x.status
from {{ ref('dim_dish') }} as d
join {{ ref('dish_dietary') }} as x on x.dish_id = d.dish_id
where d.source = 'relabel_pending'
  and x.status::text in ('compatible', 'omit_on_request', 'variant_only')
