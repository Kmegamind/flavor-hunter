{{ config(severity='error') }}
-- AC-11-67 Block (4) (#334) [safety]: no `source = catalog` dish may be on a draft the owner marked `wrong`. Fails
-- when a `catalog` dish of dim_dish has a published grammar whose hash (the draft_sha256 of the draft it was
-- switched with; int_composition_draft holds no row for a switched dish) has a `wrong` row in
-- raw.composition_owner_reviews, whether that row was loaded before or after the approval. Not limited to
-- is_draft_approved, so a dish switched by any other path is caught too. Select only.
select d.dish_id, w.draft_sha256, w.review_id, w.review_file
from {{ ref('dim_dish') }} as d
join {{ ref('stg_catalog__dishes') }} as s on s.dish_id = d.dish_id
join {{ source('raw', 'composition_owner_reviews') }} as w
  on w.dish_id = s.dish_id
 and w.verdict = 'wrong'
 and w.draft_sha256 = {{ draft_sha256('s.flavour_grammar') }}
where d.source = 'catalog'
