{{ config(severity='error') }}
-- AC-11-53, AC-12-24, AC-11-48 (#284; rewritten 2026-12-25, coordinator default): every concept that has a catalog
-- row has exactly one shown_common_version row, and that row is a catalog row, not relabel_pending (the app shows
-- it without a version_choice and the version_id insert trigger stores it, so it must be a dish the app may
-- recommend). The delivered is_common_version is not checked here: a relabel_pending delivered common is listed by
-- the warn check tests/warn/assert_warn_pending_common_version.sql. A concept with only relabel_pending rows (a dish
-- new after the relabel load, AC-11-49) is not checked here; tests/relabel/ checks the delivered rows.
-- A concept whose delivered common is pending and that has no catalog `/ref` row has no shown row and fails here
-- (never another row guessed; coordinator 2026-12-25). Output: one row per row of each failing concept, so the fix
-- (a research reissue or the #264 review) is one step: concept_id, dish_id, source, is_common_version,
-- shown_common_version.
with failing as (
    select concept_id
    from {{ ref('dim_dish') }}
    group by concept_id
    having count(*) filter (where source = 'catalog') > 0
       and (count(*) filter (where shown_common_version) <> 1
            or count(*) filter (where shown_common_version and source = 'catalog') <> 1)
)
select d.concept_id, d.dish_id, d.source, d.is_common_version, d.shown_common_version
from {{ ref('dim_dish') }} as d
join failing as f on f.concept_id = d.concept_id
order by d.concept_id, d.dish_id
