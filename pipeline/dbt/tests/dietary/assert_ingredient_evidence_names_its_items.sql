{{ config(severity='error') }}
-- AC-11-90 Data source and nulls (#394; CLAUDE.md spec rule 4) [safety]: a status that comes from ingredient evidence
-- always names the items it came from: derived_from is never null or blank on a row with source `ingredients`, on the
-- catalog model and on the draft model (allowed null rate 0). The catalog model also has a generic not_null test on
-- derived_from; the draft model had none.
-- Select only; Postgres 15 compatible.
select 'catalog'::text as model, dish_id, rule, status::text as status, derived_from,
       'row from ingredients without derived_from' as problem
from {{ ref('int_dietary_derived') }}
where source = 'ingredients' and coalesce(trim(derived_from), '') = ''

union all

select 'draft', dish_id, rule, status::text, derived_from, 'row from ingredients without derived_from'
from {{ ref('int_dietary_derived_draft') }}
where source = 'ingredients' and coalesce(trim(derived_from), '') = ''
