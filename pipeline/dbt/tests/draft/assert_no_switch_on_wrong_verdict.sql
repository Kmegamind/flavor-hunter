{{ config(severity='error') }}
-- AC-11-67 Block (4) (#334), AC-11-88 Block (4) (#390) [safety]: no `source = catalog` dish may be on a draft the
-- owner marked `wrong`. Fails when a `catalog` dish of dim_dish has a published grammar whose hash (the draft_sha256
-- of the draft it was switched with; int_composition_draft holds no row for a switched dish) has
--   (1) a `wrong` row in raw.composition_owner_reviews, or
--   (2) a blocking row in raw.composition_refused_wrongs (the `wrong` rows of a refused review file, AC-11-88): a row
--       whose marked_sha256 equals that hash, or a row with a null marked_sha256 ("any hash") that is not released;
--       a null-hash row is released once raw.composition_owner_reviews holds a row for the dish (any verdict) whose
--       recorded_at is later than the refused row's recorded_at,
-- whether that row was loaded before or after the approval. Not limited to is_draft_approved, so a dish switched by
-- any other path is caught too. Select only.
with switched as (
    select d.dish_id, {{ draft_sha256('s.flavour_grammar') }} as h
    from {{ ref('dim_dish') }} as d
    join {{ ref('stg_catalog__dishes') }} as s on s.dish_id = d.dish_id
    where d.source = 'catalog'
)

select w.dish_id, w.draft_sha256, w.review_id, w.review_file, 'wrong verdict' as problem
from switched as c
join {{ source('raw', 'composition_owner_reviews') }} as w
  on w.dish_id = c.dish_id
 and w.verdict = 'wrong'
 and w.draft_sha256 = c.h

union all

select r.dish_id, c.h, r.refused_file_sha256, r.review_file, 'refused wrong row' as problem
from switched as c
join {{ source('raw', 'composition_refused_wrongs') }} as r
  on r.dish_id = c.dish_id
where r.marked_sha256 = c.h
   or (r.marked_sha256 is null
       and not exists (select 1 from {{ source('raw', 'composition_owner_reviews') }} as o
                       where o.dish_id = r.dish_id and o.recorded_at > r.recorded_at))
