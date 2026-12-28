{{ config(meta={'dagster': {'ref': {'name': 'int_dish_native_names'}}}) }}
-- meta.dagster.ref: Dagster shows this multi-model test as an asset check on that model (test_dagster_defs.py).
-- AC-11-63 (#365): error-severity checks on the native-name corrections of catalog dishes; one row per problem.
--   language     the correction's language fails the AC-11-62 rule for its dish (int_dish_native_names) and the
--                entry is not pinned (spec 5b6deb6)
--   english key  the correction has the search key of the dish's English name (write the entry as null instead);
--                compared on the as-written form's key and, when the stage did not build a form for the name, on the
--                same rule as flavor_pipeline.normalize.key in SQL (lower case, letters and digits only)
--   not applied  the correction is not published as the dish's native name (kind native, source catalog), e.g. the
--                staging forms were built from another corrections file than the one loaded
with corrections as (
    select c.*, d.canonical_name, d.name_norm as english_norm
    from {{ source('raw_match', 'native_name_corrections') }} as c
    join {{ ref('stg_catalog__dishes') }} as d on d.dish_id = c.dish_id
    where c.native_name is not null
)

select n.dish_id, n.name as native_name, n.lang, 'correction language not allowed for the dish' as problem
from {{ ref('int_dish_native_names') }} as n
where n.name_source = 'correction' and not n.passes_language and not n.is_pinned

union all
select c.dish_id, c.native_name, c.lang, 'correction has the English name''s search key'
from corrections as c
left join {{ source('raw_match', 'search_name_forms') }} as f
    on f.name = c.native_name and f.raw_lang = c.lang and f.kind = 'as_written'
where replace(f.form_norm, ' ', '') = replace(c.english_norm, ' ', '')
   or regexp_replace(lower(c.native_name), '[^[:alnum:]]+', '', 'g')
      = regexp_replace(lower(c.canonical_name), '[^[:alnum:]]+', '', 'g')

union all
select c.dish_id, c.native_name, c.lang, 'correction not published as a native name'
from corrections as c
where not exists (
    select 1 from {{ ref('dish_search_names') }} as s
    where s.dish_id = c.dish_id and s.name = c.native_name and s.kind = 'native' and s.source = 'catalog')
