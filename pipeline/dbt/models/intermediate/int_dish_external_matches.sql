{{ config(schema='intermediate', materialized='table') }}
-- Candidate matches between our dishes and external references: Wikidata (primary) and WorldCuisines
-- (secondary), one row per dish x source x external id with that pair's strongest tier (flavor_pipeline/match/).
-- Only exact, alias and fuzzy_high count as matches; fuzzy_review and related_contains never do (AC-11-06).
-- Reference only: nothing here overwrites a catalog value. Names and countries only, no description text.
select
    c.source || ':' || c.dish_id || ':' || c.external_id as match_key,
    c.dish_id,
    c.source,
    c.external_id,
    c.external_name,
    c.tier,
    c.tier_rank,
    c.tier in ('exact', 'alias', 'fuzzy_high')            as is_counted,
    c.score,
    c.via,
    c.country_agree,
    c.is_best_for_dish,
    c.is_best_for_external,
    c.matcher_version,
    c._loaded_at                                           as loaded_at
from {{ source('raw_match', 'external_match_candidates') }} as c
