-- AC-11-07: WorldCuisines description text is never stored or shown. Fails for any column that looks like a
-- description in a relation built from WorldCuisines or from matching, and for WorldCuisines' own column name
-- (text_description) anywhere in the pipeline schemas.
-- Runs after the relations it inspects:
-- depends_on: {{ ref('stg_wc__dishes') }}
-- depends_on: {{ ref('stg_wc__aliases') }}
-- depends_on: {{ ref('int_dish_external_matches') }}
-- depends_on: {{ ref('int_dish_native_name_candidates') }}
select table_schema, table_name, column_name
from information_schema.columns
where table_schema in ('raw', 'staging', 'intermediate', 'marts', 'seeds')
  and (
        column_name ilike '%text_description%'
     or (column_name ilike '%descr%'
         and (table_name ilike '%wc%' or table_name ilike '%worldcuisines%'
              or table_name in ('external_match_candidates', 'int_dish_external_matches',
                                'int_dish_native_name_candidates')))
  )
