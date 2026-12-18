{{ config(schema='intermediate', materialized='table') }}
-- Native-name candidates for feature 08 (AC-11-07): Wikidata labels (CC0) in an official language of the dish's
-- country, taken only through the dish's best COUNTED Wikidata match (exact, alias or fuzzy_high).
-- Candidates only: 08 decides what to show (AC-08-21, AC-08-22).
select
    m.dish_id || ':' || n.lang || ':' || n.native_name as candidate_key,
    m.dish_id,
    m.external_id                                       as qid,
    n.lang,
    n.native_name,
    m.tier                                              as match_tier,
    n.source,
    n.licence
from {{ ref('int_dish_external_matches') }} as m
join {{ source('raw_match', 'wd_native_labels') }} as n
    on n.qid = m.external_id
where m.source = 'wikidata'
  and m.is_counted
  and m.is_best_for_dish
