{{ config(severity='error') }}
-- AC-11-107 (d), AC-11-110 Gate and Block (#431) [safety]: a `compatible` set by a Claude label has
--   1. an approval row for its batch (label_version, rule) in raw.dietary_label_batch_approvals;
--   2. no recorded `wrong` for that batch in raw.dietary_label_reviews, from any review file at any time;
--   3. no lexicon hit for the rule in its dish's grammar or note at all;
--   4. and the production gate view agrees (int_dietary_claude_labels.is_batch_approved, not is_batch_blocked).
-- 1 and 2 read the raw tables directly, independent of the production gate code, so a `wrong` recorded after the
-- build fails this test until the next build drops the label. A `not_compatible` needs no approval.
-- Fails with one row per offending status and problem.
with applied as (
    select dish_id, rule, derived_from, has_any_lexicon_hit
    from {{ ref('int_dietary_derived') }}
    where source = 'claude_label' and status = 'compatible'
)

select a.dish_id, a.rule, a.derived_from, 'batch not approved' as problem
from applied as a
where not exists (select 1 from {{ source('raw', 'dietary_label_batch_approvals') }} as b
                  where b.label_version = a.derived_from and b.rule = a.rule)

union all

select a.dish_id, a.rule, a.derived_from, 'batch has a recorded wrong'
from applied as a
where exists (select 1 from {{ source('raw', 'dietary_label_reviews') }} as w
              where w.label_version = a.derived_from and w.rule = a.rule and w.verdict = 'wrong')

union all

select a.dish_id, a.rule, a.derived_from, 'lexicon hit'
from applied as a
where a.has_any_lexicon_hit is distinct from false

union all

select a.dish_id, a.rule, a.derived_from, 'gate view: no stored row, batch not approved or blocked'
from applied as a
left join {{ ref('int_dietary_claude_labels') }} as c
  on c.dish_id = a.dish_id and c.rule = a.rule and c.label_version = a.derived_from
where c.dish_id is null or c.is_batch_blocked or not c.is_batch_approved
