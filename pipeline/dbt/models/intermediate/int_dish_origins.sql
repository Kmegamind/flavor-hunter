-- One row per catalog dish with an origin row (#210, AC-11-36): the reviewed seed (`curated`) wins over the LLM draft
-- for the kind and the inspired-by places. The seed carries no text, so story and blurb come from the draft, but only
-- when the draft's kind is the final kind: a story written for another kind would contradict the card.
with seed as (
    select * from {{ ref('stg_dish_origins') }} where source = 'curated'
),
draft as (
    select * from {{ ref('stg_dish_origins') }} where source = 'llm_draft'
),
merged as (
    select
        coalesce(s.dish_id, d.dish_id) as dish_id,
        coalesce(s.origin_kind, d.origin_kind) as origin_kind,
        case when s.dish_id is not null then s.inspired_by else d.inspired_by end as inspired_by,
        case when s.dish_id is not null then 'curated' else 'llm_draft' end as kind_source,
        case when s.dish_id is not null then s.version else d.version end as kind_version,
        d.origin_kind as draft_kind,
        d.origin_story as draft_story,
        d.origin_blurb as draft_blurb,
        d.prompt_version as text_version
    from seed as s
    full join draft as d on d.dish_id = s.dish_id
)
select
    dish_id,
    origin_kind,
    inspired_by,
    case when draft_kind = origin_kind then draft_story end as origin_story,
    case when draft_kind = origin_kind then draft_blurb end as origin_blurb,
    kind_source,
    kind_version,
    case when draft_kind = origin_kind and (draft_story is not null or draft_blurb is not null)
         then 'llm_draft' end as text_source,
    case when draft_kind = origin_kind and (draft_story is not null or draft_blurb is not null)
         then text_version end as text_version
from merged
