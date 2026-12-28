{{ config(severity='warn') }}
-- AC-11-60 (#355): a relabel correction for a dish id the relabel does not have is skipped (it changes nothing) and
-- listed here; it never fails the build. Select only.
select k.dish_id, k.canonical_name, k.variant_label, k.merged_into
from {{ source('raw_seed', 'relabel_corrections') }} as k
where not exists (
    select 1 from {{ source('raw_relabel', 'relabel_dishes') }} as r where r.dish_id = k.dish_id
)
