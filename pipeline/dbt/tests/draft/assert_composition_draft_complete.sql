{{ config(severity='error') }}
-- AC-11-55 (#264) [safety], CLAUDE.md spec rule 4: intermediate.int_composition_draft holds exactly one row per
-- relabel_pending dish, no row for any other dish, and no null column. Select only; one row per problem.
with draft as (
    select * from {{ ref('int_composition_draft') }}
),

pending as (
    select dish_id from {{ ref('dim_dish') }} where source = 'relabel_pending'
)

select p.dish_id, 'no draft row for a relabel_pending dish' as problem
from pending as p
where not exists (select 1 from draft as d where d.dish_id = p.dish_id)

union all

select d.dish_id, 'more than one draft row'
from draft as d
group by d.dish_id
having count(*) > 1

union all

select d.dish_id, 'draft row for a dish that is not relabel_pending'
from draft as d
where not exists (select 1 from pending as p where p.dish_id = d.dish_id)

union all

select d.dish_id, 'null column in the draft row'
from draft as d
where d.dish_id is null
   or d.flavour_grammar_draft is null
   or d.rating_source is null
   or d.label_version is null
   or d.draft_sha256 is null
   or d.is_structure_known is null
