{{ config(schema='intermediate', materialized='view') }}
-- Candidate duplicate pairs inside our catalog (#23), for a human to merge, link as siblings or keep apart:
--   same_name_key          two dishes with the same normalised name key
--   shared_external_match  the same external dish is the best counted match (exact, alias, fuzzy_high) of both
-- One row per unordered pair and reason (dish_id_a < dish_id_b). Variants of one concept (same concept_id) are
-- intended and never listed. `evidence` lists the shared source:external_id values, or the shared name key.
with dishes as (
    select dish_id, concept_id, canonical_name, name_key from {{ ref('stg_catalog__dishes') }}
),

best as (
    select dish_id, source, external_id
    from {{ ref('int_dish_external_matches') }}
    where is_best_for_dish and is_counted
),

pairs as (
    select a.dish_id as dish_id_a, b.dish_id as dish_id_b, 'same_name_key' as reason, a.name_key as evidence
    from dishes as a
    join dishes as b on a.name_key = b.name_key and a.dish_id < b.dish_id

    union all
    select a.dish_id, b.dish_id, 'shared_external_match', a.source || ':' || a.external_id
    from best as a
    join best as b on a.source = b.source and a.external_id = b.external_id and a.dish_id < b.dish_id
)

select
    p.dish_id_a || '|' || p.dish_id_b || '|' || p.reason  as pair_key,
    p.dish_id_a,
    da.canonical_name                                      as canonical_name_a,
    p.dish_id_b,
    db.canonical_name                                      as canonical_name_b,
    p.reason,
    string_agg(p.evidence, '; ' order by p.evidence)      as evidence
from pairs as p
join dishes as da on da.dish_id = p.dish_id_a
join dishes as db on db.dish_id = p.dish_id_b
where da.concept_id is distinct from db.concept_id
group by p.dish_id_a, da.canonical_name, p.dish_id_b, db.canonical_name, p.reason
