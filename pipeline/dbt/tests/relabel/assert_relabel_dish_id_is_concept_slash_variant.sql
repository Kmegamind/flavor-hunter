{{ config(severity='error') }}
-- AC-11-44 (#258): every version row's dish id is `<concept>/<variant>`: the concept id, a slash, and a non-empty
-- variant without a further slash.
select dish_id, concept_id
from {{ ref('stg_relabel__dishes') }}
where concept_id is null
   or dish_id is null
   or split_part(dish_id, '/', 1) <> concept_id
   or split_part(dish_id, '/', 2) = ''
   or split_part(dish_id, '/', 3) <> ''
