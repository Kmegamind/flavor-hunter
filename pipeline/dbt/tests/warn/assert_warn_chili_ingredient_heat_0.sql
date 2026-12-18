{{ config(severity='warn') }}
-- Warn check 'chili_ingredient_heat_0' (#26, AC-11-10): listed in dq_summary and the report, never blocks the build.
-- One row per failing item; the check itself is defined once, in models/marts/dq_summary.sql.
select check_name, unnest(failing_items) as failing_item
from {{ ref('dq_summary') }}
where section = 'warn_check' and check_name = 'chili_ingredient_heat_0'
