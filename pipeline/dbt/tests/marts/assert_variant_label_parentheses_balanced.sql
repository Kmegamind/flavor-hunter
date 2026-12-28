{{ config(severity='error') }}
-- AC-11-60 (#355): every dim_dish.variant_label has balanced parentheses. A row is listed when, reading left to
-- right, the label closes a parenthesis it has not opened, or when it ends with one still open (the EA-CN-003
-- split: "soupy sesame-peanut (Taiwan" and "overseas)"). Postgres 15 compatible; select only. Publish stops on it
-- (AC-11-08).
with labels as (
    select dish_id, variant_label
    from {{ ref('dim_dish') }}
    where variant_label is not null
      and (strpos(variant_label, '(') > 0 or strpos(variant_label, ')') > 0)
)

select l.dish_id, l.variant_label
from labels as l
where exists (
        select 1
        from generate_series(1, length(l.variant_label)) as i
        where length(left(l.variant_label, i)) - length(replace(left(l.variant_label, i), ')', ''))
            > length(left(l.variant_label, i)) - length(replace(left(l.variant_label, i), '(', ''))
    )
   or length(l.variant_label) - length(replace(l.variant_label, '(', ''))
      <> length(l.variant_label) - length(replace(l.variant_label, ')', ''))
