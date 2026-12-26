{{ config(severity='error') }}
-- AC-12-23 (#284), CLAUDE.md data-source rule (each field the engine reads has a non-null test): every dish the
-- relabel delivered (rubric_version set; catalog and relabel_pending rows) has a family. A dish without a relabel
-- row has no eat_format or main_ingredient (AC-11-16: never guessed), so its family stays null; on the v2.4 delivery
-- every dish has a relabel row (AC-11-52), so after the load the null rate over all dishes is 0.
select dish_id, source, eat_format, main_ingredient
from {{ ref('dim_dish') }}
where rubric_version is not null
  and family is null
