{{ config(severity='error') }}
-- AC-11-60 (#355): a relabel correction with `merged_into` must name a kept row of the same concept. Listed: an entry
-- merged into itself, or an entry for a delivered dish whose target is not a row of stg_relabel__dishes (missing, or
-- itself merged away) or belongs to another concept. An entry for a dish id the relabel lacks is skipped here and
-- listed by the warn test assert_warn_relabel_correction_skipped. Postgres 15 compatible; select only.
with merges as (
    select k.dish_id, k.merged_into
    from {{ source('raw_seed', 'relabel_corrections') }} as k
    where k.merged_into is not null
),

delivered as (
    select distinct r.dish_id, r.concept_id
    from {{ source('raw_relabel', 'relabel_dishes') }} as r
)

select m.dish_id, m.merged_into
from merges as m
left join {{ ref('stg_relabel__dishes') }} as t on t.dish_id = m.merged_into
where m.merged_into = m.dish_id
   or (exists (select 1 from delivered as d where d.dish_id = m.dish_id)
       and (t.dish_id is null
            or not exists (select 1 from delivered as d
                           where d.dish_id = m.dish_id and d.concept_id = t.concept_id)))
